import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Spin } from 'antd';
import { Copy, Download, Eye, RefreshCw } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useAppStore } from '../../store/appStore';
import {
  base64ToUtf8String,
  downloadFullBiz,
  downloadObsFile,
  extractErrorMessage,
  formatJsonHtml,
  highlightTextHtml,
  queryWorkLinked,
  resolveWorkObsBucket,
  saveBytesWithDialog,
  stringToBase64Utf8,
} from '../../lib/ipc';
import { copyTextToClipboard, modShortcut, sanitizeFileName } from '../../lib/platform';
import type { JsonRecord } from '../../types/ipc';
import {
  formatDocumentText,
  MessageNode,
  parseMessage,
  searchMessageTree,
  type ParseMode,
} from './messageParser';
import { MessageListSidebar, type MessageDescriptor } from './MessageListSidebar';
import { MessageTreeRow } from './MessageTreeRow';
import { MessageToolbar, type FocusFrame, type MessageViewMode } from './MessageToolbar';

const AUTO_COLLAPSE_THRESHOLD = 300;
const MAX_TREE_DEPTH = 64;

function exceedsNodeThreshold(root: MessageNode, limit: number): boolean {
  let count = 0;
  const stack: Array<{ node: MessageNode; depth: number }> = [{ node: root, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (depth >= MAX_TREE_DEPTH) continue;
    const children = node.getChildren();
    count += children.length;
    if (count > limit) return true;
    for (let i = children.length - 1; i >= 0; i -= 1) {
      if (children[i].isBranch) {
        stack.push({ node: children[i], depth: depth + 1 });
      }
    }
  }
  return false;
}

interface FlatTreeRow {
  node: MessageNode;
  depth: number;
  expanded: boolean;
  isMatched: boolean;
}

export const WorkMessagePanel: React.FC<{ work: JsonRecord }> = ({ work }) => {
  const { settings, refreshLogs, showToast } = useAppStore();
  const { showContextMenu } = useContextMenu();

  const caseNo = String(work.caseNo ?? '').trim();
  const opMonth = String(work.opMonth ?? '').trim();
  const ext8 = String(work.ext8 ?? '0').trim() || '0';

  const [bizRecords, setBizRecords] = useState<JsonRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [activeId, setActiveId] = useState<string>('full');
  const [contentMap, setContentMap] = useState<Record<string, string>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);

  const [focusStack, setFocusStack] = useState<FocusFrame[]>([]);
  const [parseMode, setParseMode] = useState<ParseMode>('auto');
  const [viewMode, setViewMode] = useState<MessageViewMode>('tree');

  const [collapseAll, setCollapseAll] = useState(false);
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() => new Set());
  const [openedPaths, setOpenedPaths] = useState<Set<string>>(() => new Set());

  const [keySearch, setKeySearch] = useState('');
  const [valueSearch, setValueSearch] = useState('');
  const [debouncedKeySearch, setDebouncedKeySearch] = useState('');
  const [debouncedValueSearch, setDebouncedValueSearch] = useState('');
  const [onlyMatchedPaths, setOnlyMatchedPaths] = useState(true);

  const contentMapRef = useRef<Record<string, string>>(contentMap);
  contentMapRef.current = contentMap;
  const listSeqRef = useRef(0);
  const contentSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listSeqRef.current += 1;
      contentSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeySearch(keySearch);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [keySearch]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedValueSearch(valueSearch);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [valueSearch]);

  const items = useMemo<MessageDescriptor[]>(() => {
    const list: MessageDescriptor[] = [];
    bizRecords.forEach((rec, idx) => {
      const recCase = String(rec.caseNo ?? caseNo).trim();
      const cmdCode = String(rec.cmdCode ?? '').trim();
      if (!recCase || !cmdCode) return;
      const prefix = `${recCase}_${cmdCode}`;
      list.push(
        { id: `orig-${idx}-${prefix}`, name: `${cmdCode} · 原始报文`, fileName: `${prefix}.txt`, tag: '原始', kind: 'obs' },
        { id: `opr-${idx}-${prefix}`, name: `${cmdCode} · 受理内容`, fileName: `${prefix}_oprInfo.txt`, tag: '受理', kind: 'obs' },
        { id: `h5-${idx}-${prefix}`, name: `${cmdCode} · H5 报文`, fileName: `${prefix}_h5.txt`, tag: 'H5', kind: 'obs' },
      );
    });
    list.push({ id: 'full', name: '全量报文', fileName: `${caseNo}_全量报文.json`, tag: 'downloadBiz', kind: 'full' });
    return list;
  }, [bizRecords, caseNo]);

  const loadBizList = useCallback(async () => {
    if (!caseNo) return;
    const seq = ++listSeqRef.current;
    contentSeqRef.current += 1;
    setLoadingList(true);
    setListError(null);
    setContentMap({});
    contentMapRef.current = {};
    try {
      const rows = await queryWorkLinked('message', caseNo, opMonth || undefined);
      if (!mountedRef.current || seq !== listSeqRef.current) return;
      void refreshLogs();
      setBizRecords(rows);
      if (rows.length > 0 && rows[0].cmdCode) {
        const recCase = String(rows[0].caseNo ?? caseNo).trim();
        const cmdCode = String(rows[0].cmdCode).trim();
        setActiveId(`orig-0-${recCase}_${cmdCode}`);
      } else {
        setActiveId('full');
      }
    } catch (err) {
      if (!mountedRef.current || seq !== listSeqRef.current) return;
      setListError(extractErrorMessage(err));
      setBizRecords([]);
      setActiveId('full');
    } finally {
      if (mountedRef.current && seq === listSeqRef.current) {
        setLoadingList(false);
      }
    }
  }, [caseNo, opMonth, refreshLogs]);

  useEffect(() => {
    void loadBizList();
  }, [loadBizList]);

  const handleRefreshList = useCallback(() => void loadBizList(), [loadBizList]);

  const activeItem = useMemo(
    () => items.find((item) => item.id === activeId) ?? items[0],
    [activeId, items],
  );

  const loadMessageContent = useCallback(
    async (item: MessageDescriptor, force = false) => {
      if (!force && contentMapRef.current[item.id] !== undefined) {
        contentSeqRef.current += 1;
        setLoadingId(null);
        setContentError(null);
        return;
      }
      const seq = ++contentSeqRef.current;
      setLoadingId(item.id);
      setContentError(null);
      try {
        let rawText = '';
        if (item.kind === 'full') {
          rawText = await downloadFullBiz(caseNo);
        } else {
          const bucketName = resolveWorkObsBucket(work, settings);
          const res = await downloadObsFile({
            bucketName,
            objectName: item.fileName,
            ext8,
            expectedKind: 'text',
          });
          rawText = base64ToUtf8String(res.bytesBase64);
        }
        if (!mountedRef.current) return;
        void refreshLogs();
        setContentMap((prev) => ({ ...prev, [item.id]: rawText }));
      } catch (err) {
        if (!mountedRef.current || seq !== contentSeqRef.current) return;
        setContentError(extractErrorMessage(err));
      } finally {
        if (mountedRef.current && seq === contentSeqRef.current) {
          setLoadingId(null);
        }
      }
    },
    [caseNo, ext8, refreshLogs, settings, work],
  );

  useEffect(() => {
    if (activeItem) void loadMessageContent(activeItem, false);
  }, [activeItem, loadMessageContent]);

  const currentRaw = activeItem ? (contentMap[activeItem.id] ?? '') : '';

  useEffect(() => {
    setFocusStack([{ name: '根报文', path: '', value: currentRaw }]);
    setParseMode('auto');
    setViewMode('tree');
    setCollapseAll(false);
    setCollapsedPaths(new Set());
    setOpenedPaths(new Set());
    setKeySearch('');
    setValueSearch('');
  }, [activeItem?.id, currentRaw]);

  const currentFrame = focusStack[focusStack.length - 1] ?? {
    name: '根报文',
    path: '',
    value: currentRaw,
  };

  const doc = useMemo(
    () => parseMessage(currentFrame.value, parseMode),
    [currentFrame.value, parseMode],
  );
  const formattedText = useMemo(() => formatDocumentText(doc), [doc]);
  const searchResult = useMemo(
    () => searchMessageTree(doc.root, debouncedKeySearch, debouncedValueSearch),
    [doc.root, debouncedKeySearch, debouncedValueSearch],
  );

  // 超大结构化报文默认自动折叠首层以下分支，避免瞬间挂载数千个树节点卡顿主线程
  useEffect(() => {
    if (!doc.structured) return;
    if (exceedsNodeThreshold(doc.root, AUTO_COLLAPSE_THRESHOLD)) {
      setCollapseAll(true);
      setCollapsedPaths(new Set());
      setOpenedPaths(new Set());
    }
  }, [doc]);

  const handleFocusNode = useCallback((node: MessageNode) => {
    setFocusStack((prev) => [...prev, { name: node.name, path: node.path, value: node.focusValue }]);
    setParseMode('auto');
    setViewMode('tree');
    setCollapseAll(false);
    setCollapsedPaths(new Set());
    setOpenedPaths(new Set());
    setKeySearch('');
    setValueSearch('');
  }, []);

  const handleJumpToFrame = useCallback((index: number) => {
    setFocusStack((prev) => prev.slice(0, index + 1));
    setParseMode('auto');
    setCollapseAll(false);
    setCollapsedPaths(new Set());
    setOpenedPaths(new Set());
    setKeySearch('');
    setValueSearch('');
  }, []);

  const handleToggleBranch = useCallback(
    (path: string, currentlyExpanded: boolean) => {
      if (collapseAll) {
        setOpenedPaths((prev) => {
          const next = new Set(prev);
          if (currentlyExpanded) next.delete(path);
          else next.add(path);
          return next;
        });
      } else {
        setCollapsedPaths((prev) => {
          const next = new Set(prev);
          if (currentlyExpanded) next.add(path);
          else next.delete(path);
          return next;
        });
      }
    },
    [collapseAll],
  );

  const handleToggleAllCollapse = useCallback(() => {
    setCollapseAll((v) => !v);
    setCollapsedPaths(new Set());
    setOpenedPaths(new Set());
  }, []);

  const flatRows = useMemo<FlatTreeRow[]>(() => {
    if (!doc.structured) return [];
    const rows: FlatTreeRow[] = [];
    const { hasQuery, matchedPaths, ancestorPaths } = searchResult;
    // 改用显式迭代栈 + 深度上限，避免深层报文递归栈溢出
    const stack: Array<{ node: MessageNode; depth: number }> = [];
    const rootChildren = doc.root.getChildren();
    for (let i = rootChildren.length - 1; i >= 0; i -= 1) {
      stack.push({ node: rootChildren[i], depth: 0 });
    }
    while (stack.length > 0) {
      const { node: child, depth } = stack.pop()!;
      const isMatched = hasQuery && matchedPaths.has(child.path);
      const isAncestor = hasQuery && ancestorPaths.has(child.path);
      if (hasQuery && onlyMatchedPaths && !isMatched && !isAncestor) continue;
      const userExpanded = collapseAll
        ? openedPaths.has(child.path)
        : !collapsedPaths.has(child.path);
      const expanded = hasQuery && isAncestor ? true : userExpanded;
      rows.push({ node: child, depth, expanded, isMatched });
      if (child.isBranch && expanded && depth + 1 < MAX_TREE_DEPTH) {
        const subChildren = child.getChildren();
        for (let i = subChildren.length - 1; i >= 0; i -= 1) {
          stack.push({ node: subChildren[i], depth: depth + 1 });
        }
      }
    }
    return rows;
  }, [doc, searchResult, onlyMatchedPaths, collapseAll, collapsedPaths, openedPaths]);

  const effectiveViewMode: MessageViewMode = doc.structured
    ? viewMode
    : viewMode === 'tree'
      ? 'raw'
      : viewMode;

  const textViewContent = useMemo(() => {
    const rawText = effectiveViewMode === 'formatted' ? formattedText : doc.source;
    if (!rawText) return { html: '', matchCount: 0 };
    const q = debouncedValueSearch.trim();
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      const matches = rawText.match(re);
      return { html: highlightTextHtml(rawText, q), matchCount: matches ? matches.length : 0 };
    }
    if (effectiveViewMode === 'formatted' && doc.format === 'json') {
      return { html: formatJsonHtml(rawText), matchCount: 0 };
    }
    return { html: highlightTextHtml(rawText, ''), matchCount: 0 };
  }, [effectiveViewMode, formattedText, doc.source, doc.format, debouncedValueSearch]);

  const copyText = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast('复制失败', true));
    },
    [showToast],
  );

  const handleCopyCurrent = useCallback(() => {
    copyText(
      effectiveViewMode === 'raw' ? doc.source : formattedText,
      `当前层「${currentFrame.name}」`,
    );
  }, [copyText, currentFrame.name, doc.source, effectiveViewMode, formattedText]);

  const handleSaveCurrent = useCallback(() => {
    const out = effectiveViewMode === 'raw' ? doc.source : formattedText;
    if (!out || !activeItem) return;
    const suffix = focusStack.length > 1 ? `_${currentFrame.name}` : '';
    const safeName = sanitizeFileName(
      `${activeItem.fileName.replace(/\.[^.]+$/, '')}${suffix}.txt`,
      'message.txt',
    );
    void saveBytesWithDialog(
      safeName,
      stringToBase64Utf8(out),
      'text/plain;charset=utf-8',
    )
      .then((saved) => { if (saved) showToast(`已保存报文：${saved}`); })
      .catch((err) => showToast(`保存报文失败：${extractErrorMessage(err)}`, true));
  }, [activeItem, currentFrame.name, doc.source, effectiveViewMode, focusStack.length, formattedText, showToast]);

  const handleReloadCurrent = useCallback(() => {
    if (activeItem) void loadMessageContent(activeItem, true);
  }, [activeItem, loadMessageContent]);

  const handleReloadItem = useCallback(
    (item: MessageDescriptor) => {
      setActiveId(item.id);
      void loadMessageContent(item, true);
    },
    [loadMessageContent],
  );

  const handleSaveItem = useCallback(
    (item: MessageDescriptor) => {
      const cached = contentMapRef.current[item.id];
      if (!cached) {
        setActiveId(item.id);
        showToast('正在加载该报文，加载完成后即可保存');
        return;
      }
      const safeName = sanitizeFileName(item.fileName, 'message.txt');
      void saveBytesWithDialog(
        safeName,
        stringToBase64Utf8(cached),
        'text/plain;charset=utf-8',
      )
        .then((saved) => { if (saved) showToast(`已保存报文：${saved}`); })
        .catch((err) => showToast(`保存报文失败：${extractErrorMessage(err)}`, true));
    },
    [showToast],
  );

  return (
    <div className="msg-split">
      <MessageListSidebar
        items={items}
        activeId={activeItem?.id}
        loadingList={loadingList}
        listError={listError}
        onSelect={setActiveId}
        onRefresh={handleRefreshList}
        onReloadItem={handleReloadItem}
        onSaveItem={handleSaveItem}
        onCopyText={copyText}
      />

      <div className="msg-viewer">
        <MessageToolbar
          focusStack={focusStack}
          docFormat={doc.format}
          docStructured={doc.structured}
          docSource={doc.source}
          docError={doc.error}
          parseMode={parseMode}
          effectiveViewMode={effectiveViewMode}
          keySearch={keySearch}
          valueSearch={valueSearch}
          onlyMatchedPaths={onlyMatchedPaths}
          collapseAll={collapseAll}
          hasTreeQuery={searchResult.hasQuery}
          treeMatchedCount={searchResult.matchedCount}
          textMatchCount={textViewContent.matchCount}
          canReload={Boolean(activeItem)}
          reloading={Boolean(activeItem && loadingId === activeItem.id)}
          onJumpToFrame={handleJumpToFrame}
          onParseModeChange={setParseMode}
          onViewModeChange={setViewMode}
          onKeySearchChange={setKeySearch}
          onValueSearchChange={setValueSearch}
          onOnlyMatchedChange={setOnlyMatchedPaths}
          onToggleAllCollapse={handleToggleAllCollapse}
          onCopyCurrent={handleCopyCurrent}
          onSaveCurrent={handleSaveCurrent}
          onReloadCurrent={handleReloadCurrent}
        />

        {loadingId === activeItem?.id ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--muted)' }}>
            <Spin size="small" />
            <span>正在加载并递归解析报文…</span>
          </div>
        ) : contentError ? (
          <div style={{ padding: 14 }}>
            <div className="err-panel">
              <div style={{ fontWeight: 700, fontSize: 12.5 }}>加载报文失败</div>
              <pre className="err-pre">{contentError}</pre>
            </div>
          </div>
        ) : !currentRaw ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前报文内容为空" />
          </div>
        ) : effectiveViewMode === 'tree' && doc.structured ? (
          <div className="msg-tree">
            {flatRows.length === 0 ? (
              <div style={{ padding: 36, textAlign: 'center' }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    searchResult.hasQuery
                      ? '当前专注层中未找到匹配的 Key 或字段值'
                      : '当前节点无子字段'
                  }
                />
              </div>
            ) : (
              flatRows.map(({ node, depth, expanded, isMatched }) => (
                <MessageTreeRow
                  key={node.path || node.name}
                  node={node}
                  depth={depth}
                  expanded={expanded}
                  isMatched={isMatched}
                  hasQuery={searchResult.hasQuery}
                  keySearch={debouncedKeySearch}
                  valueSearch={debouncedValueSearch}
                  onToggleBranch={handleToggleBranch}
                  onCopy={copyText}
                  onFocus={handleFocusNode}
                  onFilterByKey={setKeySearch}
                  onFilterByValue={setValueSearch}
                />
              ))
            )}
          </div>
        ) : (
          <pre
            className="msg-code"
            onContextMenu={(e) => {
              const sel = window.getSelection()?.toString().trim() ?? '';
              showContextMenu(e, [
                { type: 'header', label: `当前层：${currentFrame.name}` },
                sel
                  ? {
                      key: 'copy-sel',
                      label: '复制选中文本',
                      icon: <Copy size={13} />,
                      shortcut: modShortcut('C'),
                      onClick: () => copyText(sel, '选中文本'),
                    }
                  : null,
                {
                  key: 'copy-cur',
                  label: '复制当前层完整报文',
                  icon: <Copy size={13} />,
                  onClick: handleCopyCurrent,
                },
                {
                  key: 'save-cur',
                  label: '保存当前层报文到本地…',
                  icon: <Download size={13} />,
                  onClick: handleSaveCurrent,
                },
                { type: 'divider' },
                {
                  key: 'switch-view',
                  label: '切换视图模式',
                  icon: <Eye size={13} />,
                  children: [
                    {
                      key: 'v-tree',
                      label: '结构树视图',
                      checked: effectiveViewMode === 'tree',
                      disabled: !doc.structured,
                      onClick: () => setViewMode('tree'),
                    },
                    {
                      key: 'v-fmt',
                      label: '格式化文本',
                      checked: effectiveViewMode === 'formatted',
                      onClick: () => setViewMode('formatted'),
                    },
                    {
                      key: 'v-raw',
                      label: '原始报文',
                      checked: effectiveViewMode === 'raw',
                      onClick: () => setViewMode('raw'),
                    },
                  ],
                },
                {
                  key: 'reload',
                  label: '重新从远端加载报文',
                  icon: <RefreshCw size={13} />,
                  disabled: !activeItem,
                  onClick: handleReloadCurrent,
                },
              ]);
            }}
            dangerouslySetInnerHTML={{ __html: textViewContent.html }}
          />
        )}
      </div>
    </div>
  );
};
