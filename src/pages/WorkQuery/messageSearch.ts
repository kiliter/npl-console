import { escapeHtml } from '../../lib/ipc';
import type { MessageNode } from './messageParser';

export interface FuzzyMatchResult {
  matched: boolean;
  score: number;
  indices: number[];
}

export function fuzzyMatchKey(candidate: string, query: string): FuzzyMatchResult {
  const q = query.trim().toLowerCase().replace(/\s+/g, '');
  if (!q) return { matched: true, score: 0, indices: [] };
  const lower = candidate.toLowerCase();

  // 1) 精确子串优先
  const subIdx = lower.indexOf(q);
  if (subIdx >= 0) {
    const indices: number[] = [];
    for (let i = 0; i < q.length; i += 1) indices.push(subIdx + i);
    return { matched: true, score: 200 - subIdx, indices };
  }

  // 2) 松散字符序模糊匹配（例如 picseq -> picSeq, sgtyp -> signType）
  const indices: number[] = [];
  let qi = 0;
  let score = 0;
  for (let ci = 0; ci < lower.length && qi < q.length; ci += 1) {
    if (lower[ci] === q[qi]) {
      indices.push(ci);
      const isBoundary =
        ci === 0 ||
        candidate[ci - 1] === '_' ||
        candidate[ci - 1] === '.' ||
        candidate[ci - 1] === '-' ||
        (candidate[ci] >= 'A' && candidate[ci] <= 'Z');
      const isContiguous = indices.length >= 2 && indices[indices.length - 2] === ci - 1;
      score += isContiguous ? 8 : isBoundary ? 5 : 2;
      qi += 1;
    }
  }
  if (qi === q.length) {
    return { matched: true, score: Math.max(1, score), indices };
  }
  return { matched: false, score: 0, indices: [] };
}

export function highlightFuzzyKeyHtml(text: string, query: string): string {
  const q = query.trim();
  if (!q) return escapeHtml(text);
  const res = fuzzyMatchKey(text, q);
  if (!res.matched || res.indices.length === 0) {
    return escapeHtml(text);
  }
  const indexSet = new Set(res.indices);
  let out = '';
  let inMark = false;
  for (let i = 0; i < text.length; i += 1) {
    const hit = indexSet.has(i);
    if (hit && !inMark) {
      out += '<mark class="hl">';
      inMark = true;
    } else if (!hit && inMark) {
      out += '</mark>';
      inMark = false;
    }
    out += escapeHtml(text[i]);
  }
  if (inMark) out += '</mark>';
  return out;
}

export interface TreeSearchResult {
  hasQuery: boolean;
  matchedPaths: Set<string>;
  ancestorPaths: Set<string>;
  matchedCount: number;
}

export function searchMessageTree(
  root: MessageNode,
  keyQuery: string,
  valueQuery: string,
): TreeSearchResult {
  const kq = keyQuery.trim();
  const vq = valueQuery.trim().toLowerCase();
  const hasQuery = kq.length > 0 || vq.length > 0;
  const matchedPaths = new Set<string>();
  const ancestorPaths = new Set<string>();

  if (!hasQuery) {
    return { hasQuery: false, matchedPaths, ancestorPaths, matchedCount: 0 };
  }

  const stack: Array<{ node: MessageNode; ancestors: string[] }> = [
    { node: root, ancestors: [] },
  ];

  while (stack.length > 0) {
    const { node, ancestors } = stack.pop()!;
    const children = node.getChildren();

    if (node !== root) {
      const keyHit =
        !kq ||
        fuzzyMatchKey(node.name, kq).matched ||
        (node.displayPath.length > 0 && fuzzyMatchKey(node.displayPath, kq).matched);
      const valText = node.searchableValueText.toLowerCase();
      const valHit = !vq || valText.includes(vq);

      if (keyHit && valHit) {
        matchedPaths.add(node.path);
        for (const anc of ancestors) {
          ancestorPaths.add(anc);
        }
      }
    }

    if (children.length > 0) {
      const nextAncestors = [...ancestors, node.path];
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push({ node: children[i], ancestors: nextAncestors });
      }
    }
  }

  return {
    hasQuery: true,
    matchedPaths,
    ancestorPaths,
    matchedCount: matchedPaths.size,
  };
}
