use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fmt;
use std::io::{Read, Write};

use flate2::read::{DeflateDecoder, ZlibDecoder};
use flate2::write::ZlibEncoder;
use flate2::Compression;
use indexmap::IndexMap;

/// PDF 间接对象引用（`id gen R`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct PdfRef {
    pub id: u32,
    pub gen: u16,
}

impl PdfRef {
    pub const fn new(id: u32, gen: u16) -> Self {
        Self { id, gen }
    }
}

/// PDF 字典（保序，键不带前导斜杠）。
pub type PdfDict = IndexMap<String, PdfValue>;

/// PDF 流对象：字典 + 编码后的原始字节数据（与 `/Filter` 对应）。
#[derive(Debug, Clone)]
pub struct PdfStream {
    pub dict: PdfDict,
    pub data: Vec<u8>,
}

/// 极简 PDF 对象值模型，只为解析、整理与重写 PDF 服务。
#[derive(Debug, Clone)]
pub enum PdfValue {
    Null,
    Bool(bool),
    Int(i64),
    Real(f64),
    Name(String),
    Str { bytes: Vec<u8>, hex: bool },
    Ref(PdfRef),
    Array(Vec<PdfValue>),
    Dict(PdfDict),
    Stream(PdfStream),
}

impl PdfValue {
    pub fn as_name(&self) -> Option<&str> {
        match self {
            Self::Name(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_int(&self) -> Option<i64> {
        match self {
            Self::Int(v) => Some(*v),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(v) => Some(*v),
            _ => None,
        }
    }

    pub fn as_ref(&self) -> Option<PdfRef> {
        match self {
            Self::Ref(r) => Some(*r),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[PdfValue]> {
        match self {
            Self::Array(arr) => Some(arr.as_slice()),
            _ => None,
        }
    }

    pub fn as_dict(&self) -> Option<&PdfDict> {
        match self {
            Self::Dict(d) => Some(d),
            _ => None,
        }
    }

    pub fn as_stream(&self) -> Option<&PdfStream> {
        match self {
            Self::Stream(s) => Some(s),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PdfFormatError(pub String);

impl PdfFormatError {
    pub fn new(msg: impl Into<String>) -> Self {
        Self(msg.into())
    }
}

impl fmt::Display for PdfFormatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "PDF 结构错误：{}", self.0)
    }
}

impl std::error::Error for PdfFormatError {}

/// 解析内部使用：区分普通 PDF 值与裸关键字（如 `obj`、`endobj`、`stream`、`n`/`f`）。
enum LexItem {
    Value(PdfValue),
    Keyword(String),
}

const MAX_LEX_DEPTH: usize = 256;
const MAX_XREF_ENTRIES: i64 = 2_000_000;
const MAX_OBJSTM_ENTRIES: i64 = 1_000_000;

#[inline]
fn is_white(c: u8) -> bool {
    matches!(c, 0 | 9 | 10 | 12 | 13 | 32)
}

#[inline]
fn is_delimiter(c: u8) -> bool {
    matches!(
        c,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

#[inline]
fn is_regular(c: u8) -> bool {
    !is_white(c) && !is_delimiter(c)
}

#[inline]
fn is_digit(c: u8) -> bool {
    c.is_ascii_digit()
}

struct Lexer<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Lexer<'a> {
    fn new(b: &'a [u8], p: usize) -> Self {
        Self {
            b,
            p: p.min(b.len()),
        }
    }

    fn skip_white(&mut self) {
        while self.p < self.b.len() {
            let c = self.b[self.p];
            if is_white(c) {
                self.p += 1;
            } else if c == b'%' {
                while self.p < self.b.len() && self.b[self.p] != 10 && self.b[self.p] != 13 {
                    self.p += 1;
                }
            } else {
                break;
            }
        }
    }

    fn value(&mut self) -> Result<LexItem, PdfFormatError> {
        self.value_with_depth(0)
    }

    fn value_with_depth(&mut self, depth: usize) -> Result<LexItem, PdfFormatError> {
        if depth > MAX_LEX_DEPTH {
            return Err(PdfFormatError::new("PDF 嵌套层级过深"));
        }
        self.skip_white();
        if self.p >= self.b.len() {
            return Err(PdfFormatError::new("文件意外结束"));
        }
        let c = self.b[self.p];
        if c == b'/' {
            return Ok(LexItem::Value(PdfValue::Name(self.read_name())));
        }
        if c == b'(' {
            return Ok(LexItem::Value(self.read_literal()));
        }
        if c == b'<' {
            if self.p + 1 < self.b.len() && self.b[self.p + 1] == b'<' {
                return Ok(LexItem::Value(PdfValue::Dict(self.read_dict(depth + 1)?)));
            }
            return Ok(LexItem::Value(self.read_hex()));
        }
        if c == b'[' {
            self.p += 1;
            let mut list = Vec::new();
            loop {
                self.skip_white();
                if self.p >= self.b.len() {
                    return Err(PdfFormatError::new("数组未结束"));
                }
                if self.b[self.p] == b']' {
                    self.p += 1;
                    return Ok(LexItem::Value(PdfValue::Array(list)));
                }
                match self.value_with_depth(depth + 1)? {
                    LexItem::Value(item) => list.push(item),
                    LexItem::Keyword(kw) => {
                        return Err(PdfFormatError::new(format!("数组中出现 {kw}")));
                    }
                }
            }
        }
        if is_digit(c) || c == b'+' || c == b'-' || c == b'.' {
            return Ok(LexItem::Value(self.read_number()));
        }
        if is_regular(c) {
            let start = self.p;
            while self.p < self.b.len() && is_regular(self.b[self.p]) {
                self.p += 1;
            }
            let word = String::from_utf8_lossy(&self.b[start..self.p]);
            return Ok(match word.as_ref() {
                "true" => LexItem::Value(PdfValue::Bool(true)),
                "false" => LexItem::Value(PdfValue::Bool(false)),
                "null" => LexItem::Value(PdfValue::Null),
                _ => LexItem::Keyword(word.into_owned()),
            });
        }
        self.p += 1;
        Err(PdfFormatError::new(format!("意外字符 0x{c:x}")))
    }

    fn read_name(&mut self) -> String {
        self.p += 1;
        let mut out = Vec::new();
        while self.p < self.b.len() && is_regular(self.b[self.p]) {
            let c = self.b[self.p];
            if c == b'#' && self.p + 2 < self.b.len() {
                if let (Some(hi), Some(lo)) = (
                    hex_nibble(self.b[self.p + 1]),
                    hex_nibble(self.b[self.p + 2]),
                ) {
                    out.push((hi << 4) | lo);
                    self.p += 3;
                    continue;
                }
            }
            out.push(c);
            self.p += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    fn read_literal(&mut self) -> PdfValue {
        self.p += 1;
        let mut out = Vec::new();
        let mut depth: i32 = 1;
        while self.p < self.b.len() {
            let c = self.b[self.p];
            self.p += 1;
            if c == b'\\' {
                if self.p >= self.b.len() {
                    break;
                }
                let e = self.b[self.p];
                self.p += 1;
                match e {
                    b'n' => out.push(10),
                    b'r' => out.push(13),
                    b't' => out.push(9),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    13 => {
                        if self.p < self.b.len() && self.b[self.p] == 10 {
                            self.p += 1;
                        }
                    }
                    10 => {}
                    b'0'..=b'7' => {
                        let mut v = u16::from(e - b'0');
                        for _ in 0..2 {
                            if self.p >= self.b.len() {
                                break;
                            }
                            let d = self.b[self.p];
                            if !(b'0'..=b'7').contains(&d) {
                                break;
                            }
                            v = v * 8 + u16::from(d - b'0');
                            self.p += 1;
                        }
                        out.push((v & 0xff) as u8);
                    }
                    _ => out.push(e),
                }
                continue;
            }
            if c == b'(' {
                depth += 1;
            } else if c == b')' {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            out.push(c);
        }
        PdfValue::Str {
            bytes: out,
            hex: false,
        }
    }

    fn read_hex(&mut self) -> PdfValue {
        self.p += 1;
        let mut digits = Vec::new();
        while self.p < self.b.len() && self.b[self.p] != b'>' {
            let c = self.b[self.p];
            self.p += 1;
            if let Some(v) = hex_nibble(c) {
                digits.push(v);
            }
        }
        if self.p < self.b.len() && self.b[self.p] == b'>' {
            self.p += 1;
        }
        if digits.len() % 2 == 1 {
            digits.push(0);
        }
        let mut bytes = Vec::with_capacity(digits.len() / 2);
        for &[hi, lo] in digits.as_chunks::<2>().0 {
            bytes.push((hi << 4) | lo);
        }
        PdfValue::Str { bytes, hex: true }
    }

    fn read_dict(&mut self, depth: usize) -> Result<PdfDict, PdfFormatError> {
        self.p += 2;
        let mut dict = PdfDict::new();
        loop {
            self.skip_white();
            if self.p >= self.b.len() {
                return Err(PdfFormatError::new("字典未结束"));
            }
            if self.b[self.p] == b'>' && self.p + 1 < self.b.len() && self.b[self.p + 1] == b'>' {
                self.p += 2;
                return Ok(dict);
            }
            let key = match self.value_with_depth(depth)? {
                LexItem::Value(PdfValue::Name(name)) => name,
                _ => return Err(PdfFormatError::new("字典键不是名称")),
            };
            self.skip_white();
            if self.p < self.b.len()
                && self.b[self.p] == b'>'
                && self.p + 1 < self.b.len()
                && self.b[self.p + 1] == b'>'
            {
                dict.insert(key, PdfValue::Null);
                continue;
            }
            match self.value_with_depth(depth)? {
                LexItem::Value(v) => {
                    dict.insert(key, v);
                }
                LexItem::Keyword(kw) => {
                    return Err(PdfFormatError::new(format!("字典值出现 {kw}")));
                }
            }
        }
    }

    fn read_number(&mut self) -> PdfValue {
        let start = self.p;
        self.p += 1;
        while self.p < self.b.len() {
            let c = self.b[self.p];
            if is_digit(c) || c == b'.' || c == b'-' {
                self.p += 1;
            } else {
                break;
            }
        }
        let text = String::from_utf8_lossy(&self.b[start..self.p]);
        if !text.contains('.') {
            let n = text.parse::<i64>().unwrap_or(0);
            if n >= 0 && !text.starts_with('+') && !text.starts_with('-') {
                let save = self.p;
                self.skip_white();
                if self.p < self.b.len() && is_digit(self.b[self.p]) {
                    let g0 = self.p;
                    while self.p < self.b.len() && is_digit(self.b[self.p]) {
                        self.p += 1;
                    }
                    let gen_str = String::from_utf8_lossy(&self.b[g0..self.p]);
                    if let (Ok(id), Ok(gen)) = (u32::try_from(n), gen_str.parse::<u16>()) {
                        self.skip_white();
                        if self.p < self.b.len()
                            && self.b[self.p] == b'R'
                            && (self.p + 1 >= self.b.len() || !is_regular(self.b[self.p + 1]))
                        {
                            self.p += 1;
                            return PdfValue::Ref(PdfRef::new(id, gen));
                        }
                    }
                }
                self.p = save;
            }
            return PdfValue::Int(n);
        }
        // 处理“--1”“1.2.3”等不规范数字，无法解析时回退 0.0。
        let normalized = if text.starts_with("--") {
            let trimmed = text.trim_start_matches('-');
            format!("-{trimmed}")
        } else {
            text.into_owned()
        };
        PdfValue::Real(normalized.parse::<f64>().unwrap_or(0.0))
    }

    fn integer(&mut self) -> Option<i64> {
        match self.value().ok()? {
            LexItem::Value(PdfValue::Int(v)) => Some(v),
            _ => None,
        }
    }

    fn keyword(&mut self, word: &str) -> bool {
        self.skip_white();
        let bytes = word.as_bytes();
        if self.p + bytes.len() > self.b.len() {
            return false;
        }
        if &self.b[self.p..self.p + bytes.len()] != bytes {
            return false;
        }
        if self.p + bytes.len() < self.b.len() && is_regular(self.b[self.p + bytes.len()]) {
            return false;
        }
        self.p += bytes.len();
        true
    }
}

#[inline]
fn hex_nibble(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'A'..=b'F' => Some(c - b'A' + 10),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    }
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > haystack.len() || haystack.len() - from < needle.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|idx| from + idx)
}

fn rfind_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .rposition(|w| w == needle)
}

/// 解码流数据：仅支持压缩整理所需的 `FlateDecode`（含 PNG/TIFF 预测器）；
/// 遇到其他过滤器返回 `None`，由调用方原样保留。
pub fn decode_stream(stream: &PdfStream, doc: Option<&PdfDocumentModel>) -> Option<Vec<u8>> {
    let resolved_filter = resolve_maybe(doc, stream.dict.get("Filter"));
    let filters = value_as_list(resolved_filter);
    let resolved_parms = resolve_maybe(doc, stream.dict.get("DecodeParms"));
    let parms = value_as_list(resolved_parms);

    let mut data = stream.data.clone();
    for (i, f) in filters.iter().enumerate() {
        let name = f.as_name()?;
        if name != "FlateDecode" && name != "Fl" {
            return None;
        }
        data = inflate(&data).ok()?;
        let parm = parms.get(i).copied().and_then(|p| resolve_maybe(doc, Some(p)));
        if let Some(PdfValue::Dict(dict)) = parm {
            data = unpredict(&data, dict, doc);
        }
    }
    Some(data)
}

fn resolve_maybe<'a>(
    doc: Option<&'a PdfDocumentModel>,
    value: Option<&'a PdfValue>,
) -> Option<&'a PdfValue> {
    match (doc, value) {
        (Some(d), Some(v)) => d.resolve(v),
        (None, v) => v,
        (Some(_), None) => None,
    }
}

fn value_as_list(value: Option<&PdfValue>) -> Vec<&PdfValue> {
    match value {
        None | Some(PdfValue::Null) => Vec::new(),
        Some(PdfValue::Array(arr)) => arr.iter().collect(),
        Some(v) => vec![v],
    }
}

/// 解压 Flate 数据：优先标准 zlib，失败后回退原始 deflate 或跳过 2 字节 zlib 头。
pub fn inflate(data: &[u8]) -> Result<Vec<u8>, PdfFormatError> {
    let mut out = Vec::new();
    if ZlibDecoder::new(data).read_to_end(&mut out).is_ok() {
        return Ok(out);
    }
    out.clear();
    if DeflateDecoder::new(data).read_to_end(&mut out).is_ok() {
        return Ok(out);
    }
    if data.len() > 2 && (data[0] & 0x0f) == 8 {
        out.clear();
        if DeflateDecoder::new(&data[2..]).read_to_end(&mut out).is_ok() {
            return Ok(out);
        }
    }
    Err(PdfFormatError::new("Flate 数据损坏"))
}

/// 使用指定压缩级别进行 zlib 压缩。
pub fn deflate_with_level(data: &[u8], level: Compression) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), level);
    let _ = encoder.write_all(data);
    encoder.finish().unwrap_or_default()
}

/// 使用默认均衡压缩级别（6）进行 zlib 压缩（速度较 level 9 快 2.5~4 倍，适合 ObjStm / XRef 与中间写出）。
pub fn deflate_default(data: &[u8]) -> Vec<u8> {
    deflate_with_level(data, Compression::default())
}

/// 使用最高压缩级别（9）进行 zlib 压缩（适合单次执行的字体子集流压缩）。
pub fn deflate(data: &[u8]) -> Vec<u8> {
    deflate_with_level(data, Compression::best())
}

fn unpredict(data: &[u8], parms: &PdfDict, doc: Option<&PdfDocumentModel>) -> Vec<u8> {
    let int_of = |key: &str, fallback: i64| -> i64 {
        resolve_maybe(doc, parms.get(key))
            .and_then(PdfValue::as_int)
            .unwrap_or(fallback)
    };

    let predictor = int_of("Predictor", 1);
    if predictor < 2 {
        return data.to_vec();
    }
    let colors = int_of("Colors", 1);
    let bpc = int_of("BitsPerComponent", 8);
    let columns = int_of("Columns", 1);
    if colors <= 0 || bpc <= 0 || columns <= 0 {
        return data.to_vec();
    }

    let bpp = (((colors * bpc + 7) / 8) as usize).max(1);
    let row_bytes = ((colors * bpc * columns + 7) / 8) as usize;
    if row_bytes == 0 {
        return data.to_vec();
    }

    if predictor == 2 {
        if bpc != 8 {
            return data.to_vec();
        }
        let mut out = data.to_vec();
        let mut row = 0;
        while row + row_bytes <= out.len() {
            for i in bpp..row_bytes {
                out[row + i] = out[row + i].wrapping_add(out[row + i - bpp]);
            }
            row += row_bytes;
        }
        return out;
    }

    let stride = row_bytes + 1;
    let rows = data.len() / stride;
    let mut out = vec![0u8; rows * row_bytes];
    let mut prev = vec![0u8; row_bytes];
    for r in 0..rows {
        let filter_type = data[r * stride];
        let src = r * stride + 1;
        let dst = r * row_bytes;
        for i in 0..row_bytes {
            let x = data[src + i];
            let a = if i >= bpp { out[dst + i - bpp] } else { 0 };
            let b = prev[i];
            let c = if i >= bpp { prev[i - bpp] } else { 0 };
            let v = match filter_type {
                1 => x.wrapping_add(a),
                2 => x.wrapping_add(b),
                3 => x.wrapping_add(((u16::from(a) + u16::from(b)) >> 1) as u8),
                4 => {
                    let ai = i32::from(a);
                    let bi = i32::from(b);
                    let ci = i32::from(c);
                    let p = ai + bi - ci;
                    let pa = (p - ai).abs();
                    let pb = (p - bi).abs();
                    let pc = (p - ci).abs();
                    let pred = if pa <= pb && pa <= pc {
                        a
                    } else if pb <= pc {
                        b
                    } else {
                        c
                    };
                    x.wrapping_add(pred)
                }
                _ => x,
            };
            out[dst + i] = v;
        }
        prev.copy_from_slice(&out[dst..dst + row_bytes]);
    }
    out
}

/// 已解析的整份 PDF 文档模型：对象表 + 尾部字典。
#[derive(Debug, Clone)]
pub struct PdfDocumentModel {
    pub objects: BTreeMap<u32, PdfValue>,
    pub trailer: PdfDict,
}

impl PdfDocumentModel {
    pub fn new(objects: BTreeMap<u32, PdfValue>, trailer: PdfDict) -> Self {
        Self { objects, trailer }
    }

    pub fn resolve<'a>(&'a self, value: &'a PdfValue) -> Option<&'a PdfValue> {
        let mut current = value;
        for _ in 0..32 {
            match current {
                PdfValue::Ref(r) => {
                    current = self.objects.get(&r.id)?;
                }
                _ => return Some(current),
            }
        }
        Some(current)
    }

    pub fn resolve_key<'a>(&'a self, dict: &'a PdfDict, key: &str) -> Option<&'a PdfValue> {
        dict.get(key).and_then(|v| self.resolve(v))
    }

    pub fn encrypted(&self) -> bool {
        matches!(self.trailer.get("Encrypt"), Some(v) if !matches!(v, PdfValue::Null))
    }

    pub fn next_id(&self) -> u32 {
        self.objects
            .keys()
            .next_back()
            .copied()
            .unwrap_or(0)
            .saturating_add(1)
    }

    pub fn add(&mut self, value: PdfValue) -> PdfRef {
        let id = self.next_id();
        self.objects.insert(id, value);
        PdfRef::new(id, 0)
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, PdfFormatError> {
        match XrefReader::new(bytes).read() {
            Ok(doc) => Ok(doc),
            Err(_) => XrefReader::new(bytes).scan(),
        }
    }

    /// 遍历 `/Root -> /Pages` 页面树精确统计 PDF 页数（带环路保护，无法解析页面树时返回 0）。
    pub fn page_count(&self) -> usize {
        let Some(root_dict) = self.resolve_key(&self.trailer, "Root").and_then(PdfValue::as_dict) else {
            return 0;
        };
        let Some(pages_val) = root_dict.get("Pages") else {
            return 0;
        };

        let mut visited: HashSet<u32> = HashSet::new();
        let mut stack: Vec<&PdfValue> = vec![pages_val];
        let mut count = 0usize;

        while let Some(node_val) = stack.pop() {
            if let PdfValue::Ref(r) = node_val {
                if !visited.insert(r.id) {
                    continue;
                }
            }
            let Some(dict) = self.resolve(node_val).and_then(PdfValue::as_dict) else {
                continue;
            };
            let node_type = dict.get("Type").and_then(PdfValue::as_name);
            if node_type == Some("Page") {
                count += 1;
                continue;
            }
            if let Some(kids) = self.resolve_key(dict, "Kids").and_then(PdfValue::as_array) {
                for kid in kids.iter().rev() {
                    stack.push(kid);
                }
            } else if node_type != Some("Pages") {
                count += 1;
            }
        }

        if count > 0 {
            return count;
        }
        self.resolve(pages_val)
            .and_then(PdfValue::as_dict)
            .and_then(|d| self.resolve_key(d, "Count"))
            .and_then(PdfValue::as_int)
            .filter(|&n| n > 0)
            .map(|n| n as usize)
            .unwrap_or(0)
    }
}

#[derive(Debug, Clone, Copy)]
struct XrefEntry {
    /// type 1：文件偏移；type 2：对象流编号。
    offset: usize,
    /// type 2：对象流内序号；type 1 为 -1。
    index: isize,
}

struct XrefReader<'a> {
    b: &'a [u8],
    entries: BTreeMap<u32, XrefEntry>,
    trailer: Option<PdfDict>,
}

impl<'a> XrefReader<'a> {
    fn new(b: &'a [u8]) -> Self {
        Self {
            b,
            entries: BTreeMap::new(),
            trailer: None,
        }
    }

    fn read(mut self) -> Result<PdfDocumentModel, PdfFormatError> {
        let at = rfind_bytes(self.b, b"startxref")
            .ok_or_else(|| PdfFormatError::new("缺少 startxref"))?;
        let mut lexer = Lexer::new(self.b, at + 9);
        let mut offset = lexer.integer();
        let mut seen = HashSet::new();
        while let Some(off) = offset {
            if off <= 0 {
                break;
            }
            let off_usize = usize::try_from(off).ok().unwrap_or(usize::MAX);
            if off_usize >= self.b.len() || !seen.insert(off_usize) {
                break;
            }
            let section = self.read_section(off_usize)?;
            if self.trailer.is_none() {
                self.trailer = Some(section.clone());
            }
            if let Some(stm) = section.get("XRefStm").and_then(PdfValue::as_int) {
                if let Ok(stm_usize) = usize::try_from(stm) {
                    if stm_usize > 0 && stm_usize < self.b.len() && seen.insert(stm_usize) {
                        let _ = self.read_section(stm_usize)?;
                    }
                }
            }
            offset = section.get("Prev").and_then(PdfValue::as_int);
        }

        let has_root = self
            .trailer
            .as_ref()
            .and_then(|t| t.get("Root"))
            .map(|v| !matches!(v, PdfValue::Null))
            .unwrap_or(false);
        if !has_root || self.entries.is_empty() {
            return Err(PdfFormatError::new("xref 无效"));
        }
        self.load()
    }

    /// 读一个 xref 段（传统表或 XRef 流），已有条目（更新版本）不覆盖。
    fn read_section(&mut self, offset: usize) -> Result<PdfDict, PdfFormatError> {
        let mut lexer = Lexer::new(self.b, offset);
        if lexer.keyword("xref") {
            loop {
                lexer.skip_white();
                if lexer.keyword("trailer") {
                    break;
                }
                let start = lexer
                    .integer()
                    .ok_or_else(|| PdfFormatError::new("xref 表损坏"))?;
                let count = lexer
                    .integer()
                    .ok_or_else(|| PdfFormatError::new("xref 表损坏"))?;
                if start < 0 || !(0..=MAX_XREF_ENTRIES).contains(&count) {
                    return Err(PdfFormatError::new("xref 表范围异常"));
                }
                for i in 0..count {
                    let off = lexer
                        .integer()
                        .ok_or_else(|| PdfFormatError::new("xref 表项损坏"))?;
                    let _gen = lexer.integer();
                    let kind = match lexer.value()? {
                        LexItem::Keyword(kw) => kw,
                        _ => return Err(PdfFormatError::new("xref 表项损坏")),
                    };
                    if kind == "n" && off > 0 {
                        if let (Ok(id), Ok(off_usize)) =
                            (u32::try_from(start + i), usize::try_from(off))
                        {
                            self.entries.entry(id).or_insert(XrefEntry {
                                offset: off_usize,
                                index: -1,
                            });
                        }
                    }
                }
            }
            return match lexer.value()? {
                LexItem::Value(PdfValue::Dict(d)) => Ok(d),
                _ => Err(PdfFormatError::new("trailer 损坏")),
            };
        }

        // xref 流
        let (_, val) = self.object_at(offset, None)?;
        let stream = match val {
            PdfValue::Stream(s) => s,
            _ => return Err(PdfFormatError::new("xref 流损坏")),
        };
        let data = decode_stream(&stream, None)
            .ok_or_else(|| PdfFormatError::new("xref 流过滤器不支持"))?;
        let w_arr = stream
            .dict
            .get("W")
            .and_then(PdfValue::as_array)
            .ok_or_else(|| PdfFormatError::new("xref 流缺少 W"))?;
        if w_arr.len() != 3 {
            return Err(PdfFormatError::new("xref 流 W 长度无效"));
        }
        let mut w = [0usize; 3];
        for (i, item) in w_arr.iter().enumerate() {
            let width = item
                .as_int()
                .ok_or_else(|| PdfFormatError::new("xref 流 W 字段无效"))?;
            if !(0..=8).contains(&width) {
                return Err(PdfFormatError::new("xref 流 W 宽度超出范围"));
            }
            w[i] = width as usize;
        }
        let row_len = w[0] + w[1] + w[2];
        if row_len == 0 {
            return Err(PdfFormatError::new("xref 流 W 全为 0"));
        }
        let size = stream
            .dict
            .get("Size")
            .and_then(PdfValue::as_int)
            .ok_or_else(|| PdfFormatError::new("xref 流缺少 Size"))?;
        if size < 0 {
            return Err(PdfFormatError::new("xref 流 Size 无效"));
        }
        let index: Vec<i64> = match stream.dict.get("Index").and_then(PdfValue::as_array) {
            Some(arr) => arr.iter().filter_map(PdfValue::as_int).collect(),
            None => vec![0, size],
        };

        let mut pos = 0usize;
        let read_field = |data: &[u8], pos: &mut usize, width: usize, fallback: u64| -> u64 {
            if width == 0 {
                return fallback;
            }
            let mut v = 0u64;
            for _ in 0..width {
                v = (v << 8) | u64::from(data[*pos]);
                *pos += 1;
            }
            v
        };

        let mut k = 0usize;
        while k + 1 < index.len() {
            let start = index[k];
            let count = index[k + 1];
            if start >= 0 && count > 0 {
                for i in 0..count {
                    if pos + row_len > data.len() {
                        break;
                    }
                    let entry_type = read_field(&data, &mut pos, w[0], 1);
                    let f2 = read_field(&data, &mut pos, w[1], 0);
                    let f3 = read_field(&data, &mut pos, w[2], 0);
                    if let Ok(id) = u32::try_from(start + i) {
                        if entry_type == 1 && f2 > 0 {
                            if let Ok(off_usize) = usize::try_from(f2) {
                                self.entries.entry(id).or_insert(XrefEntry {
                                    offset: off_usize,
                                    index: -1,
                                });
                            }
                        } else if entry_type == 2 {
                            if let (Ok(stm_id), Ok(idx)) =
                                (usize::try_from(f2), isize::try_from(f3))
                            {
                                self.entries.entry(id).or_insert(XrefEntry {
                                    offset: stm_id,
                                    index: idx,
                                });
                            }
                        }
                    }
                }
            }
            k += 2;
        }

        let mut result = stream.dict;
        result.shift_remove("Length");
        Ok(result)
    }

    /// 在指定偏移解析 `N G obj ... endobj`。
    fn object_at(
        &self,
        offset: usize,
        mut length_of: Option<&mut dyn FnMut(PdfRef) -> Option<usize>>,
    ) -> Result<(u32, PdfValue), PdfFormatError> {
        let mut lexer = Lexer::new(self.b, offset);
        let id = lexer
            .integer()
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(|| PdfFormatError::new(format!("偏移 {offset} 处不是对象")))?;
        let _gen = lexer.integer();
        if !lexer.keyword("obj") {
            return Err(PdfFormatError::new(format!("偏移 {offset} 处不是对象")));
        }
        let val = match lexer.value()? {
            LexItem::Value(v) => v,
            LexItem::Keyword(_) => {
                return Err(PdfFormatError::new(format!("对象 {id} 内容无效")));
            }
        };
        if let PdfValue::Dict(dict) = val {
            lexer.skip_white();
            if lexer.keyword("stream") {
                let mut start = lexer.p;
                if start < self.b.len() && self.b[start] == 13 {
                    start += 1;
                }
                if start < self.b.len() && self.b[start] == 10 {
                    start += 1;
                }
                let length = match dict.get("Length") {
                    Some(PdfValue::Int(n)) if *n >= 0 => usize::try_from(*n).ok(),
                    Some(PdfValue::Ref(r)) => length_of.as_mut().and_then(|f| f(*r)),
                    _ => None,
                };
                let end = match length {
                    Some(len)
                        if start
                            .checked_add(len)
                            .is_some_and(|e| e <= self.b.len() && self.endstream_near(e)) =>
                    {
                        start + len
                    }
                    _ => {
                        let found = find_bytes(self.b, b"endstream", start)
                            .ok_or_else(|| PdfFormatError::new("流未结束"))?;
                        let mut e = found;
                        if e > start && self.b[e - 1] == 10 {
                            e -= 1;
                        }
                        if e > start && self.b[e - 1] == 13 {
                            e -= 1;
                        }
                        e
                    }
                };
                return Ok((
                    id,
                    PdfValue::Stream(PdfStream {
                        dict,
                        data: self.b[start..end].to_vec(),
                    }),
                ));
            }
            return Ok((id, PdfValue::Dict(dict)));
        }
        Ok((id, val))
    }

    fn endstream_near(&self, pos: usize) -> bool {
        let mut lexer = Lexer::new(self.b, pos);
        lexer.keyword("endstream")
    }

    fn load(self) -> Result<PdfDocumentModel, PdfFormatError> {
        let mut objects = BTreeMap::new();
        let mut lengths: HashMap<u32, Option<usize>> = HashMap::new();
        let mut obj_streams: HashMap<u32, Vec<PdfValue>> = HashMap::new();

        let entries = &self.entries;
        let mut resolve_length = |r: PdfRef| -> Option<usize> {
            if let Some(&cached) = lengths.get(&r.id) {
                return cached;
            }
            let mut resolved = None;
            if let Some(entry) = entries.get(&r.id) {
                if entry.index < 0 {
                    if let Ok((_, PdfValue::Int(n))) = self.object_at(entry.offset, None) {
                        if n >= 0 {
                            resolved = usize::try_from(n).ok();
                        }
                    }
                }
            }
            lengths.insert(r.id, resolved);
            resolved
        };

        for (&id, &entry) in entries {
            if entry.index < 0 {
                if let Ok((_, val)) = self.object_at(entry.offset, Some(&mut resolve_length)) {
                    objects.insert(id, val);
                }
            } else if let Ok(stm_id) = u32::try_from(entry.offset) {
                let list = obj_streams.entry(stm_id).or_insert_with(|| {
                    let Some(stm_entry) = entries.get(&stm_id) else {
                        return Vec::new();
                    };
                    if stm_entry.index >= 0 {
                        return Vec::new();
                    }
                    let Ok((_, PdfValue::Stream(stm))) =
                        self.object_at(stm_entry.offset, Some(&mut resolve_length))
                    else {
                        return Vec::new();
                    };
                    let Some(data) = decode_stream(&stm, None) else {
                        return Vec::new();
                    };
                    let n = stm.dict.get("N").and_then(PdfValue::as_int).unwrap_or(0);
                    let first = stm
                        .dict
                        .get("First")
                        .and_then(PdfValue::as_int)
                        .unwrap_or(0);
                    if n <= 0
                        || n > MAX_OBJSTM_ENTRIES
                        || first < 0
                        || (first as usize) > data.len()
                    {
                        return Vec::new();
                    }
                    let first_usize = first as usize;
                    let mut head = Lexer::new(&data, 0);
                    let mut offsets = Vec::with_capacity(n as usize);
                    for _ in 0..n {
                        let _obj_id = head.integer();
                        let rel = head.integer().unwrap_or(0);
                        offsets.push(rel);
                    }
                    offsets
                        .into_iter()
                        .map(|rel| {
                            if rel < 0 {
                                return PdfValue::Null;
                            }
                            let Some(abs_off) = first_usize.checked_add(rel as usize) else {
                                return PdfValue::Null;
                            };
                            if abs_off >= data.len() {
                                return PdfValue::Null;
                            }
                            match Lexer::new(&data, abs_off).value() {
                                Ok(LexItem::Value(v)) => v,
                                _ => PdfValue::Null,
                            }
                        })
                        .collect()
                });
                let idx = entry.index as usize;
                if let Some(val) = list.get(idx) {
                    objects.insert(id, val.clone());
                }
            }
        }

        let mut trailer = self
            .trailer
            .ok_or_else(|| PdfFormatError::new("缺少 trailer"))?;
        strip_xref_trailer_keys(&mut trailer);
        Ok(PdfDocumentModel::new(objects, trailer))
    }

    /// xref 损坏时的兜底方案：整文件扫描 `N G obj`。
    fn scan(mut self) -> Result<PdfDocumentModel, PdfFormatError> {
        self.entries.clear();
        for (id, offset) in scan_object_headers(self.b) {
            self.entries.insert(id, XrefEntry { offset, index: -1 });
        }

        let mut objects = BTreeMap::new();
        let entry_list: Vec<(u32, XrefEntry)> =
            self.entries.iter().map(|(&k, &v)| (k, v)).collect();
        for (id, entry) in entry_list {
            let Ok((_, val)) = self.object_at(entry.offset, None) else {
                continue;
            };
            let objstm_info = match &val {
                PdfValue::Stream(stm)
                    if stm.dict.get("Type").and_then(PdfValue::as_name) == Some("ObjStm") =>
                {
                    let n = stm.dict.get("N").and_then(PdfValue::as_int).unwrap_or(0);
                    let first = stm
                        .dict
                        .get("First")
                        .and_then(PdfValue::as_int)
                        .unwrap_or(0);
                    decode_stream(stm, None).map(|data| (data, n, first))
                }
                _ => None,
            };
            objects.insert(id, val);
            if let Some((data, n, first)) = objstm_info {
                if n > 0 && n <= MAX_OBJSTM_ENTRIES && first >= 0 && (first as usize) <= data.len()
                {
                    let first_usize = first as usize;
                    let mut head = Lexer::new(&data, 0);
                    for _ in 0..n {
                        let (Some(inner_id), Some(rel)) = (head.integer(), head.integer()) else {
                            continue;
                        };
                        let Ok(inner_u32) = u32::try_from(inner_id) else {
                            continue;
                        };
                        if rel < 0 || objects.contains_key(&inner_u32) {
                            continue;
                        }
                        if let Some(abs_off) = first_usize.checked_add(rel as usize) {
                            if abs_off < data.len() {
                                if let Ok(LexItem::Value(inner_val)) =
                                    Lexer::new(&data, abs_off).value()
                                {
                                    objects.insert(inner_u32, inner_val);
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut found: Option<PdfDict> = None;
        if let Some(at) = rfind_bytes(self.b, b"trailer") {
            if let Ok(LexItem::Value(PdfValue::Dict(d))) = Lexer::new(self.b, at + 7).value() {
                if d.get("Root").is_some_and(|v| !matches!(v, PdfValue::Null)) {
                    found = Some(d);
                }
            }
        }
        if found.is_none() {
            for val in objects.values() {
                if let PdfValue::Stream(stm) = val {
                    if stm.dict.get("Type").and_then(PdfValue::as_name) == Some("XRef")
                        && stm
                            .dict
                            .get("Root")
                            .is_some_and(|v| !matches!(v, PdfValue::Null))
                    {
                        found = Some(stm.dict.clone());
                    }
                }
            }
        }
        if found.is_none() {
            for (&id, val) in &objects {
                if let PdfValue::Dict(d) = val {
                    if d.get("Type").and_then(PdfValue::as_name) == Some("Catalog") {
                        let mut d = PdfDict::new();
                        d.insert("Root".to_string(), PdfValue::Ref(PdfRef::new(id, 0)));
                        found = Some(d);
                    }
                }
            }
        }

        let mut trailer = found.ok_or_else(|| PdfFormatError::new("找不到文档目录"))?;
        objects.retain(|_, v| {
            !matches!(
                v,
                PdfValue::Stream(stm)
                    if matches!(
                        stm.dict.get("Type").and_then(PdfValue::as_name),
                        Some("XRef" | "ObjStm")
                    )
            )
        });
        strip_xref_trailer_keys(&mut trailer);
        trailer.shift_remove("Length");
        Ok(PdfDocumentModel::new(objects, trailer))
    }
}

fn strip_xref_trailer_keys(trailer: &mut PdfDict) {
    for key in [
        "Prev",
        "XRefStm",
        "Size",
        "Type",
        "W",
        "Index",
        "Filter",
        "DecodeParms",
    ] {
        trailer.shift_remove(key);
    }
}

/// 在原始字节流中扫描 `(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b` 模式。
fn scan_object_headers(b: &[u8]) -> Vec<(u32, usize)> {
    let mut found = Vec::new();
    let mut i = 0usize;
    while i < b.len() {
        let boundary = i == 0 || b[i - 1].is_ascii_whitespace() || b[i - 1] == 0;
        if boundary && is_digit(b[i]) {
            let id_start = i;
            let mut p = i;
            while p < b.len() && is_digit(b[p]) {
                p += 1;
            }
            let id_end = p;
            let ws1 = p;
            while p < b.len() && b[p].is_ascii_whitespace() {
                p += 1;
            }
            if p > ws1 && p < b.len() && is_digit(b[p]) {
                while p < b.len() && is_digit(b[p]) {
                    p += 1;
                }
                let ws2 = p;
                while p < b.len() && b[p].is_ascii_whitespace() {
                    p += 1;
                }
                if p > ws2
                    && p + 3 <= b.len()
                    && &b[p..p + 3] == b"obj"
                    && (p + 3 == b.len() || !b[p + 3].is_ascii_alphanumeric() && b[p + 3] != b'_')
                {
                    if let Ok(id_str) = std::str::from_utf8(&b[id_start..id_end]) {
                        if let Ok(id) = id_str.parse::<u32>() {
                            found.push((id, id_start));
                            i = p + 3;
                            continue;
                        }
                    }
                }
            }
            i = id_end;
            continue;
        }
        i += 1;
    }
    found
}

// ---------------- 写出 ----------------

fn write_name(out: &mut Vec<u8>, name: &str) {
    out.push(b'/');
    for &c in name.as_bytes() {
        if !(0x21..=0x7e).contains(&c) || c == b'#' || is_delimiter(c) {
            out.push(b'#');
            let _ = write!(out, "{c:02x}");
        } else {
            out.push(c);
        }
    }
}

fn format_real(d: f64) -> String {
    if !d.is_finite() {
        return "0".to_string();
    }
    if d == d.round() && d.abs() < 1e15 {
        return (d as i64).to_string();
    }
    let formatted = format!("{d:.6}");
    let trimmed = formatted.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 序列化单个 PDF 值；`ref_fmt` 用于自定义间接引用输出（重编号或签名计算）。
pub fn write_value(
    out: &mut Vec<u8>,
    v: &PdfValue,
    ref_fmt: Option<&dyn Fn(PdfRef) -> String>,
) -> Result<(), PdfFormatError> {
    match v {
        PdfValue::Null => out.extend_from_slice(b"null"),
        PdfValue::Bool(true) => out.extend_from_slice(b"true"),
        PdfValue::Bool(false) => out.extend_from_slice(b"false"),
        PdfValue::Int(n) => {
            let _ = write!(out, "{n}");
        }
        PdfValue::Real(d) => {
            out.extend_from_slice(format_real(*d).as_bytes());
        }
        PdfValue::Name(name) => write_name(out, name),
        PdfValue::Str { bytes, hex } => {
            if *hex {
                out.push(b'<');
                for &c in bytes {
                    let _ = write!(out, "{c:02x}");
                }
                out.push(b'>');
            } else {
                out.push(b'(');
                for &c in bytes {
                    match c {
                        b'(' | b')' | b'\\' => {
                            out.push(b'\\');
                            out.push(c);
                        }
                        13 => out.extend_from_slice(b"\\r"),
                        _ => out.push(c),
                    }
                }
                out.push(b')');
            }
        }
        PdfValue::Ref(r) => {
            if let Some(fmt_fn) = ref_fmt {
                out.extend_from_slice(fmt_fn(*r).as_bytes());
            } else {
                let _ = write!(out, "{} {} R", r.id, r.gen);
            }
        }
        PdfValue::Array(items) => {
            out.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                write_value(out, item, ref_fmt)?;
            }
            out.push(b']');
        }
        PdfValue::Dict(dict) => {
            out.extend_from_slice(b"<<");
            for (k, val) in dict {
                write_name(out, k);
                out.push(b' ');
                write_value(out, val, ref_fmt)?;
            }
            out.extend_from_slice(b">>");
        }
        PdfValue::Stream(_) => {
            return Err(PdfFormatError::new("流只能作为间接对象写出"));
        }
    }
    Ok(())
}

/// 写出字典但跳过指定键（并可选附加 `/Length`），彻底避免去重循环与流写出时频繁克隆 `PdfDict`。
pub fn write_dict_excluding(
    out: &mut Vec<u8>,
    dict: &PdfDict,
    skip_key: &str,
    extra_length: Option<usize>,
    ref_fmt: Option<&dyn Fn(PdfRef) -> String>,
) -> Result<(), PdfFormatError> {
    out.extend_from_slice(b"<<");
    for (k, val) in dict {
        if k == skip_key {
            continue;
        }
        write_name(out, k);
        out.push(b' ');
        write_value(out, val, ref_fmt)?;
    }
    if let Some(len) = extra_length {
        write_name(out, "Length");
        let _ = write!(out, " {len}");
    }
    out.extend_from_slice(b">>");
    Ok(())
}

/// 把文档写出为紧凑的 PDF 1.7：从尾部字典出发仅保留可达对象并重新编号，
/// 非流对象打包进 Flate 压缩的对象流（ObjStm），最后写出压缩 XRef 流。
pub fn write_document(doc: &PdfDocumentModel) -> Result<Vec<u8>, PdfFormatError> {
    write_document_with_compression(doc, Compression::default())
}

pub fn write_document_with_compression(
    doc: &PdfDocumentModel,
    compression: Compression,
) -> Result<Vec<u8>, PdfFormatError> {
    let mut order: Vec<u32> = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    let mut queue: VecDeque<&PdfValue> = VecDeque::new();

    fn visit<'a>(
        v: &'a PdfValue,
        doc: &'a PdfDocumentModel,
        seen: &mut HashSet<u32>,
        order: &mut Vec<u32>,
        queue: &mut VecDeque<&'a PdfValue>,
    ) {
        match v {
            PdfValue::Ref(r) => {
                if let Some(target) = doc.objects.get(&r.id) {
                    if seen.insert(r.id) {
                        order.push(r.id);
                        queue.push_back(target);
                    }
                }
            }
            PdfValue::Array(arr) => {
                for item in arr {
                    visit(item, doc, seen, order, queue);
                }
            }
            PdfValue::Dict(dict) => {
                for val in dict.values() {
                    visit(val, doc, seen, order, queue);
                }
            }
            PdfValue::Stream(stm) => {
                // /Length 写出时按实际字节数重算，旧的间接长度对象不再保留。
                for (k, val) in &stm.dict {
                    if k != "Length" {
                        visit(val, doc, seen, order, queue);
                    }
                }
            }
            _ => {}
        }
    }

    for val in doc.trailer.values() {
        visit(val, doc, &mut seen, &mut order, &mut queue);
    }
    while let Some(next_val) = queue.pop_front() {
        visit(next_val, doc, &mut seen, &mut order, &mut queue);
    }

    let mut number: HashMap<u32, u32> = HashMap::with_capacity(order.len());
    for (idx, &old_id) in order.iter().enumerate() {
        number.insert(old_id, (idx + 1) as u32);
    }

    let ref_fmt = |r: PdfRef| -> String {
        match number.get(&r.id) {
            Some(&new_id) => format!("{new_id} 0 R"),
            None => "null".to_string(),
        }
    };

    let mut out = Vec::with_capacity(64 * 1024);
    out.extend_from_slice(b"%PDF-1.7\n");
    out.extend_from_slice(&[0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);

    let mut offsets: HashMap<u32, usize> = HashMap::new();
    let mut in_stream: HashMap<u32, (u32, u16)> = HashMap::new();
    let mut plain: Vec<u32> = Vec::new();

    for &old_id in &order {
        let Some(value) = doc.objects.get(&old_id) else {
            continue;
        };
        if let PdfValue::Stream(stm) = value {
            let id = number[&old_id];
            offsets.insert(id, out.len());
            let _ = writeln!(out, "{id} 0 obj");
            write_dict_excluding(&mut out, &stm.dict, "Length", Some(stm.data.len()), Some(&ref_fmt))?;
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(&stm.data);
            out.extend_from_slice(b"\nendstream\nendobj\n");
        } else {
            plain.push(old_id);
        }
    }

    let mut next_id = (order.len() as u32) + 1;
    const PER_STREAM: usize = 100;
    for chunk in plain.chunks(PER_STREAM) {
        let stream_id = next_id;
        next_id += 1;
        let mut body = Vec::new();
        let mut head = Vec::new();
        for (i, &old_id) in chunk.iter().enumerate() {
            let id = number[&old_id];
            let _ = write!(&mut head, "{id} {} ", body.len());
            if let Some(obj) = doc.objects.get(&old_id) {
                write_value(&mut body, obj, Some(&ref_fmt))?;
            } else {
                body.extend_from_slice(b"null");
            }
            body.push(b'\n');
            in_stream.insert(id, (stream_id, i as u16));
        }
        let head_len = head.len();
        let mut combined = Vec::with_capacity(head_len + body.len());
        combined.extend_from_slice(&head);
        combined.extend_from_slice(&body);
        let data = deflate_with_level(&combined, compression);

        offsets.insert(stream_id, out.len());
        let _ = writeln!(out, "{stream_id} 0 obj");
        let mut objstm_dict = PdfDict::new();
        objstm_dict.insert("Type".to_string(), PdfValue::Name("ObjStm".to_string()));
        objstm_dict.insert("N".to_string(), PdfValue::Int(chunk.len() as i64));
        objstm_dict.insert("First".to_string(), PdfValue::Int(head_len as i64));
        objstm_dict.insert(
            "Filter".to_string(),
            PdfValue::Name("FlateDecode".to_string()),
        );
        objstm_dict.insert("Length".to_string(), PdfValue::Int(data.len() as i64));
        write_value(&mut out, &PdfValue::Dict(objstm_dict), None)?;
        out.extend_from_slice(b"\nstream\n");
        out.extend_from_slice(&data);
        out.extend_from_slice(b"\nendstream\nendobj\n");
    }

    let xref_id = next_id;
    let size = xref_id + 1;
    let xref_offset = out.len();
    offsets.insert(xref_id, xref_offset);

    let mut rows = Vec::with_capacity((size as usize) * 7);
    for id in 0..size {
        if id == 0 {
            rows.extend_from_slice(&[0, 0, 0, 0, 0, 0xff, 0xff]);
        } else if let Some(&(sid, index)) = in_stream.get(&id) {
            rows.push(2);
            rows.extend_from_slice(&sid.to_be_bytes());
            rows.extend_from_slice(&index.to_be_bytes());
        } else {
            let off = offsets.get(&id).copied().unwrap_or(0) as u32;
            rows.push(1);
            rows.extend_from_slice(&off.to_be_bytes());
            rows.extend_from_slice(&[0, 0]);
        }
    }
    let xref_data = deflate_with_level(&rows, compression);
    let mut xref_dict = PdfDict::new();
    xref_dict.insert("Type".to_string(), PdfValue::Name("XRef".to_string()));
    xref_dict.insert("Size".to_string(), PdfValue::Int(i64::from(size)));
    xref_dict.insert(
        "W".to_string(),
        PdfValue::Array(vec![PdfValue::Int(1), PdfValue::Int(4), PdfValue::Int(2)]),
    );
    xref_dict.insert(
        "Filter".to_string(),
        PdfValue::Name("FlateDecode".to_string()),
    );
    xref_dict.insert("Length".to_string(), PdfValue::Int(xref_data.len() as i64));
    for key in ["Root", "Info", "ID"] {
        if let Some(val) = doc.trailer.get(key) {
            if !matches!(val, PdfValue::Null) {
                xref_dict.insert(key.to_string(), val.clone());
            }
        }
    }
    let _ = writeln!(out, "{xref_id} 0 obj");
    write_value(&mut out, &PdfValue::Dict(xref_dict), Some(&ref_fmt))?;
    out.extend_from_slice(b"\nstream\n");
    out.extend_from_slice(&xref_data);
    let _ = write!(
        out,
        "\nendstream\nendobj\nstartxref\n{xref_offset}\n%%EOF\n"
    );
    Ok(out)
}
