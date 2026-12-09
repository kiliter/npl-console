use std::collections::{BTreeMap, HashMap, HashSet};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::{self, FilterType};
use image::{ExtendedColorType, GrayImage, ImageFormat, RgbImage};
use md5::{Digest, Md5};

use crate::pdf_opt::font_subset::subset_truetype;
use crate::pdf_opt::objects::{
    decode_stream, deflate, write_document, write_value, PdfDict, PdfDocumentModel, PdfRef,
    PdfStream, PdfValue,
};

/// 上传接口只接受 2 MiB 以内的请求（超过返回 HTTP 413）；为 multipart 表头预留 8 KiB。
pub const UPLOAD_LIMIT: usize = 2 * 1024 * 1024;
pub const FILE_LIMIT: usize = UPLOAD_LIMIT - 8 * 1024;

/// 压缩档位：0 为无损；1 起逐级有损，仅在无损结果仍超过目标上限时启用。
pub const OPTIMIZE_LEVELS: [&str; 5] = [
    "无损（去重 + 字体精简）",
    "非 JPEG 图片转高质量 JPEG",
    "图片长边降到 2000 像素",
    "图片长边降到 1500 像素",
    "图片长边降到 1100 像素",
];

#[derive(Debug, Clone)]
pub struct OptimizeResult {
    pub bytes: Vec<u8>,
    pub level: u8,
    pub before: usize,
    pub fonts_subset: usize,
    pub objects_merged: usize,
}

impl OptimizeResult {
    pub fn label(&self) -> &'static str {
        OPTIMIZE_LEVELS
            .get(usize::from(self.level))
            .copied()
            .unwrap_or("无损（去重 + 字体精简）")
    }

    pub fn lossy(&self) -> bool {
        self.level > 0
    }

    pub fn fits(&self, limit: usize) -> bool {
        self.bytes.len() <= limit
    }
}

/// 按档位依次尝试压缩，返回第一份不超过 `limit` 的结果；
/// 若所有档位都超过 `limit`，则返回体积最小的一份；文件无法解析或已加密时返回 `None`。
pub fn optimize_pdf_sync(
    bytes: &[u8],
    limit: usize,
    start_level: u8,
) -> Option<OptimizeResult> {
    let mut best: Option<OptimizeResult> = None;
    for level in start_level..(OPTIMIZE_LEVELS.len() as u8) {
        let Some(result) = optimize_once(bytes, level) else {
            return best;
        };
        let fits = result.bytes.len() <= limit;
        if best
            .as_ref()
            .is_none_or(|b| result.bytes.len() < b.bytes.len())
        {
            best = Some(result.clone());
        }
        if fits {
            return Some(result);
        }
    }
    best
}

/// 执行单个档位的压缩整理；每次都从原始字节重新解析，保证各档位之间互不干扰。
pub fn optimize_once(bytes: &[u8], level: u8) -> Option<OptimizeResult> {
    if usize::from(level) >= OPTIMIZE_LEVELS.len() {
        return None;
    }
    let mut doc = PdfDocumentModel::parse(bytes).ok()?;
    if doc.encrypted() {
        return None;
    }
    let merged = dedupe(&mut doc);
    let fonts = subset_fonts(&mut doc);
    // 字体精简后各字体生成的 CIDToGIDMap 流可能完全一致，再执行一次去重。
    let merged_again = if fonts > 0 { dedupe(&mut doc) } else { 0 };
    if level > 0 {
        recompress_images(&mut doc, level);
    }
    let out = write_document(&doc).ok()?;
    Some(OptimizeResult {
        bytes: out,
        level,
        before: bytes.len(),
        fonts_subset: fonts,
        objects_merged: merged + merged_again,
    })
}

// ---------------- 去重 ----------------

const KEEP_TYPES: &[&str] = &[
    "Catalog",
    "Pages",
    "Page",
    "Annot",
    "Sig",
    "OCG",
    "OCMD",
    "Outlines",
    "StructTreeRoot",
    "StructElem",
    "MCR",
    "OBJR",
    "Action",
];

const KEEP_KEYS: &[&str] = &[
    "Parent", "Kids", "Rect", "FT", "P", "Next", "Prev", "First", "Last",
];

/// 页面、页面树、批注、表单域等带身份或双向链接的对象不可合并；
/// 字体、字体文件、图片、表单 XObject、资源字典等内容完全相同即可安全合并。
fn is_mergeable(value: &PdfValue) -> bool {
    match value {
        PdfValue::Stream(stm) => {
            if let Some(t) = stm.dict.get("Type").and_then(PdfValue::as_name) {
                if KEEP_TYPES.contains(&t) {
                    return false;
                }
            }
            true
        }
        PdfValue::Dict(dict) => {
            if let Some(t) = dict.get("Type").and_then(PdfValue::as_name) {
                if KEEP_TYPES.contains(&t) {
                    return false;
                }
            }
            if dict.keys().any(|k| KEEP_KEYS.contains(&k.as_str())) {
                return false;
            }
            true
        }
        PdfValue::Array(_) => true,
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum SigKey {
    Unique(u32),
    Hash([u8; 16]),
}

fn md5_digest(data: &[u8]) -> [u8; 16] {
    let mut hasher = Md5::new();
    hasher.update(data);
    hasher.finalize().into()
}

/// 分区细化去重：先按自身内容分组，再把引用替换为目标所在组编号反复细化，直到组数收敛，
/// 能够正确处理互相引用的对象图。返回被合并掉的对象数量。
fn dedupe(doc: &mut PdfDocumentModel) -> usize {
    let ids: Vec<u32> = doc.objects.keys().copied().collect();
    if ids.len() < 2 {
        return 0;
    }

    let mergeable: HashMap<u32, bool> = ids
        .iter()
        .map(|&id| (id, is_mergeable(&doc.objects[&id])))
        .collect();
    let mut data_hash: HashMap<u32, [u8; 16]> = HashMap::new();
    for &id in &ids {
        if let PdfValue::Stream(stm) = &doc.objects[&id] {
            data_hash.insert(id, md5_digest(&stm.data));
        }
    }

    let signature = |id: u32, ref_fmt: &dyn Fn(PdfRef) -> String| -> SigKey {
        if !mergeable[&id] {
            return SigKey::Unique(id);
        }
        let mut buf = Vec::new();
        let val = &doc.objects[&id];
        match val {
            PdfValue::Stream(stm) => {
                let mut dict = stm.dict.clone();
                dict.shift_remove("Length");
                if write_value(&mut buf, &PdfValue::Dict(dict), Some(ref_fmt)).is_err() {
                    return SigKey::Unique(id);
                }
                buf.push(b'S');
                if let Some(h) = data_hash.get(&id) {
                    buf.extend_from_slice(h);
                }
            }
            other => {
                if write_value(&mut buf, other, Some(ref_fmt)).is_err() {
                    return SigKey::Unique(id);
                }
            }
        }
        SigKey::Hash(md5_digest(&buf))
    };

    let classify = |ref_fmt: &dyn Fn(PdfRef) -> String| -> (HashMap<u32, usize>, usize) {
        let mut groups: HashMap<SigKey, usize> = HashMap::with_capacity(ids.len());
        let mut cls: HashMap<u32, usize> = HashMap::with_capacity(ids.len());
        for &id in &ids {
            let key = signature(id, ref_fmt);
            let next_group = groups.len();
            let group_id = *groups.entry(key).or_insert(next_group);
            cls.insert(id, group_id);
        }
        (cls, groups.len())
    };

    let (mut cls, mut group_count) = classify(&|_| "R".to_string());
    for _ in 0..32 {
        let prev = &cls;
        let (next, next_count) = classify(&|r| match prev.get(&r.id) {
            Some(&c) => format!("C{c}"),
            None => format!("Cx{}", r.id),
        });
        cls = next;
        if next_count == group_count {
            break;
        }
        group_count = next_count;
    }

    let mut representative: HashMap<usize, u32> = HashMap::new();
    let mut replace: HashMap<u32, u32> = HashMap::new();
    for &id in &ids {
        let c = cls[&id];
        let rep = *representative.entry(c).or_insert(id);
        if rep != id {
            replace.insert(id, rep);
        }
    }
    if replace.is_empty() {
        return 0;
    }

    for &id in replace.keys() {
        doc.objects.remove(&id);
    }
    for val in doc.objects.values_mut() {
        remap_value(val, &replace);
    }
    for val in doc.trailer.values_mut() {
        remap_value(val, &replace);
    }
    replace.len()
}

fn remap_value(v: &mut PdfValue, replace: &HashMap<u32, u32>) {
    match v {
        PdfValue::Ref(r) => {
            if let Some(&to) = replace.get(&r.id) {
                *r = PdfRef::new(to, 0);
            }
        }
        PdfValue::Array(items) => {
            for item in items {
                remap_value(item, replace);
            }
        }
        PdfValue::Dict(dict) => {
            for val in dict.values_mut() {
                remap_value(val, replace);
            }
        }
        PdfValue::Stream(stm) => {
            for val in stm.dict.values_mut() {
                remap_value(val, replace);
            }
        }
        _ => {}
    }
}

// ---------------- 字体精简 ----------------

/// 仅精简满足安全条件的字体文件：被 `CIDFontType2` 引用、`CIDToGIDMap` 为 `Identity`、
/// 上层 `Type0` 字体编码为横排 `Identity-H`，且未被简单 TrueType 字体共用。
/// 返回成功精简的字体文件数量。
fn subset_fonts(doc: &mut PdfDocumentModel) -> usize {
    let mut users: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
    let mut unsafe_files: HashSet<u32> = HashSet::new();
    let mut unsafe_cids: HashSet<u32> = HashSet::new();

    for (&id, val) in &doc.objects {
        let Some(dict) = val.as_dict() else {
            continue;
        };
        if dict.get("Type").and_then(PdfValue::as_name) != Some("Font") {
            continue;
        }
        let subtype = dict.get("Subtype").and_then(PdfValue::as_name);
        if subtype == Some("Type0") {
            let encoding = doc
                .resolve_key(dict, "Encoding")
                .and_then(PdfValue::as_name);
            if let Some(descendants) = doc
                .resolve_key(dict, "DescendantFonts")
                .and_then(PdfValue::as_array)
            {
                for d in descendants {
                    if let Some(r) = d.as_ref() {
                        if encoding != Some("Identity-H") {
                            unsafe_cids.insert(r.id);
                        }
                    }
                }
            }
            continue;
        }

        let descriptor = doc
            .resolve_key(dict, "FontDescriptor")
            .and_then(PdfValue::as_dict);
        let Some(file_ref) = descriptor
            .and_then(|d| d.get("FontFile2"))
            .and_then(PdfValue::as_ref)
        else {
            continue;
        };

        if subtype == Some("CIDFontType2") {
            if let Some(map_val) = dict.get("CIDToGIDMap") {
                if !matches!(map_val, PdfValue::Null) && map_val.as_name() != Some("Identity") {
                    unsafe_files.insert(file_ref.id);
                }
            }
            users.entry(file_ref.id).or_default().push(id);
        } else {
            // 简单 TrueType 字体按字符码查 cmap，不能裁剪 cmap。
            unsafe_files.insert(file_ref.id);
        }
    }

    // 竖排等非 Identity-H 的 Type0 字体下的 CIDFont：其字体文件不精简。
    for (&file_id, cids) in &users {
        if cids.iter().any(|cid| unsafe_cids.contains(cid)) {
            unsafe_files.insert(file_id);
        }
    }

    let mut done = 0usize;
    for (file_id, cids) in users {
        if unsafe_files.contains(&file_id) {
            continue;
        }
        let (orig_len, orig_dict, raw) = {
            let Some(PdfValue::Stream(stream)) = doc.objects.get(&file_id) else {
                continue;
            };
            let Some(raw) = decode_stream(stream, Some(doc)) else {
                continue;
            };
            (stream.data.len(), stream.dict.clone(), raw)
        };
        let Some(subset) = subset_truetype(&raw) else {
            continue;
        };
        let font_data = deflate(&subset.font);
        let map_data = deflate(&subset.cid_to_gid);
        if font_data.len() + map_data.len() >= orig_len {
            continue;
        }

        let mut new_dict = orig_dict;
        new_dict.shift_remove("DecodeParms");
        new_dict.insert(
            "Filter".to_string(),
            PdfValue::Name("FlateDecode".to_string()),
        );
        new_dict.insert(
            "Length1".to_string(),
            PdfValue::Int(subset.font.len() as i64),
        );
        doc.objects.insert(
            file_id,
            PdfValue::Stream(PdfStream {
                dict: new_dict,
                data: font_data,
            }),
        );

        let mut map_dict = PdfDict::new();
        map_dict.insert(
            "Filter".to_string(),
            PdfValue::Name("FlateDecode".to_string()),
        );
        let map_ref = doc.add(PdfValue::Stream(PdfStream {
            dict: map_dict,
            data: map_data,
        }));

        for cid_id in cids {
            if let Some(PdfValue::Dict(font_dict)) = doc.objects.get_mut(&cid_id) {
                font_dict.insert("CIDToGIDMap".to_string(), PdfValue::Ref(map_ref));
            }
        }
        done += 1;
    }
    done
}

// ---------------- 图片压缩（仅超限时） ----------------

fn color_components(doc: &PdfDocumentModel, color_space: Option<&PdfValue>) -> Option<usize> {
    let cs = doc.resolve(color_space?)?;
    if let Some(name) = cs.as_name() {
        return match name {
            "DeviceRGB" | "RGB" => Some(3),
            "DeviceGray" | "G" => Some(1),
            _ => None,
        };
    }
    if let Some(arr) = cs.as_array() {
        if arr.len() > 1 && arr[0].as_name() == Some("ICCBased") {
            if let Some(PdfValue::Stream(icc)) = doc.resolve(&arr[1]) {
                if let Some(n) = doc.resolve_key(&icc.dict, "N").and_then(PdfValue::as_int) {
                    if n == 1 || n == 3 {
                        return Some(n as usize);
                    }
                }
            }
        }
    }
    None
}

enum ImageFilterKind {
    None,
    Flate,
    Dct,
    Other,
}

fn image_filter_kind(doc: &PdfDocumentModel, dict: &PdfDict) -> ImageFilterKind {
    let Some(raw) = dict.get("Filter") else {
        return ImageFilterKind::None;
    };
    let Some(resolved) = doc.resolve(raw) else {
        return ImageFilterKind::Other;
    };
    if matches!(resolved, PdfValue::Null) {
        return ImageFilterKind::None;
    }
    let name = match resolved {
        PdfValue::Name(n) => Some(n.as_str()),
        PdfValue::Array(arr) if arr.is_empty() => return ImageFilterKind::None,
        PdfValue::Array(arr) if arr.len() == 1 => arr[0].as_name(),
        _ => None,
    };
    match name {
        Some("DCTDecode" | "DCT") => ImageFilterKind::Dct,
        Some("FlateDecode" | "Fl") => ImageFilterKind::Flate,
        _ => ImageFilterKind::Other,
    }
}

fn recompress_images(doc: &mut PdfDocumentModel, level: u8) {
    let max_side: u32 = match level {
        2 => 2000,
        3 => 1500,
        4 => 1100,
        _ => u32::MAX,
    };
    let quality: u8 = if level == 1 { 92 } else { 88 };

    // 被当作 SMask 的透明通道图片必须保持无损。
    let mut masks: HashSet<u32> = HashSet::new();
    for val in doc.objects.values() {
        if let PdfValue::Stream(stm) = val {
            if let Some(r) = stm.dict.get("SMask").and_then(PdfValue::as_ref) {
                masks.insert(r.id);
            }
        }
    }

    let ids: Vec<u32> = doc.objects.keys().copied().collect();
    for id in ids {
        if masks.contains(&id) {
            continue;
        }
        let replacement = {
            let Some(PdfValue::Stream(stm)) = doc.objects.get(&id) else {
                continue;
            };
            let dict = &stm.dict;
            if dict.get("Subtype").and_then(PdfValue::as_name) != Some("Image") {
                continue;
            }
            if dict.get("ImageMask").and_then(PdfValue::as_bool) == Some(true)
                || dict
                    .get("Decode")
                    .is_some_and(|v| !matches!(v, PdfValue::Null))
                || dict
                    .get("Mask")
                    .is_some_and(|v| !matches!(v, PdfValue::Null))
            {
                continue;
            }
            let (Some(w_i64), Some(h_i64)) = (
                doc.resolve_key(dict, "Width").and_then(PdfValue::as_int),
                doc.resolve_key(dict, "Height").and_then(PdfValue::as_int),
            ) else {
                continue;
            };
            if w_i64 <= 0
                || h_i64 <= 0
                || w_i64 > 65_535
                || h_i64 > 65_535
                || w_i64.saturating_mul(h_i64) < 10_000
            {
                continue;
            }
            let width = w_i64 as u32;
            let height = h_i64 as u32;
            if doc
                .resolve_key(dict, "BitsPerComponent")
                .and_then(PdfValue::as_int)
                != Some(8)
            {
                continue;
            }
            let Some(channels) = color_components(doc, dict.get("ColorSpace")) else {
                continue;
            };
            let has_mask = dict
                .get("SMask")
                .is_some_and(|v| !matches!(v, PdfValue::Null));
            let needs_resize = !has_mask && (width > max_side || height > max_side);
            let filter_kind = image_filter_kind(doc, dict);

            let encoded = match filter_kind {
                ImageFilterKind::Dct => {
                    if !needs_resize {
                        continue; // 原有 JPEG 仅在需要降分辨率时重编码
                    }
                    reencode_jpeg_bytes(&stm.data, channels, max_side, quality)
                }
                ImageFilterKind::Flate | ImageFilterKind::None => {
                    let Some(raw) = decode_stream(stm, Some(doc)) else {
                        continue;
                    };
                    reencode_raw_pixels(
                        &raw,
                        width,
                        height,
                        channels,
                        if needs_resize { Some(max_side) } else { None },
                        quality,
                    )
                }
                ImageFilterKind::Other => None,
            };

            let Some((jpeg_bytes, new_w, new_h)) = encoded else {
                continue;
            };
            if jpeg_bytes.len() >= stm.data.len() && !needs_resize {
                continue;
            }
            let mut next = dict.clone();
            next.shift_remove("DecodeParms");
            next.insert(
                "Filter".to_string(),
                PdfValue::Name("DCTDecode".to_string()),
            );
            next.insert("Width".to_string(), PdfValue::Int(i64::from(new_w)));
            next.insert("Height".to_string(), PdfValue::Int(i64::from(new_h)));
            next.insert("BitsPerComponent".to_string(), PdfValue::Int(8));
            next.insert(
                "ColorSpace".to_string(),
                PdfValue::Name(if channels == 1 {
                    "DeviceGray".to_string()
                } else {
                    "DeviceRGB".to_string()
                }),
            );
            Some(PdfValue::Stream(PdfStream {
                dict: next,
                data: jpeg_bytes,
            }))
        };

        if let Some(new_stream) = replacement {
            doc.objects.insert(id, new_stream);
        }
    }
}

fn scaled_dimensions(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let long_side = width.max(height);
    if long_side <= max_side {
        return (width, height);
    }
    let scale = f64::from(max_side) / f64::from(long_side);
    let nw = ((f64::from(width) * scale).round() as u32).max(1);
    let nh = ((f64::from(height) * scale).round() as u32).max(1);
    (nw, nh)
}

fn encode_jpeg_pixels(
    pixels: &[u8],
    width: u32,
    height: u32,
    channels: usize,
    quality: u8,
) -> Option<Vec<u8>> {
    let color_type = match channels {
        1 => ExtendedColorType::L8,
        3 => ExtendedColorType::Rgb8,
        _ => return None,
    };
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder.encode(pixels, width, height, color_type).ok()?;
    Some(out)
}

fn reencode_jpeg_bytes(
    data: &[u8],
    channels: usize,
    max_side: u32,
    quality: u8,
) -> Option<(Vec<u8>, u32, u32)> {
    let decoded = image::load_from_memory_with_format(data, ImageFormat::Jpeg).ok()?;
    let (new_w, new_h) = scaled_dimensions(decoded.width(), decoded.height(), max_side);
    if channels == 1 {
        let gray = decoded.to_luma8();
        let resized = if new_w != gray.width() || new_h != gray.height() {
            imageops::resize(&gray, new_w, new_h, FilterType::Triangle)
        } else {
            gray
        };
        let jpeg = encode_jpeg_pixels(resized.as_raw(), resized.width(), resized.height(), 1, quality)?;
        Some((jpeg, resized.width(), resized.height()))
    } else {
        let rgb = decoded.to_rgb8();
        let resized = if new_w != rgb.width() || new_h != rgb.height() {
            imageops::resize(&rgb, new_w, new_h, FilterType::Triangle)
        } else {
            rgb
        };
        let jpeg = encode_jpeg_pixels(resized.as_raw(), resized.width(), resized.height(), 3, quality)?;
        Some((jpeg, resized.width(), resized.height()))
    }
}

fn reencode_raw_pixels(
    raw: &[u8],
    width: u32,
    height: u32,
    channels: usize,
    max_side: Option<u32>,
    quality: u8,
) -> Option<(Vec<u8>, u32, u32)> {
    let expected = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(channels)?;
    if raw.len() < expected {
        return None;
    }
    let slice = &raw[..expected];
    let (target_w, target_h) = match max_side {
        Some(limit) => scaled_dimensions(width, height, limit),
        None => (width, height),
    };

    if target_w == width && target_h == height {
        let jpeg = encode_jpeg_pixels(slice, width, height, channels, quality)?;
        return Some((jpeg, width, height));
    }

    if channels == 1 {
        let gray = GrayImage::from_raw(width, height, slice.to_vec())?;
        let resized = imageops::resize(&gray, target_w, target_h, FilterType::Triangle);
        let jpeg = encode_jpeg_pixels(resized.as_raw(), resized.width(), resized.height(), 1, quality)?;
        Some((jpeg, resized.width(), resized.height()))
    } else {
        let rgb = RgbImage::from_raw(width, height, slice.to_vec())?;
        let resized = imageops::resize(&rgb, target_w, target_h, FilterType::Triangle);
        let jpeg = encode_jpeg_pixels(resized.as_raw(), resized.width(), resized.height(), 3, quality)?;
        Some((jpeg, resized.width(), resized.height()))
    }
}
