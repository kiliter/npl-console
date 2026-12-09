use std::collections::BTreeMap;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;

use crate::commands::{run_optimize_pdf, run_optimize_pdf_raw_frame};
use crate::models::{OptimizePdfRawMeta, OptimizePdfRequest, OptimizePdfResponse};
use crate::pdf_opt::font_subset::subset_truetype;
use crate::pdf_opt::objects::{
    decode_stream, deflate, inflate, write_document, PdfDict, PdfDocumentModel, PdfRef, PdfStream,
    PdfValue,
};
use crate::pdf_opt::optimizer::{
    optimize_once, optimize_pdf_sync, FILE_LIMIT, OPTIMIZE_LEVELS,
};

fn dict(entries: Vec<(&str, PdfValue)>) -> PdfDict {
    let mut d = PdfDict::new();
    for (k, v) in entries {
        d.insert(k.to_string(), v);
    }
    d
}

fn name(s: &str) -> PdfValue {
    PdfValue::Name(s.to_string())
}

fn build_traditional_xref_pdf() -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n");

    let mut offsets = vec![0usize];
    let objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".as_slice(),
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".as_slice(),
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>\nendobj\n"
            .as_slice(),
        b"4 0 obj\n<< /Length 5 0 R >>\nstream\nBT /F1 12 Tf (Hello \\(PDF\\)) Tj ET\nendstream\nendobj\n"
            .as_slice(),
        b"5 0 obj\n34\nendobj\n".as_slice(),
    ];

    for obj in objects {
        offsets.push(out.len());
        out.extend_from_slice(obj);
    }

    let xref_offset = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n", offsets.len()).as_bytes());
    out.extend_from_slice(b"0000000000 65535 f \n");
    for &off in &offsets[1..] {
        out.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    out
}

/// 构造一个合法的合成 TrueType 字体：
/// - `num_glyphs` 个字形（含 .notdef 0）
/// - 仅 0、5、10、15（组合字形，引用部件 5 和 10）、20 有轮廓，其余全部为空字形（如空格 3）
fn build_synthetic_truetype(num_glyphs: u16) -> Vec<u8> {
    assert!(num_glyphs >= 30);

    // 简单字形轮廓（numberOfContours = 1，极简合法占位字节）
    let simple_glyph = |seed: u8| -> Vec<u8> {
        vec![
            0x00, 0x01, // numberOfContours = 1
            0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, // bbox
            0x00, 0x02, // endPtsOfContours
            0x00, 0x00, // instructionLength
            0x01, seed, seed.wrapping_add(1), 0x00, // flags/coords
            0x00, 0x00, // pad to 20 bytes
        ]
    };

    // 组合字形（numberOfContours = -1），引用部件 GID 5 和 GID 10
    let composite_glyph = vec![
        0xff, 0xff, // numberOfContours = -1
        0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x02, 0x00, // bbox
        // component 1: MORE_COMPONENTS (0x0020) | ARGS_ARE_XY_VALUES (0x0002) -> 0x0022, gid = 5, dx=0, dy=0
        0x00, 0x22, 0x00, 0x05, 0x00, 0x00,
        // component 2: ARGS_ARE_XY_VALUES (0x0002), gid = 10, dx=10, dy=0
        0x00, 0x02, 0x00, 0x0a, 0x0a, 0x00, 0x00, 0x00, // padded to 4-byte multiple
    ];

    let mut glyf = Vec::new();
    let mut loca = vec![0u8; (usize::from(num_glyphs) + 1) * 4];
    for gid in 0..num_glyphs {
        let off = (glyf.len() as u32).to_be_bytes();
        let pos = usize::from(gid) * 4;
        loca[pos..pos + 4].copy_from_slice(&off);
        match gid {
            0 => glyf.extend_from_slice(&simple_glyph(1)),
            5 => glyf.extend_from_slice(&simple_glyph(2)),
            10 => glyf.extend_from_slice(&simple_glyph(3)),
            15 => glyf.extend_from_slice(&composite_glyph),
            20 => glyf.extend_from_slice(&simple_glyph(4)),
            _ => {}
        }
        while !glyf.len().is_multiple_of(4) {
            glyf.push(0);
        }
    }
    let end_off = (glyf.len() as u32).to_be_bytes();
    let last_pos = usize::from(num_glyphs) * 4;
    loca[last_pos..last_pos + 4].copy_from_slice(&end_off);

    let mut head = vec![0u8; 54];
    head[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    head[12..16].copy_from_slice(&0x5F0F_3CF5u32.to_be_bytes()); // magicNumber
    head[18..20].copy_from_slice(&1000u16.to_be_bytes()); // unitsPerEm
    head[50..52].copy_from_slice(&1i16.to_be_bytes()); // indexToLocFormat = long

    let mut maxp = vec![0u8; 6];
    maxp[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    maxp[4..6].copy_from_slice(&num_glyphs.to_be_bytes());

    let mut hhea = vec![0u8; 36];
    hhea[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    hhea[34..36].copy_from_slice(&num_glyphs.to_be_bytes());

    let mut hmtx = vec![0u8; usize::from(num_glyphs) * 4];
    for gid in 0..num_glyphs {
        let p = usize::from(gid) * 4;
        let adv = 500u16.wrapping_add(gid % 200);
        hmtx[p..p + 2].copy_from_slice(&adv.to_be_bytes());
        hmtx[p + 2..p + 4].copy_from_slice(&10i16.to_be_bytes());
    }

    // 额外附带一份高熵 dummy cmap 与 GSUB，模拟真实未精简字库中无法被 Flate 压成几字节的表
    let mut dummy_cmap = vec![0u8; 8192];
    let mut dummy_gsub = vec![0u8; 8192];
    let mut state: u32 = 0x1234_5678;
    for byte in dummy_cmap.iter_mut().chain(dummy_gsub.iter_mut()) {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        *byte = (state >> 24) as u8;
    }

    let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    tables.insert(*b"GSUB", dummy_gsub);
    tables.insert(*b"cmap", dummy_cmap);
    tables.insert(*b"glyf", glyf);
    tables.insert(*b"head", head);
    tables.insert(*b"hhea", hhea);
    tables.insert(*b"hmtx", hmtx);
    tables.insert(*b"loca", loca);
    tables.insert(*b"maxp", maxp);

    let num_tables = tables.len() as u16;
    let header_len = 12 + usize::from(num_tables) * 16;
    let mut header = vec![0u8; header_len];
    header[0..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
    header[4..6].copy_from_slice(&num_tables.to_be_bytes());
    let mut body = Vec::new();
    let mut offset = header_len;
    for (i, (tag, data)) in tables.iter().enumerate() {
        let at = 12 + i * 16;
        header[at..at + 4].copy_from_slice(tag);
        header[at + 8..at + 12].copy_from_slice(&(offset as u32).to_be_bytes());
        header[at + 12..at + 16].copy_from_slice(&(data.len() as u32).to_be_bytes());
        body.extend_from_slice(data);
        while !body.len().is_multiple_of(4) {
            body.push(0);
        }
        offset = header_len + body.len();
    }
    let mut out = Vec::with_capacity(header.len() + body.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&body);
    out
}

fn font_checksum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    for chunk in data.chunks(4) {
        let mut buf = [0u8; 4];
        buf[..chunk.len()].copy_from_slice(chunk);
        sum = sum.wrapping_add(u32::from_be_bytes(buf));
    }
    sum
}

/// 生成光滑彩色渐变像素，Flate 压缩体积较大而 JPEG 压缩率极高。
fn make_rgb_gradient(width: u32, height: u32) -> Vec<u8> {
    let mut pixels = Vec::with_capacity((width * height * 3) as usize);
    for y in 0..height {
        for x in 0..width {
            let r = ((x * 255) / width.max(1)) as u8;
            let g = ((y * 255) / height.max(1)) as u8;
            let b = (((x + y) * 127) / (width + height).max(1)) as u8;
            // 加一点低频平滑波纹，避免 Flate 行内极度重复
            let wave = (((x / 3).wrapping_mul(7) ^ (y / 3).wrapping_mul(11)) & 0x1f) as u8;
            pixels.push(r.wrapping_add(wave));
            pixels.push(g.wrapping_add(wave / 2));
            pixels.push(b.wrapping_add(wave / 3));
        }
    }
    pixels
}

fn build_pdf_with_images(images: Vec<(&str, PdfStream)>) -> Vec<u8> {
    let mut doc = PdfDocumentModel::new(BTreeMap::new(), PdfDict::new());
    let mut xobjects = PdfDict::new();
    let mut draw_cmd = String::new();
    for (img_name, stream) in images {
        let r = doc.add(PdfValue::Stream(stream));
        xobjects.insert(img_name.to_string(), PdfValue::Ref(r));
        draw_cmd.push_str(&format!("q 100 0 0 100 0 0 cm /{img_name} Do Q\n"));
    }
    let content = doc.add(PdfValue::Stream(PdfStream {
        dict: PdfDict::new(),
        data: draw_cmd.into_bytes(),
    }));
    let pages_id = doc.next_id();
    let pages_ref = PdfRef::new(pages_id, 0);
    doc.objects.insert(pages_id, PdfValue::Null);

    let page = doc.add(PdfValue::Dict(dict(vec![
        ("Type", name("Page")),
        ("Parent", PdfValue::Ref(pages_ref)),
        (
            "MediaBox",
            PdfValue::Array(vec![
                PdfValue::Int(0),
                PdfValue::Int(0),
                PdfValue::Int(595),
                PdfValue::Int(842),
            ]),
        ),
        (
            "Resources",
            PdfValue::Dict(dict(vec![("XObject", PdfValue::Dict(xobjects))])),
        ),
        ("Contents", PdfValue::Ref(content)),
    ])));
    doc.objects.insert(
        pages_id,
        PdfValue::Dict(dict(vec![
            ("Type", name("Pages")),
            ("Kids", PdfValue::Array(vec![PdfValue::Ref(page)])),
            ("Count", PdfValue::Int(1)),
        ])),
    );
    let catalog = doc.add(PdfValue::Dict(dict(vec![
        ("Type", name("Catalog")),
        ("Pages", PdfValue::Ref(pages_ref)),
    ])));
    doc.trailer.insert("Root".to_string(), PdfValue::Ref(catalog));
    write_document(&doc).expect("write test pdf")
}

#[test]
fn parses_traditional_xref_and_roundtrips_cleanly() {
    let raw = build_traditional_xref_pdf();
    let doc = PdfDocumentModel::parse(&raw).expect("parse traditional xref");
    assert!(!doc.encrypted());
    assert!(doc.trailer.contains_key("Root"));

    let rewritten = write_document(&doc).expect("write pdf 1.7");
    let reparsed = PdfDocumentModel::parse(&rewritten).expect("reparse pdf 1.7");
    let root = reparsed
        .resolve_key(&reparsed.trailer, "Root")
        .and_then(PdfValue::as_dict)
        .expect("catalog");
    let pages = reparsed
        .resolve_key(root, "Pages")
        .and_then(PdfValue::as_dict)
        .expect("pages");
    assert_eq!(pages.get("Count").and_then(PdfValue::as_int), Some(1));
}

#[test]
fn recovers_from_corrupted_xref_via_scan_fallback() {
    let mut raw = build_traditional_xref_pdf();
    // 破坏 startxref 偏移，强制触发 scan() 兜底扫描
    let marker = b"startxref\n";
    let pos = raw
        .windows(marker.len())
        .rposition(|w| w == marker)
        .expect("startxref present");
    raw.truncate(pos + marker.len());
    raw.extend_from_slice(b"99999999\n%%EOF\n");

    let doc = PdfDocumentModel::parse(&raw).expect("scan fallback should recover pdf");
    let root = doc
        .resolve_key(&doc.trailer, "Root")
        .and_then(PdfValue::as_dict)
        .expect("catalog recovered");
    assert_eq!(root.get("Type").and_then(PdfValue::as_name), Some("Catalog"));
}

#[test]
fn flate_roundtrip_and_png_predictor_unpredict() {
    let payload = b"Jiangsu Mobile Paperless PDF Engine Test Payload 1234567890".repeat(20);
    let compressed = deflate(&payload);
    assert!(compressed.len() < payload.len());
    assert_eq!(inflate(&compressed).expect("inflate"), payload);

    // 构造 PNG Up (type=2) 预测器编码的 3 行 x 4 字节数据
    let raw_rows: [[u8; 4]; 3] = [[10, 20, 30, 40], [15, 25, 35, 45], [20, 30, 40, 50]];
    let mut predicted = Vec::new();
    let mut prev = [0u8; 4];
    for row in raw_rows {
        predicted.push(2); // Up predictor
        for i in 0..4 {
            predicted.push(row[i].wrapping_sub(prev[i]));
        }
        prev = row;
    }
    let stm = PdfStream {
        dict: dict(vec![
            ("Filter", name("FlateDecode")),
            (
                "DecodeParms",
                PdfValue::Dict(dict(vec![
                    ("Predictor", PdfValue::Int(12)),
                    ("Columns", PdfValue::Int(4)),
                    ("Colors", PdfValue::Int(1)),
                    ("BitsPerComponent", PdfValue::Int(8)),
                ])),
            ),
        ]),
        data: deflate(&predicted),
    };
    let decoded = decode_stream(&stm, None).expect("decode predicted stream");
    let expected: Vec<u8> = raw_rows.into_iter().flatten().collect();
    assert_eq!(decoded, expected);
}

#[test]
fn deduplicates_identical_objects_without_merging_pages() {
    let mut doc = PdfDocumentModel::new(BTreeMap::new(), PdfDict::new());
    let pages_id = doc.next_id();
    let pages_ref = PdfRef::new(pages_id, 0);
    doc.objects.insert(pages_id, PdfValue::Null);

    let shared_payload = deflate(&b"repeated form stream payload ".repeat(100));
    let mut kids = Vec::new();
    for _ in 0..2 {
        let form = doc.add(PdfValue::Stream(PdfStream {
            dict: dict(vec![
                ("Type", name("XObject")),
                ("Subtype", name("Form")),
                ("Filter", name("FlateDecode")),
            ]),
            data: shared_payload.clone(),
        }));
        let res = doc.add(PdfValue::Dict(dict(vec![(
            "XObject",
            PdfValue::Dict(dict(vec![("Fm1", PdfValue::Ref(form))])),
        )])));
        let content = doc.add(PdfValue::Stream(PdfStream {
            dict: PdfDict::new(),
            data: b"/Fm1 Do".to_vec(),
        }));
        let page = doc.add(PdfValue::Dict(dict(vec![
            ("Type", name("Page")),
            ("Parent", PdfValue::Ref(pages_ref)),
            (
                "MediaBox",
                PdfValue::Array(vec![
                    PdfValue::Int(0),
                    PdfValue::Int(0),
                    PdfValue::Int(595),
                    PdfValue::Int(842),
                ]),
            ),
            ("Resources", PdfValue::Ref(res)),
            ("Contents", PdfValue::Ref(content)),
        ])));
        kids.push(PdfValue::Ref(page));
    }
    doc.objects.insert(
        pages_id,
        PdfValue::Dict(dict(vec![
            ("Type", name("Pages")),
            ("Kids", PdfValue::Array(kids)),
            ("Count", PdfValue::Int(2)),
        ])),
    );
    let catalog = doc.add(PdfValue::Dict(dict(vec![
        ("Type", name("Catalog")),
        ("Pages", PdfValue::Ref(pages_ref)),
    ])));
    doc.trailer.insert("Root".to_string(), PdfValue::Ref(catalog));

    let pdf_bytes = write_document(&doc).expect("write dup pdf");
    let res = optimize_once(&pdf_bytes, 0).expect("optimize level 0");
    assert!(
        res.objects_merged >= 3,
        "expected form + resources + content merged, got {}",
        res.objects_merged
    );

    // 验证两页依然独立存在，未被错误合并
    let reparsed = PdfDocumentModel::parse(&res.bytes).expect("reparse");
    let root = reparsed
        .resolve_key(&reparsed.trailer, "Root")
        .and_then(PdfValue::as_dict)
        .expect("root");
    let pages = reparsed
        .resolve_key(root, "Pages")
        .and_then(PdfValue::as_dict)
        .expect("pages");
    let kid_arr = pages.get("Kids").and_then(PdfValue::as_array).expect("kids");
    assert_eq!(kid_arr.len(), 2);
    assert_ne!(kid_arr[0].as_ref(), kid_arr[1].as_ref());
}

#[test]
fn truetype_font_subset_remaps_glyphs_and_checksums() {
    let font = build_synthetic_truetype(1000);
    let subset = subset_truetype(&font).expect("should subset synthetic ttf");

    // 保留 0, 5, 10, 15, 20 共 5 个字形 + 末尾 1 个空字形 = 6
    assert_eq!(subset.glyphs, 6);
    assert!(subset.font.len() < font.len() / 5);
    assert_eq!(subset.cid_to_gid.len(), 1000 * 2);

    // 整份字体校验和必须满足 TrueType 规范魔数 0xB1B0AFBA
    assert_eq!(font_checksum(&subset.font), 0xB1B0_AFBA);

    let mapped = |cid: usize| -> u16 {
        u16::from_be_bytes([subset.cid_to_gid[cid * 2], subset.cid_to_gid[cid * 2 + 1]])
    };
    assert_eq!(mapped(0), 0);
    assert_eq!(mapped(5), 1);
    assert_eq!(mapped(10), 2);
    assert_eq!(mapped(15), 3);
    assert_eq!(mapped(20), 4);
    // 空字形（如空格 CID=3）映射到末尾新增的空字形 5，而不落到 .notdef (0)
    assert_eq!(mapped(3), 5);
    assert_eq!(mapped(999), 5);

    // 已精简过的字体再次精简应直接跳过返回 None
    assert!(subset_truetype(&subset.font).is_none());

    // 非 TrueType（如 CFF 'OTTO'）与损坏字节应安全返回 None
    assert!(subset_truetype(b"OTTO\x00\x01\x00\x00\x00\x00\x00\x00").is_none());
    assert!(subset_truetype(b"short").is_none());
}

#[test]
fn pdf_level0_subsets_cidfont_and_deduplicates_across_pages() {
    let font = build_synthetic_truetype(1200);
    let mut doc = PdfDocumentModel::new(BTreeMap::new(), PdfDict::new());
    let pages_id = doc.next_id();
    let pages_ref = PdfRef::new(pages_id, 0);
    doc.objects.insert(pages_id, PdfValue::Null);

    let mut kids = Vec::new();
    for _ in 0..2 {
        let font_file = doc.add(PdfValue::Stream(PdfStream {
            dict: dict(vec![
                ("Filter", name("FlateDecode")),
                ("Length1", PdfValue::Int(font.len() as i64)),
            ]),
            data: deflate(&font),
        }));
        let descriptor = doc.add(PdfValue::Dict(dict(vec![
            ("Type", name("FontDescriptor")),
            ("FontName", name("ABCDEF+TestSans")),
            ("FontFile2", PdfValue::Ref(font_file)),
        ])));
        let cid_font = doc.add(PdfValue::Dict(dict(vec![
            ("Type", name("Font")),
            ("Subtype", name("CIDFontType2")),
            ("BaseFont", name("ABCDEF+TestSans")),
            ("FontDescriptor", PdfValue::Ref(descriptor)),
            ("CIDToGIDMap", name("Identity")),
        ])));
        let type0 = doc.add(PdfValue::Dict(dict(vec![
            ("Type", name("Font")),
            ("Subtype", name("Type0")),
            ("BaseFont", name("ABCDEF+TestSans")),
            ("Encoding", name("Identity-H")),
            ("DescendantFonts", PdfValue::Array(vec![PdfValue::Ref(cid_font)])),
        ])));
        let content = doc.add(PdfValue::Stream(PdfStream {
            dict: PdfDict::new(),
            data: b"BT /F1 12 Tf <0005000A000F> Tj ET".to_vec(),
        }));
        let page = doc.add(PdfValue::Dict(dict(vec![
            ("Type", name("Page")),
            ("Parent", PdfValue::Ref(pages_ref)),
            (
                "MediaBox",
                PdfValue::Array(vec![
                    PdfValue::Int(0),
                    PdfValue::Int(0),
                    PdfValue::Int(595),
                    PdfValue::Int(842),
                ]),
            ),
            (
                "Resources",
                PdfValue::Dict(dict(vec![(
                    "Font",
                    PdfValue::Dict(dict(vec![("F1", PdfValue::Ref(type0))])),
                )])),
            ),
            ("Contents", PdfValue::Ref(content)),
        ])));
        kids.push(PdfValue::Ref(page));
    }
    doc.objects.insert(
        pages_id,
        PdfValue::Dict(dict(vec![
            ("Type", name("Pages")),
            ("Kids", PdfValue::Array(kids)),
            ("Count", PdfValue::Int(2)),
        ])),
    );
    let catalog = doc.add(PdfValue::Dict(dict(vec![
        ("Type", name("Catalog")),
        ("Pages", PdfValue::Ref(pages_ref)),
    ])));
    doc.trailer.insert("Root".to_string(), PdfValue::Ref(catalog));

    let pdf_bytes = write_document(&doc).expect("write font pdf");
    let res = optimize_once(&pdf_bytes, 0).expect("optimize font pdf");
    assert_eq!(res.fonts_subset, 1);
    assert!(res.objects_merged >= 4);
    assert!(res.bytes.len() < pdf_bytes.len() / 2);

    // 验证重解析后 CIDFontType2 的 CIDToGIDMap 已替换为间接流对象
    let reparsed = PdfDocumentModel::parse(&res.bytes).expect("reparse optimized font pdf");
    let has_cid_map_stream = reparsed.objects.values().any(|v| {
        v.as_dict().is_some_and(|d| {
            d.get("Subtype").and_then(PdfValue::as_name) == Some("CIDFontType2")
                && d.get("CIDToGIDMap")
                    .and_then(|m| reparsed.resolve(m))
                    .and_then(PdfValue::as_stream)
                    .is_some()
        })
    });
    assert!(has_cid_map_stream);
}

#[test]
fn image_recompression_levels_and_smask_lossless_protection() {
    // 1. 构建一张 2400x1600 的 Flate RGB 大图（无 SMask）
    let rgb = make_rgb_gradient(2400, 1600);
    let big_flate = PdfStream {
        dict: dict(vec![
            ("Type", name("XObject")),
            ("Subtype", name("Image")),
            ("Width", PdfValue::Int(2400)),
            ("Height", PdfValue::Int(1600)),
            ("ColorSpace", name("DeviceRGB")),
            ("BitsPerComponent", PdfValue::Int(8)),
            ("Filter", name("FlateDecode")),
        ]),
        data: deflate(&rgb),
    };

    // 2. 构建一张带 SMask 的 200x200 图像，SMask 必须是 200x200 灰度 Flate 流
    let mut doc = PdfDocumentModel::new(BTreeMap::new(), PdfDict::new());
    let smask_pixels = vec![180u8; 200 * 200];
    let smask_ref = doc.add(PdfValue::Stream(PdfStream {
        dict: dict(vec![
            ("Type", name("XObject")),
            ("Subtype", name("Image")),
            ("Width", PdfValue::Int(200)),
            ("Height", PdfValue::Int(200)),
            ("ColorSpace", name("DeviceGray")),
            ("BitsPerComponent", PdfValue::Int(8)),
            ("Filter", name("FlateDecode")),
        ]),
        data: deflate(&smask_pixels),
    }));
    let masked_rgb = make_rgb_gradient(200, 200);
    let masked_img_ref = doc.add(PdfValue::Stream(PdfStream {
        dict: dict(vec![
            ("Type", name("XObject")),
            ("Subtype", name("Image")),
            ("Width", PdfValue::Int(200)),
            ("Height", PdfValue::Int(200)),
            ("ColorSpace", name("DeviceRGB")),
            ("BitsPerComponent", PdfValue::Int(8)),
            ("Filter", name("FlateDecode")),
            ("SMask", PdfValue::Ref(smask_ref)),
        ]),
        data: deflate(&masked_rgb),
    }));
    let big_ref = doc.add(PdfValue::Stream(big_flate));

    let pages_id = doc.next_id();
    let pages_ref = PdfRef::new(pages_id, 0);
    doc.objects.insert(pages_id, PdfValue::Null);
    let content = doc.add(PdfValue::Stream(PdfStream {
        dict: PdfDict::new(),
        data: b"/ImBig Do /ImMasked Do".to_vec(),
    }));
    let page = doc.add(PdfValue::Dict(dict(vec![
        ("Type", name("Page")),
        ("Parent", PdfValue::Ref(pages_ref)),
        (
            "MediaBox",
            PdfValue::Array(vec![
                PdfValue::Int(0),
                PdfValue::Int(0),
                PdfValue::Int(595),
                PdfValue::Int(842),
            ]),
        ),
        (
            "Resources",
            PdfValue::Dict(dict(vec![(
                "XObject",
                PdfValue::Dict(dict(vec![
                    ("ImBig", PdfValue::Ref(big_ref)),
                    ("ImMasked", PdfValue::Ref(masked_img_ref)),
                ])),
            )])),
        ),
        ("Contents", PdfValue::Ref(content)),
    ])));
    doc.objects.insert(
        pages_id,
        PdfValue::Dict(dict(vec![
            ("Type", name("Pages")),
            ("Kids", PdfValue::Array(vec![PdfValue::Ref(page)])),
            ("Count", PdfValue::Int(1)),
        ])),
    );
    let catalog = doc.add(PdfValue::Dict(dict(vec![
        ("Type", name("Catalog")),
        ("Pages", PdfValue::Ref(pages_ref)),
    ])));
    doc.trailer.insert("Root".to_string(), PdfValue::Ref(catalog));
    let pdf_bytes = write_document(&doc).expect("write image pdf");

    // Level 1：非 JPEG 转高质量 JPEG，保持 2400x1600，SMask 严格保持无损 FlateDecode
    let lv1 = optimize_once(&pdf_bytes, 1).expect("level 1");
    assert!(lv1.bytes.len() < pdf_bytes.len());
    let parsed1 = PdfDocumentModel::parse(&lv1.bytes).expect("parse lv1");
    let big_after_1 = find_xobject_image(&parsed1, "ImBig").expect("ImBig lv1");
    assert_eq!(
        big_after_1.dict.get("Filter").and_then(PdfValue::as_name),
        Some("DCTDecode")
    );
    assert_eq!(big_after_1.dict.get("Width").and_then(PdfValue::as_int), Some(2400));
    assert_eq!(big_after_1.dict.get("Height").and_then(PdfValue::as_int), Some(1600));

    let masked_after_1 = find_xobject_image(&parsed1, "ImMasked").expect("ImMasked lv1");
    let smask_after_1 = parsed1
        .resolve_key(&masked_after_1.dict, "SMask")
        .and_then(PdfValue::as_stream)
        .expect("SMask stream lv1");
    assert_eq!(
        smask_after_1.dict.get("Filter").and_then(PdfValue::as_name),
        Some("FlateDecode"),
        "SMask must remain lossless FlateDecode"
    );

    // Level 2 / 3 / 4：长边分别降至 2000 / 1500 / 1100，保持 3:2 宽高比
    for (level, exp_w, exp_h) in [(2u8, 2000i64, 1333i64), (3, 1500, 1000), (4, 1100, 733)] {
        let res = optimize_once(&pdf_bytes, level).expect("level resize");
        let parsed = PdfDocumentModel::parse(&res.bytes).expect("parse resized");
        let img = find_xobject_image(&parsed, "ImBig").expect("ImBig resized");
        assert_eq!(img.dict.get("Filter").and_then(PdfValue::as_name), Some("DCTDecode"));
        assert_eq!(img.dict.get("Width").and_then(PdfValue::as_int), Some(exp_w));
        assert_eq!(img.dict.get("Height").and_then(PdfValue::as_int), Some(exp_h));
        // SMask 依然无损
        let masked = find_xobject_image(&parsed, "ImMasked").expect("ImMasked");
        let smask = parsed
            .resolve_key(&masked.dict, "SMask")
            .and_then(PdfValue::as_stream)
            .expect("SMask");
        assert_eq!(
            smask.dict.get("Filter").and_then(PdfValue::as_name),
            Some("FlateDecode")
        );
    }
}

#[test]
fn existing_jpeg_skips_level1_and_downscales_at_level2() {
    let rgb = make_rgb_gradient(2200, 1100);
    let mut jpg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpg, 95)
        .encode(&rgb, 2200, 1100, ExtendedColorType::Rgb8)
        .expect("encode jpeg");
    let orig_jpg_len = jpg.len();

    let pdf_bytes = build_pdf_with_images(vec![(
        "Photo",
        PdfStream {
            dict: dict(vec![
                ("Type", name("XObject")),
                ("Subtype", name("Image")),
                ("Width", PdfValue::Int(2200)),
                ("Height", PdfValue::Int(1100)),
                ("ColorSpace", name("DeviceRGB")),
                ("BitsPerComponent", PdfValue::Int(8)),
                ("Filter", name("DCTDecode")),
            ]),
            data: jpg,
        },
    )]);

    // Level 1 不重编码已有 JPEG
    let lv1 = optimize_once(&pdf_bytes, 1).expect("lv1");
    let parsed1 = PdfDocumentModel::parse(&lv1.bytes).expect("parse lv1");
    let photo1 = find_xobject_image(&parsed1, "Photo").expect("Photo lv1");
    assert_eq!(photo1.data.len(), orig_jpg_len);
    assert_eq!(photo1.dict.get("Width").and_then(PdfValue::as_int), Some(2200));

    // Level 2 长边降至 2000 -> 2000x1000
    let lv2 = optimize_once(&pdf_bytes, 2).expect("lv2");
    let parsed2 = PdfDocumentModel::parse(&lv2.bytes).expect("parse lv2");
    let photo2 = find_xobject_image(&parsed2, "Photo").expect("Photo lv2");
    assert_eq!(photo2.dict.get("Width").and_then(PdfValue::as_int), Some(2000));
    assert_eq!(photo2.dict.get("Height").and_then(PdfValue::as_int), Some(1000));
}

#[test]
fn stepwise_selection_and_command_graceful_fallback() {
    // 1. 加密 PDF（传统 trailer 携带 /Encrypt）优雅降级
    let mut enc_bytes = build_traditional_xref_pdf();
    let needle = b"/Root 1 0 R >>";
    let pos = enc_bytes
        .windows(needle.len())
        .rposition(|w| w == needle)
        .expect("trailer root");
    enc_bytes.splice(pos..pos + needle.len(), b"/Root 1 0 R /Encrypt << /Filter /Standard >> >>".iter().copied());
    assert!(PdfDocumentModel::parse(&enc_bytes).expect("parse enc").encrypted());
    assert!(optimize_pdf_sync(&enc_bytes, FILE_LIMIT, 0).is_none());

    let enc_resp = run_optimize_pdf(&OptimizePdfRequest {
        bytes_base64: STANDARD.encode(&enc_bytes),
        limit_bytes: Some(FILE_LIMIT),
        start_level: None,
        omit_unoptimized_bytes: None,
    })
    .expect("command should not error on encrypted pdf");
    assert!(!enc_resp.optimized);
    assert_eq!(enc_resp.before_size, enc_bytes.len());
    assert_eq!(enc_resp.after_size, enc_bytes.len());
    assert!(enc_resp.fits);
    assert_eq!(STANDARD.decode(&enc_resp.bytes_base64).expect("b64"), enc_bytes);

    // 2. 畸形/非 PDF 数据优雅降级
    let bad = b"not a valid pdf payload at all";
    let bad_resp = run_optimize_pdf(&OptimizePdfRequest {
        bytes_base64: STANDARD.encode(bad),
        limit_bytes: Some(10),
        start_level: None,
        omit_unoptimized_bytes: None,
    })
    .expect("command should degrade gracefully");
    assert!(!bad_resp.optimized);
    assert_eq!(bad_resp.after_size, bad.len());
    assert!(!bad_resp.fits);

    // 3. 阶梯档位升级：设置严格上限迫使跳过 0 级进入图片压缩档位
    let rgb = make_rgb_gradient(2400, 1600);
    let big_pdf = build_pdf_with_images(vec![(
        "Scan",
        PdfStream {
            dict: dict(vec![
                ("Type", name("XObject")),
                ("Subtype", name("Image")),
                ("Width", PdfValue::Int(2400)),
                ("Height", PdfValue::Int(1600)),
                ("ColorSpace", name("DeviceRGB")),
                ("BitsPerComponent", PdfValue::Int(8)),
                ("Filter", name("FlateDecode")),
            ]),
            data: deflate(&rgb),
        },
    )]);
    let lv0 = optimize_once(&big_pdf, 0).expect("lv0");
    let lv1 = optimize_once(&big_pdf, 1).expect("lv1");
    assert!(lv1.bytes.len() < lv0.bytes.len());

    // 上限卡在 lv1 和 lv0 之间，应准确在 level 1 停下
    let tight_limit = (lv1.bytes.len() + lv0.bytes.len()) / 2;
    let resp = run_optimize_pdf(&OptimizePdfRequest {
        bytes_base64: STANDARD.encode(&big_pdf),
        limit_bytes: Some(tight_limit),
        start_level: Some(0),
        omit_unoptimized_bytes: None,
    })
    .expect("optimize big pdf");
    assert!(resp.optimized);
    assert_eq!(resp.level, 1);
    assert_eq!(resp.label, OPTIMIZE_LEVELS[1]);
    assert!(resp.lossy);
    assert!(resp.fits);
    assert!(resp.after_size <= tight_limit);

    // 校验 JSON camelCase 契约字段名
    let json = serde_json::to_value(&resp).expect("serialize response");
    for key in [
        "bytesBase64",
        "level",
        "label",
        "beforeSize",
        "afterSize",
        "fontsSubset",
        "objectsMerged",
        "lossy",
        "fits",
        "optimized",
    ] {
        assert!(json.get(key).is_some(), "missing camelCase key: {key}");
    }
    let roundtrip: OptimizePdfResponse = serde_json::from_value(json).expect("deserialize");
    assert_eq!(roundtrip, resp);

    // 4. 已经最优的小 PDF（压缩后未变小且已在限制内）应保留原字节且 optimized = false
    let already_compact = write_document(
        &PdfDocumentModel::parse(&build_traditional_xref_pdf()).expect("parse compact"),
    )
    .expect("write compact");
    let keep_resp = run_optimize_pdf(&OptimizePdfRequest {
        bytes_base64: STANDARD.encode(&already_compact),
        limit_bytes: Some(FILE_LIMIT),
        start_level: Some(0),
        omit_unoptimized_bytes: None,
    })
    .expect("keep compact");
    assert!(!keep_resp.optimized);
    assert_eq!(keep_resp.after_size, already_compact.len());
    assert!(keep_resp.fits);
    assert_eq!(
        STANDARD.decode(&keep_resp.bytes_base64).expect("b64"),
        already_compact
    );

    // 5. omit_unoptimized_bytes = true 时未压缩文档免回传 Base64
    let omit_resp = run_optimize_pdf(&OptimizePdfRequest {
        bytes_base64: STANDARD.encode(&already_compact),
        limit_bytes: Some(FILE_LIMIT),
        start_level: Some(0),
        omit_unoptimized_bytes: Some(true),
    })
    .expect("omit unoptimized");
    assert!(!omit_resp.optimized);
    assert!(omit_resp.bytes_base64.is_empty());

    // 6. 二进制 IPC 帧：命中压缩时返回 pageCount + 压缩字节；未压缩时返回 0 字节负载
    let mut raw_req = Vec::with_capacity(8 + big_pdf.len());
    raw_req.extend_from_slice(&(tight_limit as u32).to_be_bytes());
    raw_req.extend_from_slice(&[0, 0, 0, 0]);
    raw_req.extend_from_slice(&big_pdf);
    let raw_out = run_optimize_pdf_raw_frame(&raw_req).expect("raw optimize big");
    let hdr_len = u32::from_be_bytes([raw_out[0], raw_out[1], raw_out[2], raw_out[3]]) as usize;
    let raw_meta: OptimizePdfRawMeta =
        serde_json::from_slice(&raw_out[4..4 + hdr_len]).expect("decode raw meta");
    let raw_payload = &raw_out[4 + hdr_len..];
    assert!(raw_meta.optimized);
    assert_eq!(raw_meta.level, 1);
    assert_eq!(raw_meta.page_count, 1);
    assert_eq!(raw_payload.len(), raw_meta.after_size);

    let mut compact_req = Vec::with_capacity(8 + already_compact.len());
    compact_req.extend_from_slice(&0u32.to_be_bytes());
    compact_req.extend_from_slice(&[0, 0, 0, 0]);
    compact_req.extend_from_slice(&already_compact);
    let compact_out = run_optimize_pdf_raw_frame(&compact_req).expect("raw optimize compact");
    let c_hdr_len =
        u32::from_be_bytes([compact_out[0], compact_out[1], compact_out[2], compact_out[3]])
            as usize;
    let c_meta: OptimizePdfRawMeta =
        serde_json::from_slice(&compact_out[4..4 + c_hdr_len]).expect("decode compact meta");
    assert!(!c_meta.optimized);
    assert_eq!(c_meta.page_count, 1);
    assert_eq!(&compact_out[4 + c_hdr_len..].len(), &0usize);

    // 7. 验证共享无损基线 + 单次解码缓存走到 L4 的结果与单档 optimize_once(L4) 完全一致
    let lv4_once = optimize_once(&big_pdf, 4).expect("lv4 once");
    let lv4_sync = optimize_pdf_sync(&big_pdf, 10, 0).expect("lv4 sync");
    assert_eq!(lv4_sync.level, 4);
    assert_eq!(lv4_sync.page_count, 1);
    assert_eq!(lv4_sync.bytes, lv4_once.bytes);

    // 8. 验证 InvokeBody::Raw 与 InvokeBody::Json 字节数组回退兼容
    let sample_frame = vec![0u8, 31, 224, 0, 0, 0, 0, 0, b'%', b'P', b'D', b'F'];
    let extracted_raw = crate::commands::extract_invoke_raw_bytes(
        &tauri::ipc::InvokeBody::Raw(sample_frame.clone()),
    )
    .expect("extract InvokeBody::Raw");
    assert_eq!(extracted_raw, sample_frame);

    let json_arr = serde_json::Value::Array(
        sample_frame
            .iter()
            .map(|&b| serde_json::Value::from(b))
            .collect(),
    );
    let extracted_json = crate::commands::extract_invoke_raw_bytes(
        &tauri::ipc::InvokeBody::Json(json_arr),
    )
    .expect("extract InvokeBody::Json array");
    assert_eq!(extracted_json, sample_frame);
}

fn find_xobject_image<'a>(doc: &'a PdfDocumentModel, key: &str) -> Option<&'a PdfStream> {
    let root = doc.resolve_key(&doc.trailer, "Root")?.as_dict()?;
    let pages = doc.resolve_key(root, "Pages")?.as_dict()?;
    let first_page = pages.get("Kids")?.as_array()?.first()?;
    let page = doc.resolve(first_page)?.as_dict()?;
    let resources = doc.resolve_key(page, "Resources")?.as_dict()?;
    let xobjs = doc.resolve_key(resources, "XObject")?.as_dict()?;
    doc.resolve_key(xobjs, key)?.as_stream()
}
