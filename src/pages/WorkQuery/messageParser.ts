import { isXmlNodeData, parseXmlText, serializeXmlNode } from './messageXml';

export * from './messageXml';
export * from './messageSearch';

export type ParseMode = 'auto' | 'json' | 'xml' | 'text';
export type MessageFormat = 'json' | 'xml' | 'text';

function detectEmbeddedStructuredFormat(text: string): 'json' | 'xml' | null {
  const t = text.trim();
  if (t.length < 2) return null;
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    return 'json';
  }
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 4) {
    try {
      const inner = JSON.parse(t);
      if (typeof inner === 'string') {
        const it = inner.trim();
        if ((it.startsWith('{') && it.endsWith('}')) || (it.startsWith('[') && it.endsWith(']'))) {
          return 'json';
        }
        if (it.startsWith('<') && it.endsWith('>')) return 'xml';
      }
    } catch {
      // ignore
    }
  }
  if (t.startsWith('<') && t.endsWith('>') && /<\/[A-Za-z0-9_:-]+>$|\/>$/.test(t)) {
    return 'xml';
  }
  return null;
}

function escapePointer(seg: string): string {
  return seg.replace(/~/g, '~0').replace(/\//g, '~1');
}

export class MessageNode {
  readonly name: string;
  readonly path: string;
  readonly displayPath: string;
  readonly value: unknown;

  private _childrenCache: MessageNode[] | null = null;
  private _sourceCache: string | null = null;

  constructor(name: string, path: string, value: unknown, displayPath = '') {
    this.name = name;
    this.path = path;
    this.value = value;
    this.displayPath = displayPath;
  }

  get source(): string {
    if (this._sourceCache !== null) return this._sourceCache;
    const data = this.value;
    if (isXmlNodeData(data)) {
      this._sourceCache = serializeXmlNode(data, false);
    } else if (typeof data === 'string') {
      this._sourceCache = data;
    } else {
      try {
        this._sourceCache = JSON.stringify(data, null, 2) ?? 'null';
      } catch {
        this._sourceCache = String(data ?? '');
      }
    }
    return this._sourceCache;
  }

  get isBranch(): boolean {
    const data = this.value;
    if (Array.isArray(data)) return data.length > 0;
    if (isXmlNodeData(data)) {
      if (data.__xmlKind === 'document') return true;
      return data.attributes.length > 0 || data.children.length > 0;
    }
    if (data && typeof data === 'object') {
      return Object.keys(data as Record<string, unknown>).length > 0;
    }
    return false;
  }

  get embeddedFormat(): 'json' | 'xml' | null {
    const fv = this.focusValue;
    if (typeof fv === 'string') {
      return detectEmbeddedStructuredFormat(fv);
    }
    return null;
  }

  get canFocus(): boolean {
    if (this.isBranch) return true;
    if (this.embeddedFormat !== null) return true;
    if (typeof this.value === 'string' && this.value.trim().length > 0) return true;
    return false;
  }

  get focusValue(): unknown {
    const data = this.value;
    if (isXmlNodeData(data) && data.__xmlKind === 'element') {
      const hasChildEl = data.children.some((c) => c.__xmlKind === 'element');
      if (!hasChildEl) return data.innerText;
    }
    return data;
  }

  get valueType(): 'branch' | 'str' | 'num' | 'bool' {
    if (this.isBranch) return 'branch';
    if (typeof this.value === 'number') return 'num';
    if (typeof this.value === 'boolean' || this.value === null || this.value === undefined) {
      return 'bool';
    }
    return 'str';
  }

  get summary(): string {
    const data = this.value;
    if (Array.isArray(data)) return `[ ${data.length} 个元素 ]`;
    if (isXmlNodeData(data)) {
      if (data.__xmlKind === 'document') return `XML 文档 <${data.root.tagName}>`;
      const childCount = data.attributes.length + data.children.length;
      if (!data.children.some((c) => c.__xmlKind === 'element') && data.innerText.trim()) {
        const txt = data.innerText.trim();
        return txt.length > 160 ? `${txt.slice(0, 160)}…` : txt;
      }
      return `<${data.tagName}> · ${childCount} 个节点`;
    }
    if (data && typeof data === 'object') {
      return `{ ${Object.keys(data as Record<string, unknown>).length} 个字段 }`;
    }
    if (data === null) return 'null';
    if (data === undefined) return 'undefined';
    const text = String(data);
    return text.length > 180 ? `${text.slice(0, 180)}…` : text;
  }

  get searchableValueText(): string {
    const data = this.value;
    if (isXmlNodeData(data)) {
      if (data.__xmlKind === 'document') return '';
      if (data.children.some((c) => c.__xmlKind === 'element')) return '';
      return data.innerText;
    }
    if (this.isBranch) return '';
    return data === null || data === undefined ? String(data) : String(data);
  }

  getChildren(): MessageNode[] {
    if (this._childrenCache !== null) return this._childrenCache;
    this._childrenCache = this.buildChildren();
    return this._childrenCache;
  }

  private buildChildren(): MessageNode[] {
    const data = this.value;
    if (Array.isArray(data)) {
      return data.map(
        (item, idx) =>
          new MessageNode(
            `[${idx}]`,
            `${this.path}/${idx}`,
            item,
            this.displayPath ? `${this.displayPath}[${idx}]` : `[${idx}]`,
          ),
      );
    }
    if (isXmlNodeData(data)) {
      if (data.__xmlKind === 'document') {
        const tag = data.root.tagName;
        return [
          new MessageNode(
            tag,
            `${this.path}/${escapePointer(tag)}`,
            data.root,
            this.displayPath ? `${this.displayPath}.${tag}` : tag,
          ),
        ];
      }
      const nodes: MessageNode[] = [];
      for (const attr of data.attributes) {
        const name = `@${attr.name}`;
        nodes.push(
          new MessageNode(
            name,
            `${this.path}/${escapePointer(name)}`,
            attr.value,
            this.displayPath ? `${this.displayPath}.${name}` : name,
          ),
        );
      }
      let idx = 0;
      for (const child of data.children) {
        if (child.__xmlKind === 'element') {
          const seg = `${child.tagName}[${idx++}]`;
          nodes.push(
            new MessageNode(
              child.tagName,
              `${this.path}/${escapePointer(seg)}`,
              child,
              this.displayPath ? `${this.displayPath}.${child.tagName}` : child.tagName,
            ),
          );
        } else if (child.text.trim()) {
          const seg = `#text[${idx++}]`;
          nodes.push(
            new MessageNode(
              '#text',
              `${this.path}/${escapePointer(seg)}`,
              child.text,
              this.displayPath ? `${this.displayPath}.#text` : '#text',
            ),
          );
        }
      }
      return nodes;
    }
    if (data && typeof data === 'object') {
      return Object.entries(data as Record<string, unknown>).map(
        ([k, v]) =>
          new MessageNode(
            k,
            `${this.path}/${escapePointer(k)}`,
            v,
            this.displayPath ? `${this.displayPath}.${k}` : k,
          ),
      );
    }
    return [];
  }
}

export interface MessageDocument {
  format: MessageFormat;
  root: MessageNode;
  source: string;
  structured: boolean;
  error?: string;
}

/* ==================== 畸形内嵌 JSON 容错修复（1:1 移植 message_document.dart） ==================== */

function findJsonBraceEnd(s: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i += 1) {
    const c = s[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        inString = false;
      }
    } else if (c === '"') {
      inString = true;
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? '}' : ']');
    } else if (c === '}' || c === ']') {
      if (stack.length === 0 || stack[stack.length - 1] !== c) return -1;
      stack.pop();
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

export function repairEmbeddedJson(input: string): string {
  let text = input;
  const pattern = /"\s*:\s*"(?=[{[])/g;
  let cursor = 0;
  let repairedCount = 0;

  while (repairedCount < 20 && cursor < text.length) {
    pattern.lastIndex = cursor;
    const match = pattern.exec(text);
    if (!match) break;

    const matchEnd = match.index + match[0].length;
    const quoteIdx = matchEnd - 1;
    const end = findJsonBraceEnd(text, matchEnd);

    // 若前文存在已合法转义的 JSON 字符串，findJsonBraceEnd 返回 -1 或后续非 '"'，此时推进游标跳过而非 break
    if (end < 0 || end + 1 >= text.length || text[end + 1] !== '"') {
      cursor = matchEnd;
      continue;
    }

    const inner = text.slice(matchEnd, end + 1);
    const replacement = JSON.stringify(inner);
    text = `${text.slice(0, quoteIdx)}${replacement}${text.slice(end + 2)}`;
    cursor = quoteIdx + replacement.length;
    repairedCount += 1;
  }
  return text;
}

export function repairAcceptContentJson(input: string): string {
  return input.replace(
    /("acceptContent"\s*:\s*")(<row>[\s\S]*?<\/row>)("(?=\s*[,}\]]))/g,
    (_full, prefix: string, value: string, suffix: string) => {
      let repaired = '';
      for (let i = 0; i < value.length; i += 1) {
        const ch = value[i];
        if (ch === '\\' && i + 1 < value.length) {
          repaired += ch + value[i + 1];
          i += 1;
        } else if (ch === '"') {
          repaired += '\\"';
        } else if (ch.charCodeAt(0) < 0x20) {
          const escaped = JSON.stringify(ch);
          repaired += escaped.slice(1, -1);
        } else {
          repaired += ch;
        }
      }
      return `${prefix}${repaired}${suffix}`;
    },
  );
}

/* ==================== 统一报文解析入口 ==================== */

export function parseMessage(input: unknown, mode: ParseMode = 'auto'): MessageDocument {
  if (isXmlNodeData(input) && mode !== 'json' && mode !== 'text') {
    const root = new MessageNode('根节点', '', input, '');
    return { format: 'xml', root, source: root.source, structured: true };
  }
  if (input && typeof input === 'object' && !isXmlNodeData(input) && mode !== 'xml' && mode !== 'text') {
    const root = new MessageNode('根节点', '', input, '');
    return { format: 'json', root, source: root.source, structured: true };
  }

  const raw = typeof input === 'string' ? input : new MessageNode('根节点', '', input).source;
  if (mode === 'text') {
    const root = new MessageNode('文本', '', raw, '');
    return { format: 'text', root, source: raw, structured: false };
  }

  let autoError: string | undefined;

  if (mode !== 'xml') {
    try {
      let data: unknown = JSON.parse(raw);
      for (let i = 0; i < 3 && typeof data === 'string'; i += 1) {
        const trimmed = data.trim();
        if (mode === 'auto' && trimmed.startsWith('<')) {
          const xmlDoc = parseXmlText(trimmed);
          return {
            format: 'xml',
            root: new MessageNode('根节点', '', xmlDoc, ''),
            source: raw,
            structured: true,
          };
        }
        if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) break;
        data = JSON.parse(trimmed);
      }
      const structured = Boolean(data && typeof data === 'object');
      return {
        format: structured ? 'json' : 'text',
        root: new MessageNode(structured ? '根节点' : '文本', '', data, ''),
        source: raw,
        structured,
      };
    } catch (err) {
      if (mode === 'auto') {
        const repaired = repairAcceptContentJson(repairEmbeddedJson(raw));
        if (repaired !== raw) {
          try {
            const parsed = JSON.parse(repaired);
            return {
              format: 'json',
              root: new MessageNode('根节点', '', parsed, ''),
              source: raw,
              structured: true,
            };
          } catch {
            // fallback
          }
        }
        const trimmed = raw.trimStart();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          autoError = 'JSON 自动解析未成功，当前显示原始文本；可切至 JSON 模式查看具体错误。';
        }
      } else if (mode === 'json') {
        return {
          format: 'text',
          root: new MessageNode('文本', '', raw, ''),
          source: raw,
          structured: false,
          error: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }

  try {
    const xmlDoc = parseXmlText(raw);
    return {
      format: 'xml',
      root: new MessageNode('根节点', '', xmlDoc, ''),
      source: raw,
      structured: true,
    };
  } catch (err) {
    if (mode === 'xml') {
      return {
        format: 'text',
        root: new MessageNode('文本', '', raw, ''),
        source: raw,
        structured: false,
        error: `XML 解析失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return {
    format: 'text',
    root: new MessageNode('文本', '', raw, ''),
    source: raw,
    structured: false,
    error: autoError,
  };
}

export function formatDocumentText(doc: MessageDocument): string {
  if (doc.format === 'json') {
    try {
      return JSON.stringify(doc.root.value, null, 2) ?? doc.source;
    } catch {
      return doc.source;
    }
  }
  if (doc.format === 'xml' && isXmlNodeData(doc.root.value)) {
    return serializeXmlNode(doc.root.value, true);
  }
  return doc.source;
}
