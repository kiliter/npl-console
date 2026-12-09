import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clampBatchConcurrency,
  loadSavedBatchConcurrency,
  saveBatchConcurrency,
} from '../../components/Batch/BatchConcurrencyControl';
import type { BatchRunSummary } from '../../types/ipc';
import {
  extractErrorMessage,
  formatPdfOptimizeBrief,
  saveBytesWithDialog,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import { bytesToBase64 } from '../../lib/pdfEngine';
import { useAppStore } from '../../store/appStore';
import {
  analyzeSingleOrder,
  extractOrderNumbers,
  synthesizeOrderPdf,
  yieldToMain,
  type BatchOrderItem,
  type OrderStatus,
} from './batchHelpers';
import { BatchOrderList } from './BatchOrderList';
import { BatchDetailPanel } from './BatchDetailPanel';
import { BatchUploadModal } from './BatchUploadModal';

export const BatchRepairPage: React.FC = () => {
  const {
    settings,
    currentEnv,
    envLevel,
    batchRuns,
    refreshBatchRuns,
    refreshLogs,
    sendToEditor,
    sendToWorkQuery,
    sendToTableQuery,
    showToast,
  } = useAppStore();

  const [rawInput, setRawInput] = useState('');
  const [concurrency, setConcurrency] = useState<number>(() =>
    loadSavedBatchConcurrency('npl.batchRepair.concurrency', 2),
  );
  const [sideTab, setSideTab] = useState<'queue' | 'history'>('queue');
  const [orders, setOrders] = useState<BatchOrderItem[]>([]);
  const [selectedOrderNo, setSelectedOrderNo] = useState<string | null>(null);
  const [selectedHistoryRun, setSelectedHistoryRun] = useState<BatchRunSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | OrderStatus>('all');
  const [running, setRunning] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const stopAnalyzeRef = useRef(false);
  const analyzeSeqRef = useRef(0);
  const rebuildSeqMapRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAnalyzeRef.current = true;
      analyzeSeqRef.current += 1;
      rebuildSeqMapRef.current.clear();
    };
  }, []);

  const parsedNumbers = useMemo(() => extractOrderNumbers(rawInput), [rawInput]);

  const counts = useMemo(() => {
    const map: Record<OrderStatus, number> = {
      pending: 0,
      running: 0,
      repaired: 0,
      ok: 0,
      unresolved: 0,
      notFound: 0,
      failed: 0,
      uploaded: 0,
    };
    orders.forEach((o) => {
      map[o.status] += 1;
    });
    return map;
  }, [orders]);

  const filteredOrders = useMemo(() => {
    if (statusFilter === 'all') return orders;
    return orders.filter((o) => o.status === statusFilter);
  }, [orders, statusFilter]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.orderNo === selectedOrderNo) ?? filteredOrders[0] ?? null,
    [orders, selectedOrderNo, filteredOrders],
  );

  const uploadableOrders = useMemo(
    () => orders.filter((o) => o.status === 'repaired' && o.target && o.repairedBytes),
    [orders],
  );

  const handlePasteOrders = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const pasted = e.clipboardData.getData('text');
      if (!pasted) return;
      const extracted = extractOrderNumbers(pasted);
      if (extracted.length > 0) {
        e.preventDefault();
        setRawInput((prev) => {
          const merged = Array.from(new Set([...extractOrderNumbers(prev), ...extracted]));
          showToast(`粘贴已自动识别并去重拆行：共 ${merged.length} 笔订单`);
          return merged.join('\n');
        });
      }
    },
    [showToast],
  );

  const handleConcurrencyChange = useCallback((next: number) => {
    setConcurrency(saveBatchConcurrency(next, 'npl.batchRepair.concurrency'));
  }, []);

  const handleNormalizeOrders = useCallback(() => {
    setRawInput(parsedNumbers.join('\n'));
    showToast(`已规范化提取 ${parsedNumbers.length} 个去重订单号`);
  }, [parsedNumbers, showToast]);

  const handleStartBatchAnalyze = useCallback(async () => {
    if (running) return;
    const nums = extractOrderNumbers(rawInput);
    if (nums.length === 0) {
      showToast('请输入或粘贴至少一个有效订单号 / 受理流水', true);
      return;
    }

    const batchSeq = ++analyzeSeqRef.current;
    setSideTab('queue');
    setSelectedHistoryRun(null);
    setStatusFilter('all');
    stopAnalyzeRef.current = false;
    setRunning(true);

    const safeConcurrency = clampBatchConcurrency(concurrency, 2);
    const workerCount = Math.min(safeConcurrency, nums.length);

    setOrders(
      nums.map((orderNo, idx) => ({
        orderNo,
        status: idx < workerCount ? 'running' : 'pending',
        stageText: idx < workerCount ? '查询中…' : '队列中',
        summary:
          idx < workerCount
            ? '正在只读查询近六月工单与 OBS PDF…'
            : '等待只读查询近六月工单…',
        history: [],
        items: [],
      })),
    );
    setSelectedOrderNo(nums[0]);

    let repaired = 0;
    let cursor = 0;

    const runWorker = async () => {
      while (cursor < nums.length) {
        if (stopAnalyzeRef.current || !mountedRef.current || batchSeq !== analyzeSeqRef.current) {
          return;
        }
        const idx = cursor++;
        const orderNo = nums[idx];

        setOrders((prev) =>
          prev.map((o) =>
            o.orderNo === orderNo && o.status !== 'running'
              ? {
                  ...o,
                  status: 'running',
                  stageText: '查询中…',
                  summary: '正在只读查询近六月工单与 OBS PDF…',
                }
              : o,
          ),
        );

        await yieldToMain();
        if (stopAnalyzeRef.current || !mountedRef.current || batchSeq !== analyzeSeqRef.current) {
          return;
        }

        let nextOrderState: BatchOrderItem | null = null;
        let failedMsg: string | null = null;
        try {
          const result = await analyzeSingleOrder(orderNo, settings);
          if (!mountedRef.current || batchSeq !== analyzeSeqRef.current) return;
          if (result.status === 'repaired') repaired += 1;
          nextOrderState = result;
        } catch (err) {
          if (!mountedRef.current || batchSeq !== analyzeSeqRef.current) return;
          failedMsg = extractErrorMessage(err);
        }

        setOrders((prev) =>
          prev.map((o) => {
            if (o.orderNo !== orderNo) return o;
            if (nextOrderState) return nextOrderState;
            return {
              ...o,
              status: 'failed',
              stageText: '异常',
              summary: `分析失败：${failedMsg ?? '未知错误'}`,
              error: failedMsg ?? '未知错误',
            };
          }),
        );

        await yieldToMain();
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    if (!mountedRef.current || batchSeq !== analyzeSeqRef.current) return;
    if (stopAnalyzeRef.current) {
      setOrders((prev) =>
        prev.map((o) =>
          o.status === 'pending' || o.status === 'running'
            ? {
                ...o,
                status: 'pending',
                stageText: '已停止',
                summary: '批量诊断已手动停止，可重新点击「近六月只读分析」继续',
              }
            : o,
        ),
      );
    }
    setRunning(false);
    void refreshLogs();
    showToast(
      stopAnalyzeRef.current
        ? '已停止批量诊断队列'
        : `批量诊断完成：共 ${nums.length} 笔订单，可修补上传 ${repaired} 笔`,
    );
  }, [running, rawInput, concurrency, settings, refreshLogs, showToast]);

  const handleStopAnalyze = useCallback(() => {
    stopAnalyzeRef.current = true;
  }, []);

  const handleToggleRepairItem = useCallback(
    async (order: BatchOrderItem, itemId: string) => {
      if (rebuilding || order.status === 'uploaded' || !order.target?.bytes) return;
      const nextItems = order.items.map((it) =>
        it.id === itemId ? { ...it, checked: !it.checked } : it,
      );
      const nextSeq = (rebuildSeqMapRef.current.get(order.orderNo) ?? 0) + 1;
      rebuildSeqMapRef.current.set(order.orderNo, nextSeq);
      setRebuilding(true);
      try {
        const checkedCount = nextItems.filter((it) => it.fixable && it.checked).length;
        const synthesized = await synthesizeOrderPdf(order.target, nextItems);
        if (!mountedRef.current || rebuildSeqMapRef.current.get(order.orderNo) !== nextSeq) return;
        const expandedCount = synthesized.expandedPageIndices.length;
        setOrders((prev) =>
          prev.map((o) =>
            o.orderNo === order.orderNo && o.status !== 'uploaded'
              ? {
                  ...o,
                  items: synthesized.items,
                  repairedBytes: checkedCount > 0 ? synthesized.bytes : undefined,
                  repairedPages: checkedCount > 0 ? synthesized.pages : undefined,
                  expandedPageIndices:
                    checkedCount > 0 && expandedCount > 0
                      ? synthesized.expandedPageIndices
                      : undefined,
                  optimizeInfo: checkedCount > 0 ? synthesized.optimizeInfo : undefined,
                  status: checkedCount > 0 ? 'repaired' : 'ok',
                  stageText:
                    checkedCount > 0
                      ? expandedCount > 0
                        ? `已合成(+${expandedCount}页)`
                        : '已合成修复件'
                      : '完整',
                  summary:
                    checkedCount > 0
                      ? `已勾选 ${checkedCount} 项补齐${expandedCount > 0 ? `（自动扩充 ${expandedCount} 页签字页）` : ''}，修复 PDF 已重新合成`
                      : '已取消全部补齐项，当前标记为无需上传',
                }
              : o,
          ),
        );
        showToast(
          checkedCount > 0 && synthesized.optimizeInfo
            ? `已重新合成修复 PDF（${formatPdfOptimizeBrief(synthesized.optimizeInfo)}）`
            : '已更新补齐勾选并实时重新合成修复 PDF',
        );
      } catch (err) {
        if (!mountedRef.current || rebuildSeqMapRef.current.get(order.orderNo) !== nextSeq) return;
        showToast(`重新合成失败：${extractErrorMessage(err)}`, true);
      } finally {
        if (mountedRef.current && rebuildSeqMapRef.current.get(order.orderNo) === nextSeq) {
          setRebuilding(false);
        }
      }
    },
    [rebuilding, showToast],
  );

  const handleExportSingleRepaired = useCallback(
    async (order: BatchOrderItem) => {
      if (!order.repairedBytes || !order.target) return;
      try {
        const safeName = sanitizeFileName(
          `${order.target.caseNo}-${order.orderNo}.pdf`,
          `${order.orderNo}.pdf`,
        );
        const saved = await saveBytesWithDialog(
          safeName,
          bytesToBase64(order.repairedBytes),
          'application/pdf',
          [{ name: 'PDF 文档', extensions: ['pdf'] }],
        );
        if (saved) {
          showToast(
            order.optimizeInfo
              ? `已导出修复件（${formatPdfOptimizeBrief(order.optimizeInfo)}）：${saved}`
              : `已导出修复件：${saved}`,
          );
        }
      } catch (err) {
        showToast(`导出失败：${extractErrorMessage(err)}`, true);
      }
    },
    [showToast],
  );

  const handleChangeSideTab = useCallback(
    (tab: 'queue' | 'history') => {
      setSideTab(tab);
      if (tab === 'history') {
        void refreshBatchRuns();
      }
    },
    [refreshBatchRuns],
  );

  const handleSelectOrder = useCallback((orderNo: string) => {
    setSelectedHistoryRun(null);
    setSelectedOrderNo(orderNo);
  }, []);

  const handleOpenUploadModal = useCallback(() => {
    if (uploadableOrders.length === 0) {
      showToast('当前没有可上传的修复件', true);
      return;
    }
    setUploadOpen(true);
  }, [uploadableOrders.length, showToast]);

  const handleMarkOrderUploaded = useCallback((orderNo: string, uploadedAt: string) => {
    setOrders((prev) =>
      prev.map((o) =>
        o.orderNo === orderNo
          ? {
              ...o,
              status: 'uploaded',
              stageText: '已上传',
              uploadedAt,
              // 已完成上传的订单完整释放修复件、目标单、历史单与补图切片字节/DataURL（保留元数据），根治长队列内存滞留
              repairedBytes: undefined,
              repairedPages: undefined,
              target: o.target ? { ...o.target, bytes: undefined } : undefined,
              history: o.history.map((h) => ({ ...h, bytes: undefined })),
              items: o.items.map((it) => ({
                ...it,
                pngBytes: new Uint8Array(0),
                dataUrl: '',
              })),
            }
          : o,
      ),
    );
  }, []);

  const handleAfterUpload = useCallback(async () => {
    await refreshBatchRuns();
    void refreshLogs();
  }, [refreshBatchRuns, refreshLogs]);

  // 稳定回调引用，避免批量队列刷新时打破 BatchOrderList / BatchDetailPanel 的 React.memo
  const handleStartAnalyzeClick = useCallback(() => {
    void handleStartBatchAnalyze();
  }, [handleStartBatchAnalyze]);

  const handleToggleRepairItemClick = useCallback(
    (order: BatchOrderItem, itemId: string) => {
      void handleToggleRepairItem(order, itemId);
    },
    [handleToggleRepairItem],
  );

  const handleExportSingleRepairedClick = useCallback(
    (order: BatchOrderItem) => {
      void handleExportSingleRepaired(order);
    },
    [handleExportSingleRepaired],
  );

  const handleSwitchToHistory = useCallback(() => {
    handleChangeSideTab('history');
  }, [handleChangeSideTab]);

  const handleCloseUploadModal = useCallback(() => {
    setUploadOpen(false);
  }, []);

  return (
    <div className="batch-split">
      <BatchOrderList
        rawInput={rawInput}
        parsedCount={parsedNumbers.length}
        concurrency={concurrency}
        running={running}
        sideTab={sideTab}
        orders={orders}
        filteredOrders={filteredOrders}
        counts={counts}
        statusFilter={statusFilter}
        selectedOrderNo={selectedOrder?.orderNo ?? null}
        uploadableCount={uploadableOrders.length}
        batchRuns={batchRuns}
        selectedHistoryRunId={selectedHistoryRun?.id ?? null}
        onChangeRawInput={setRawInput}
        onPasteOrders={handlePasteOrders}
        onNormalizeOrders={handleNormalizeOrders}
        onConcurrencyChange={handleConcurrencyChange}
        onStartAnalyze={handleStartAnalyzeClick}
        onStopAnalyze={handleStopAnalyze}
        onOpenUploadModal={handleOpenUploadModal}
        onChangeSideTab={handleChangeSideTab}
        onChangeStatusFilter={setStatusFilter}
        onSelectOrder={handleSelectOrder}
        onSelectHistoryRun={setSelectedHistoryRun}
        onExportSingleRepaired={handleExportSingleRepairedClick}
        onSendToEditor={sendToEditor}
        onSendToWorkQuery={sendToWorkQuery}
        onSendToTableQuery={sendToTableQuery}
        showToast={showToast}
      />

      <BatchDetailPanel
        sideTab={sideTab}
        selectedHistoryRun={selectedHistoryRun}
        selectedOrder={selectedOrder}
        rebuilding={rebuilding}
        batchRunCount={batchRuns.length}
        onToggleRepairItem={handleToggleRepairItemClick}
        onExportSingleRepaired={handleExportSingleRepairedClick}
        onSendToEditor={sendToEditor}
        onSendToWorkQuery={sendToWorkQuery}
        onSwitchToHistory={handleSwitchToHistory}
        showToast={showToast}
      />

      <BatchUploadModal
        open={uploadOpen}
        envName={currentEnv.name}
        envLevel={envLevel}
        orders={orders}
        uploadableOrders={uploadableOrders}
        onClose={handleCloseUploadModal}
        onMarkOrderUploaded={handleMarkOrderUploaded}
        onAfterUpload={handleAfterUpload}
        showToast={showToast}
      />
    </div>
  );
};
