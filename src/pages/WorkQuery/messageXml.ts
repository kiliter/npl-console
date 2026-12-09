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

const MAX_XML_DEPTH = 128;

export function serializeXmlElement(el: XmlElementData, pretty: boolean, depth = 0): string {
  // 采用显式迭代栈 + 深度上限，避免超深 XML 报文导致调用栈溢出
  type Frame =
    | { kind: 'open'; el: XmlElementData; depth: number }
    | { kind: 'close'; tagName: string; depth: number }
    | { kind: 'text'; text: string; depth: number };

  const out: string[] = [];
  const stack: Frame[] = [{ kind: 'open', el, depth }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === 'close') {
      const indent = pretty ? '  '.repeat(frame.depth) : '';
      out.push(`${indent}</${frame.tagName}>`);
      continue;
    }
    if (frame.kind === 'text') {
      const trimmed = frame.text.trim();
      if (!trimmed) continue;
      out.push(pretty ? `${'  '.repeat(frame.depth)}${escapeXmlText(trimmed)}` : escapeXmlText(frame.text));
      continue;
    }

    const cur = frame.el;
    const indent = pretty ? '  '.repeat(frame.depth) : '';
    const attrs = cur.attributes.map((a) => ` ${a.name}="${escapeXmlAttr(a.value)}"`).join('');

    if (cur.children.length === 0 || frame.depth >= MAX_XML_DEPTH) {
      out.push(`${indent}<${cur.tagName}${attrs}/>`);
      continue;
    }
    const hasElementChild = cur.children.some((c) => c.__xmlKind === 'element');
    if (!hasElementChild) {
      const inner = cur.children
        .map((c) => (c.__xmlKind === 'text' ? escapeXmlText(c.text) : ''))
        .join('');
      out.push(`${indent}<${cur.tagName}${attrs}>${inner}</${cur.tagName}>`);
      continue;
    }

    out.push(`${indent}<${cur.tagName}${attrs}>`);
    stack.push({ kind: 'close', tagName: cur.tagName, depth: frame.depth });
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      const c = cur.children[i];
      if (c.__xmlKind === 'element') {
        stack.push({ kind: 'open', el: c, depth: frame.depth + 1 });
      } else {
        stack.push({ kind: 'text', text: c.text, depth: frame.depth + 1 });
      }
    }
  }

  return pretty ? out.join('\n') : out.join('');
}

export function serializeXmlNode(node: XmlNodeData, pretty: boolean): string {
  if (node.__xmlKind === 'document') {
    return serializeXmlElement(node.root, pretty, 0);
  }
  return serializeXmlElement(node, pretty, 0);
}

interface MutableXmlElementData {
  readonly __xmlKind: 'element';
  readonly tagName: string;
  readonly attributes: Array<{ name: string; value: string }>;
  readonly children: Array<XmlElementData | { readonly __xmlKind: 'text'; readonly text: string }>;
  innerText: string;
  readonly rawXml: string;
}

function domElementToData(rootEl: Element): XmlElementData {
  // 显式栈遍历 + 深度上限：仅对无子元素的叶子节点合成 innerText，根除祖先节点重复 el.textContent 的 O(D×N) 内存膨胀
  const makeNode = (el: Element): MutableXmlElementData => ({
    __xmlKind: 'element',
    tagName: el.tagName,
    attributes: Array.from(el.attributes).map((a) => ({
      name: a.name,
      value: a.value,
    })),
    children: [],
    innerText: '',
    rawXml: '',
  });

  const rootData = makeNode(rootEl);
  const stack: Array<{ el: Element; data: MutableXmlElementData; depth: number }> = [
    { el: rootEl, data: rootData, depth: 0 },
  ];

  while (stack.length > 0) {
    const { el, data, depth } = stack.pop()!;
    if (depth >= MAX_XML_DEPTH) continue;
    const childNodes = Array.from(el.childNodes);
    const nextElements: Array<{ el: Element; data: MutableXmlElementData; depth: number }> = [];
    const directTexts: string[] = [];
    for (const child of childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const childEl = child as Element;
        const childData = makeNode(childEl);
        data.children.push(childData);
        nextElements.push({ el: childEl, data: childData, depth: depth + 1 });
      } else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        const text = child.nodeValue ?? '';
        if (text.trim().length > 0) {
          data.children.push({ __xmlKind: 'text', text });
          directTexts.push(text);
        }
      }
    }
    if (nextElements.length === 0 && directTexts.length > 0) {
      data.innerText = directTexts.join('');
    }
    for (let i = nextElements.length - 1; i >= 0; i -= 1) {
      stack.push(nextElements[i]);
    }
  }

  return rootData;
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
