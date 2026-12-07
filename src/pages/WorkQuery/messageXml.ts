export interface XmlElementData {
  readonly __xmlKind: 'element';
  readonly tagName: string;
  readonly attributes: Array<{ name: string; value: string }>;
  readonly children: Array<XmlElementData | { readonly __xmlKind: 'text'; readonly text: string }>;
  readonly innerText: string;
  readonly rawXml: string;
}

export interface XmlDocumentData {
  readonly __xmlKind: 'document';
  readonly root: XmlElementData;
  readonly rawXml: string;
}

export type XmlNodeData = XmlDocumentData | XmlElementData;

export function isXmlNodeData(val: unknown): val is XmlNodeData {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    '__xmlKind' in (val as Record<string, unknown>) &&
    ((val as Record<string, unknown>).__xmlKind === 'document' ||
      (val as Record<string, unknown>).__xmlKind === 'element')
  );
}

function escapeXmlText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeXmlAttr(s: string): string {
  return escapeXmlText(s).replace(/"/g, '&quot;');
}

export function serializeXmlElement(el: XmlElementData, pretty: boolean, depth = 0): string {
  const indent = pretty ? '  '.repeat(depth) : '';
  const attrs = el.attributes.map((a) => ` ${a.name}="${escapeXmlAttr(a.value)}"`).join('');
  if (el.children.length === 0) {
    return `${indent}<${el.tagName}${attrs}/>`;
  }
  const hasElementChild = el.children.some((c) => c.__xmlKind === 'element');
  if (!hasElementChild) {
    const inner = el.children
      .map((c) => (c.__xmlKind === 'text' ? escapeXmlText(c.text) : ''))
      .join('');
    return `${indent}<${el.tagName}${attrs}>${inner}</${el.tagName}>`;
  }
  const innerLines = el.children
    .map((c) => {
      if (c.__xmlKind === 'element') {
        return serializeXmlElement(c, pretty, depth + 1);
      }
      const trimmed = c.text.trim();
      if (!trimmed) return '';
      return pretty ? `${'  '.repeat(depth + 1)}${escapeXmlText(trimmed)}` : escapeXmlText(c.text);
    })
    .filter(Boolean);
  if (!pretty) {
    return `<${el.tagName}${attrs}>${innerLines.join('')}</${el.tagName}>`;
  }
  return `${indent}<${el.tagName}${attrs}>\n${innerLines.join('\n')}\n${indent}</${el.tagName}>`;
}

export function serializeXmlNode(node: XmlNodeData, pretty: boolean): string {
  if (node.__xmlKind === 'document') {
    return serializeXmlElement(node.root, pretty, 0);
  }
  return serializeXmlElement(node, pretty, 0);
}

function domElementToData(el: Element): XmlElementData {
  const attributes = Array.from(el.attributes).map((a) => ({
    name: a.name,
    value: a.value,
  }));
  const children: XmlElementData['children'] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      children.push(domElementToData(child as Element));
    } else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
      const text = child.nodeValue ?? '';
      if (text.trim().length > 0) {
        children.push({ __xmlKind: 'text', text });
      }
    }
  }
  const innerText = el.textContent ?? '';
  let rawXml = '';
  try {
    rawXml = new XMLSerializer().serializeToString(el);
  } catch {
    rawXml = `<${el.tagName}/>`;
  }
  return {
    __xmlKind: 'element',
    tagName: el.tagName,
    attributes,
    children,
    innerText,
    rawXml,
  };
}

export function parseXmlText(raw: string): XmlDocumentData {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('<')) {
    throw new Error('文本不以 < 开头，非有效 XML');
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(trimmed, 'application/xml');
  const parseErr = doc.getElementsByTagName('parsererror')[0];
  if (parseErr) {
    throw new Error(parseErr.textContent?.trim().slice(0, 160) || 'XML 语法错误');
  }
  if (!doc.documentElement) {
    throw new Error('XML 缺少根元素');
  }
  return {
    __xmlKind: 'document',
    root: domElementToData(doc.documentElement),
    rawXml: trimmed,
  };
}
