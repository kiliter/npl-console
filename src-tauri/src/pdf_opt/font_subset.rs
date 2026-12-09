use std::collections::{BTreeMap, HashMap, HashSet};

/// TrueType 字形重编号结果（用于 `CIDToGIDMap` 为 `Identity` 的 `CIDFontType2`）。
///
/// 单据里的嵌入字体往往已只保留用到的字形轮廓，但 `loca`/`hmtx`/`cmap` 仍按整套字库
/// （数万个字形）保留。此处仅保留有轮廓的字形（以及组合字形递归引用的部件）并重新编号，
/// 同时生成 `CID -> 新字形号` 映射表；被丢弃的空字形（如空格）统一映射到末尾新增的空字形，
/// 避免落到可能绘制方框的 `.notdef`。
#[derive(Debug, Clone)]
pub struct TrueTypeSubset {
    pub font: Vec<u8>,
    /// 2 字节大端一项的 CID → 字形号映射，长度为 `原字形数 * 2`。
    pub cid_to_gid: Vec<u8>,
    pub glyphs: usize,
}

#[inline]
fn read_u16(b: &[u8], o: usize) -> u16 {
    u16::from_be_bytes([b[o], b[o + 1]])
}

#[inline]
fn read_i16(b: &[u8], o: usize) -> i16 {
    i16::from_be_bytes([b[o], b[o + 1]])
}

#[inline]
fn read_u32(b: &[u8], o: usize) -> u32 {
    u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

#[inline]
fn put_u16(b: &mut [u8], o: usize, v: u16) {
    let bytes = v.to_be_bytes();
    b[o] = bytes[0];
    b[o + 1] = bytes[1];
}

#[inline]
fn put_u32(b: &mut [u8], o: usize, v: u32) {
    let bytes = v.to_be_bytes();
    b[o] = bytes[0];
    b[o + 1] = bytes[1];
    b[o + 2] = bytes[2];
    b[o + 3] = bytes[3];
}

fn table_checksum(data: &[u8]) -> u32 {
    let mut sum = 0u32;
    let mut chunks = data.chunks_exact(4);
    for chunk in &mut chunks {
        let word = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        sum = sum.wrapping_add(word);
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut last = [0u8; 4];
        last[..rem.len()].copy_from_slice(rem);
        sum = sum.wrapping_add(u32::from_be_bytes(last));
    }
    sum
}

/// 返回 `None` 表示不需要（或无法安全地）精简：如非 TrueType `glyf` 轮廓字体、
/// 表结构损坏，或精简后字形数量并未减少。
pub fn subset_truetype(font: &[u8]) -> Option<TrueTypeSubset> {
    if font.len() < 12 {
        return None;
    }
    let version = read_u32(font, 0);
    // 仅处理标准 TrueType（0x00010000 或 'true'），跳过 CFF/OTF/TTC。
    if version != 0x0001_0000 && version != 0x7472_7565 {
        return None;
    }
    let count = usize::from(read_u16(font, 4));
    let mut tables: HashMap<[u8; 4], &[u8]> = HashMap::with_capacity(count);
    for i in 0..count {
        let at = 12usize.checked_add(i.checked_mul(16)?)?;
        if at.checked_add(16)? > font.len() {
            return None;
        }
        let tag = [font[at], font[at + 1], font[at + 2], font[at + 3]];
        let offset = read_u32(font, at + 8) as usize;
        let length = read_u32(font, at + 12) as usize;
        let end = offset.checked_add(length)?;
        if end > font.len() {
            return None;
        }
        tables.insert(tag, &font[offset..end]);
    }

    let head = *tables.get(b"head")?;
    let maxp = *tables.get(b"maxp")?;
    let hhea = *tables.get(b"hhea")?;
    let loca = *tables.get(b"loca")?;
    let glyf = *tables.get(b"glyf")?;
    let hmtx = *tables.get(b"hmtx")?;

    if head.len() < 54 || maxp.len() < 6 || hhea.len() < 36 {
        return None;
    }
    let num_glyphs = usize::from(read_u16(maxp, 4));
    if num_glyphs == 0 {
        return None;
    }
    let index_to_loc_format = read_i16(head, 50);
    if index_to_loc_format != 0 && index_to_loc_format != 1 {
        return None;
    }
    let long_loca = index_to_loc_format == 1;
    let loca_entry_size = if long_loca { 4usize } else { 2usize };
    if loca.len() < (num_glyphs + 1).checked_mul(loca_entry_size)? {
        return None;
    }

    let offset_of = |gid: usize| -> usize {
        if long_loca {
            read_u32(loca, gid * 4) as usize
        } else {
            usize::from(read_u16(loca, gid * 2)) * 2
        }
    };
    let glyph_bytes = |gid: usize| -> &[u8] {
        let start = offset_of(gid);
        let end = offset_of(gid + 1);
        if end <= start || end > glyf.len() {
            &[]
        } else {
            &glyf[start..end]
        }
    };

    // 保留 .notdef (0)、所有有轮廓的字形，以及组合字形递归引用的部件。
    let mut keep: HashSet<usize> = HashSet::new();
    let mut pending: Vec<usize> = vec![0];
    for gid in 1..num_glyphs {
        if !glyph_bytes(gid).is_empty() {
            pending.push(gid);
        }
    }
    while let Some(gid) = pending.pop() {
        if !keep.insert(gid) {
            continue;
        }
        let data = glyph_bytes(gid);
        if data.len() >= 10 && read_i16(data, 0) < 0 {
            for comp in components(data) {
                let cid = usize::from(comp.gid);
                if cid < num_glyphs && !keep.contains(&cid) {
                    pending.push(cid);
                }
            }
        }
    }

    let mut kept: Vec<usize> = keep.into_iter().collect();
    kept.sort_unstable();
    let empty_gid = kept.len();
    let total = kept.len() + 1;
    if total >= num_glyphs || total > usize::from(u16::MAX) {
        return None;
    }

    let mut new_id: HashMap<usize, u16> = HashMap::with_capacity(kept.len());
    for (i, &orig) in kept.iter().enumerate() {
        new_id.insert(orig, i as u16);
    }

    // 重建 glyf + loca（统一采用长格式 32 位偏移）
    let mut glyf_out: Vec<u8> = Vec::new();
    let mut loca_out = vec![0u8; (total + 1) * 4];
    for (i, &orig_gid) in kept.iter().enumerate() {
        let current_off = u32::try_from(glyf_out.len()).ok()?;
        put_u32(&mut loca_out, i * 4, current_off);
        let mut data = glyph_bytes(orig_gid).to_vec();
        if data.len() >= 10 && read_i16(&data, 0) < 0 {
            let comps = components(&data);
            for comp in comps {
                let mapped = *new_id.get(&usize::from(comp.gid))?;
                put_u16(&mut data, comp.at, mapped);
            }
        }
        glyf_out.extend_from_slice(&data);
        while !glyf_out.len().is_multiple_of(4) {
            glyf_out.push(0);
        }
    }
    let final_off = u32::try_from(glyf_out.len()).ok()?;
    put_u32(&mut loca_out, kept.len() * 4, final_off);
    put_u32(&mut loca_out, total * 4, final_off);

    // 重建 hmtx（全部写成长度量）
    let number_of_h_metrics = usize::from(read_u16(hhea, 34));
    if number_of_h_metrics == 0 || hmtx.len() < number_of_h_metrics * 4 {
        return None;
    }
    let metric = |gid: usize| -> (u16, i16) {
        if gid < number_of_h_metrics {
            (read_u16(hmtx, gid * 4), read_i16(hmtx, gid * 4 + 2))
        } else {
            let lsb_at = number_of_h_metrics * 4 + (gid - number_of_h_metrics) * 2;
            let advance = read_u16(hmtx, (number_of_h_metrics - 1) * 4);
            let lsb = if lsb_at + 2 <= hmtx.len() {
                read_i16(hmtx, lsb_at)
            } else {
                0
            };
            (advance, lsb)
        }
    };
    let mut hmtx_out = vec![0u8; total * 4];
    for (i, &orig_gid) in kept.iter().enumerate() {
        let (advance, lsb) = metric(orig_gid);
        put_u16(&mut hmtx_out, i * 4, advance);
        put_u16(&mut hmtx_out, i * 4 + 2, lsb as u16);
    }

    let mut head_out = head.to_vec();
    put_u16(&mut head_out, 50, 1); // indexToLocFormat = long
    put_u32(&mut head_out, 8, 0); // checkSumAdjustment，组装完成后回填

    let mut maxp_out = maxp.to_vec();
    put_u16(&mut maxp_out, 4, total as u16);

    let mut hhea_out = hhea.to_vec();
    put_u16(&mut hhea_out, 34, total as u16);

    // 最小合法 cmap（platform 3, encoding 1, format 4，仅含结束段）：
    // CID 字体按 CIDToGIDMap 取字形，不依赖 cmap，保留空表以兼容要求 cmap 存在的解析器。
    let cmap = vec![
        0, 0, 0, 1, // version, numTables
        0, 3, 0, 1, 0, 0, 0, 12, // platform 3, encoding 1, offset 12
        0, 4, 0, 24, 0, 0, // format 4, length 24, language
        0, 2, 0, 2, 0, 0, 0, 0, // segCountX2=2, searchRange=2, entrySelector=0, rangeShift=0
        0xff, 0xff, // endCode
        0, 0, // reservedPad
        0xff, 0xff, // startCode
        0, 1, // idDelta
        0, 0, // idRangeOffset
    ];

    // post 格式 3：不携带字形名称。
    let mut post = vec![0u8; 32];
    put_u32(&mut post, 0, 0x0003_0000);
    if let Some(&old_post) = tables.get(b"post") {
        if old_post.len() >= 32 {
            post[4..16].copy_from_slice(&old_post[4..16]);
            // 16..32 内存用量字段保持 0
        }
    }

    // 保留渲染与指令依赖的基础表；依赖原字形号的表（GSUB/GPOS/kern/vmtx 等）直接移除。
    let mut out_tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    out_tables.insert(*b"head", head_out);
    out_tables.insert(*b"hhea", hhea_out);
    out_tables.insert(*b"maxp", maxp_out);
    out_tables.insert(*b"loca", loca_out);
    out_tables.insert(*b"glyf", glyf_out);
    out_tables.insert(*b"hmtx", hmtx_out);
    out_tables.insert(*b"cmap", cmap);
    out_tables.insert(*b"post", post);
    for tag in [b"OS/2", b"name", b"cvt ", b"fpgm", b"prep", b"gasp"] {
        if let Some(&raw) = tables.get(tag) {
            out_tables.insert(*tag, raw.to_vec());
        }
    }

    let num_tables = out_tables.len();
    let mut power = 1usize;
    let mut log2 = 0u16;
    while power * 2 <= num_tables {
        power *= 2;
        log2 += 1;
    }
    let header_len = 12 + num_tables * 16;
    let mut header = vec![0u8; header_len];
    put_u32(&mut header, 0, 0x0001_0000);
    put_u16(&mut header, 4, num_tables as u16);
    put_u16(&mut header, 6, (power * 16) as u16);
    put_u16(&mut header, 8, log2);
    put_u16(&mut header, 10, ((num_tables - power) * 16) as u16);

    let mut body = Vec::new();
    let mut offset = header_len;
    let mut head_offset = 0usize;
    for (i, (tag, data)) in out_tables.iter().enumerate() {
        let at = 12 + i * 16;
        header[at..at + 4].copy_from_slice(tag);
        put_u32(&mut header, at + 4, table_checksum(data));
        put_u32(&mut header, at + 8, u32::try_from(offset).ok()?);
        put_u32(&mut header, at + 12, u32::try_from(data.len()).ok()?);
        if tag == b"head" {
            head_offset = offset;
        }
        body.extend_from_slice(data);
        let pad = (4 - (data.len() % 4)) % 4;
        body.resize(body.len() + pad, 0);
        offset = offset.checked_add(data.len() + pad)?;
    }

    let mut result = Vec::with_capacity(header.len() + body.len());
    result.extend_from_slice(&header);
    result.extend_from_slice(&body);
    let adjustment = 0xB1B0_AFBAu32.wrapping_sub(table_checksum(&result));
    put_u32(&mut result, head_offset + 8, adjustment);

    let mut cid_to_gid = vec![0u8; num_glyphs * 2];
    let empty_u16 = empty_gid as u16;
    for gid in 0..num_glyphs {
        let mapped = new_id.get(&gid).copied().unwrap_or(empty_u16);
        put_u16(&mut cid_to_gid, gid * 2, mapped);
    }

    Some(TrueTypeSubset {
        font: result,
        cid_to_gid,
        glyphs: total,
    })
}

struct ComponentRef {
    gid: u16,
    at: usize,
}

/// 扫描组合字形中各部件的字形号及其在字节切片中的偏移。
fn components(data: &[u8]) -> Vec<ComponentRef> {
    let mut found = Vec::new();
    let mut p = 10usize;
    while p + 4 <= data.len() {
        let flags = read_u16(data, p);
        let gid = read_u16(data, p + 2);
        found.push(ComponentRef { gid, at: p + 2 });
        p += 4;
        p += if (flags & 0x0001) != 0 { 4 } else { 2 }; // ARG_1_AND_2_ARE_WORDS
        if (flags & 0x0008) != 0 {
            p += 2; // WE_HAVE_A_SCALE
        } else if (flags & 0x0040) != 0 {
            p += 4; // WE_HAVE_AN_X_AND_Y_SCALE
        } else if (flags & 0x0080) != 0 {
            p += 8; // WE_HAVE_A_TWO_BY_TWO
        }
        if (flags & 0x0020) == 0 {
            break; // MORE_COMPONENTS
        }
    }
    found
}
