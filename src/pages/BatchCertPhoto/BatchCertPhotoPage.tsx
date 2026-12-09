import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clampBatchConcurrency,
  loadSavedBatchConcurrency,
  saveBatchConcurrency,
} from '../../components/Batch/BatchConcurrencyControl';
import { getRecentMonthsRange } from '../../components/Query/MonthRangePicker';
import type { CertBatchRunSummary, CertPhotoFileEntry } from '../../types/ipc';
import {
  extractErrorMessage,
  formatPdfOptimizeBrief,
  pickDirectoryPath,
  saveBytesWithDialog,
  scanCertPhotoFolder,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import { bytesToBase64 } from '../../lib/pdfEngine';
import { useAppStore } from '../../store/appStore';
import {
  analyzeSingleCertOrder,
  ensurePicCandidateBytesLoaded,
  evaluateAndSynthesizeCertOrder,
  yieldToMain,
  type CertBatchOrderItem,
  type CertMonthQuerySpec,
  type CertOrderStatus,
} from './certBatchHelpers';
import { CertBatchSidebar } from './CertBatchSidebar';
import { CertBatchDetailPanel } from './CertBatchDetailPanel';
import { CertBatchCompareModal } from './CertBatchCompareModal';
import { CertBatchUploadModal } from './CertBatchUploadModal';

export const BatchCertPhotoPage: React.FC = () => {
  const {
    settings,
    currentEnv,
    envLevel,
    certBatchRuns,
    refreshCertBatchRuns,
    refreshLogs,
    sendToWorkQuery,
    sendToTableQuery,
    showToast,
  } = useAppStore();

  const [folderPath, setFolderPath] = useState('');
  const [scannedFiles, setScannedFiles] = useState<CertPhotoFileEntry[]>([]);
  const [ignoredCount, setIgnoredCount] = useState(0);
  const [scanningFolder, setScanningFolder] = useState(false);

  const [startMonth, setStartMonth] = useState<string>(() => getRecentMonthsRange(3).startMonth);
  const [endMonth, setEndMonth] = useState<string>(() => getRecentMonthsRange(3).endMonth);
  const [rangeMode, setRangeMode] = useState<boolean>(true);
  const [concurrency, setConcurrency] = useState<number>(() =>
    loadSavedBatchConcurrency('npl.certBatch.concurrency', 3),
  );
  const [onlyAbnormal, setOnlyAbnormal] = useState(true);
  const [togglingAbnormal, setTogglingAbnormal] = useState(false);

  const [sideTab, setSideTab] = useState<'queue' | 'history'>('queue');
  const [orders, setOrders] = useState<CertBatchOrderItem[]>([]);
  const [selectedOrderNo, setSelectedOrderNo] = useState<string | null>(null);
  const [selectedHistoryRun, setSelectedHistoryRun] = useState<CertBatchRunSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | CertOrderStatus>('all');
  const [running, setRunning] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [compareOrderNo, setCompareOrderNo] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const stopAnalyzeRef = useRef(false);
  const analyzeSeqRef = useRef(0);
  const rebuildSeqMapRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAnalyzeRef.current = true;
      analyzeSeqRef.current += 1;
      rebuildSeqMapRef.current.clear();
    };
  }, []);

  const counts = useMemo(() => {
    const map: Record<CertOrderStatus, number> = {
      pending: 0,
      running: 0,
      repaired: 0,
      ok: 0,
      unresolved: 0,
      notFound: 0,
      failed: 0,
      uploaded: 0,
    };
    for (const o of orders) {
      map[o.status] += 1;
    }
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

  const compareModalOrder = useMemo(
    () => (compareOrderNo ? orders.find((o) => o.orderNo === compareOrderNo) ?? null : null),
    [orders, compareOrderNo],
  );

  const uploadableOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.status === 'repaired' &&
          o.target &&
          ((o.selectedPdfSlotKey && o.repairedPdfBytes) ||
            (o.selectedPicKey && o.localJpgBytes)),
      ),
    [orders],
  );

  const loadFolder = useCallback(
    async (dirPath: string) => {
      setScanningFolder(true);
      try {
        const res = await scanCertPhotoFolder(dirPath);
        if (!mountedRef.current) return;
        setFolderPath(res.dirPath);
        setScannedFiles(res.files);
        setIgnoredCount(res.ignoredCount);
        setSideTab('queue');
        setSelectedHistoryRun(null);
        setStatusFilter('all');

        const nextQueue: CertBatchOrderItem[] = res.files.map((f) => ({
          orderNo: f.orderNo,
          fileName: f.fileName,
          localFileSize: f.sizeBytes,
          status: 'pending',
          stageText: '待识别',
          summary: `已匹配本地文件 ${f.fileName}，等待点击「开始只读识别与合成」`,
          picCandidates: [],
          pdfSlotCandidates: [],
          selectedPicKey: null,
          selectedPdfSlotKey: null,
        }));
        setOrders(nextQueue);
        setSelectedOrderNo(res.files[0]?.orderNo ?? null);

        if (res.files.length === 0) {
          showToast('所选文件夹内未找到合法的 <订单号>.jpg 文件', true);
        } else {
          showToast(
            `已加载证件照目录：共识别 ${res.files.length} 份 JPG 订单${res.ignoredCount > 0 ? `（忽略 ${res.ignoredCount} 项非 JPG）` : ''}`,
          );
        }
      } catch (err) {
        if (!mountedRef.current) return;
        showToast(`扫描证件照文件夹失败：${extractErrorMessage(err)}`, true);
      } finally {
        if (mountedRef.current) setScanningFolder(false);
      }
    },
    [showToast],
  );

  const handlePickFolder = useCallback(async () => {
    try {
      const picked = await pickDirectoryPath('选择包含 <订单号>.jpg 的本地文件夹');
      if (!picked || !mountedRef.current) return;
      await loadFolder(picked);
    } catch (err) {
      showToast(`打开文件夹选择器失败：${extractErrorMessage(err)}`, true);
    }
  }, [loadFolder, showToast]);

  const handleConcurrencyChange = useCallback((next: number) => {
    setConcurrency(saveBatchConcurrency(next, 'npl.certBatch.concurrency'));
  }, []);

  const handlePickFolderClick = useCallback(() => {
    void handlePickFolder();
  }, [handlePickFolder]);

  const handleRescanFolder = useCallback(() => {
    if (!folderPath) return;
    void loadFolder(folderPath);
  }, [folderPath, loadFolder]);

  const handleStartAnalyze = useCallback(async () => {
    if (running || scannedFiles.length === 0 || !folderPath) return;

    // 校验跨月范围合法性（与工单核查后端 12 个月规则一致）
    if (rangeMode) {
      if (endMonth < startMonth) {
        showToast('结束月份不能早于起始月份', true);
        return;
      }
      const [sy, sm] = startMonth.split('-').map(Number);
      const [ey, em] = endMonth.split('-').map(Number);
      if (ey * 12 + em - (sy * 12 + sm) >= 12) {
        showToast('跨月范围最多支持 12 个月（含起止月份）', true);
        return;
      }
    }

    const monthQuery: CertMonthQuerySpec = {
      startMonth,
      endMonth: rangeMode ? endMonth : startMonth,
      rangeMode,
    };

    const batchSeq = ++analyzeSeqRef.current;
    setSideTab('queue');
    setSelectedHistoryRun(null);
    setStatusFilter('all');
    stopAnalyzeRef.current = false;
    setRunning(true);

    const safeConcurrency = clampBatchConcurrency(concurrency);
    const workerCount = Math.min(safeConcurrency, scannedFiles.length);
    setOrders(
      scannedFiles.map((entry, idx) => ({
        orderNo: entry.orderNo,
        fileName: entry.fileName,
        localFileSize: entry.sizeBytes,
        status: idx < workerCount ? 'running' : 'pending',
        stageText: idx < workerCount ? '查询中…' : '排队中',
        summary:
          idx < workerCount
            ? '正在查询最新工单、拉取 PDF 与 WO_PIC_INFO 并执行身份证稽核…'
            : '等待排队识别…',
        picCandidates: [],
        pdfSlotCandidates: [],
        selectedPicKey: null,
        selectedPdfSlotKey: null,
      })),
    );
    setSelectedOrderNo((prev) =>
      prev && scannedFiles.some((f) => f.orderNo === prev) ? prev : scannedFiles[0].orderNo,
    );

    let repaired = 0;
    let pdfOnlyRepaired = 0;
    let skippedNormal = 0;
    let cursor = 0;

    const runWorker = async () => {
      while (cursor < scannedFiles.length) {
        if (stopAnalyzeRef.current || !mountedRef.current || batchSeq !== analyzeSeqRef.current) {
          return;
        }
        const idx = cursor++;
        const entry = scannedFiles[idx];

        setOrders((prev) =>
          prev.map((o) =>
            o.orderNo === entry.orderNo && o.status !== 'running'
              ? {
                  ...o,
                  status: 'running',
                  stageText: '查询中…',
                  summary: '正在查询最新工单、拉取 PDF 与 WO_PIC_INFO 并执行身份证稽核…',
                }
              : o,
          ),
        );

        await yieldToMain();
        if (stopAnalyzeRef.current || !mountedRef.current || batchSeq !== analyzeSeqRef.current) {
          return;
        }

        let nextOrderState: CertBatchOrderItem | null = null;
        let failedMsg: string | null = null;
        try {
          const result = await analyzeSingleCertOrder(
            folderPath,
            entry,
            monthQuery,
            onlyAbnormal,
            settings,
          );
          if (!mountedRef.current || batchSeq !== analyzeSeqRef.current) return;
          if (result.status === 'repaired') {
            repaired += 1;
            if (result.isPdfOnlyReplace) pdfOnlyRepaired += 1;
          }
          if (result.status === 'ok') skippedNormal += 1;
          nextOrderState = result;
        } catch (err) {
          if (!mountedRef.current || batchSeq !== analyzeSeqRef.current) return;
          failedMsg = extractErrorMessage(err);
        }

        setOrders((prev) =>
          prev.map((o) => {
            if (o.orderNo !== entry.orderNo) return o;
            if (nextOrderState) return nextOrderState;
            return {
              ...o,
              status: 'failed',
              stageText: '异常',
              summary: `处理异常：${failedMsg ?? '未知错误'}`,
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
                summary: '已手动停止识别队列，可再次点击开始继续执行',
              }
            : o,
        ),
      );
    }
    setRunning(false);
    void refreshLogs();
    showToast(
      stopAnalyzeRef.current
        ? '已停止证件照批量识别队列'
        : `识别完成：共 ${scannedFiles.length} 笔，待覆盖 ${repaired} 笔${pdfOnlyRepaired > 0 ? `（含单侧仅改PDF ${pdfOnlyRepaired} 笔）` : ''}${skippedNormal > 0 ? `，正常跳过 ${skippedNormal} 笔` : ''}`,
    );
  }, [
    running,
    scannedFiles,
    folderPath,
    startMonth,
    endMonth,
    rangeMode,
    concurrency,
    onlyAbnormal,
    settings,
    refreshLogs,
    showToast,
  ]);

  const handleStartAnalyzeClick = useCallback(() => {
    void handleStartAnalyze();
  }, [handleStartAnalyze]);

  const handleStopAnalyze = useCallback(() => {
    stopAnalyzeRef.current = true;
  }, []);

  /** 动态切换「仅修复异常身份证」开关：直接利用已缓存的数据即时重算或按需合成，零网络重复拉取 */
  const handleToggleOnlyAbnormal = useCallback(
    async (nextOnlyAbnormal: boolean) => {
      setOnlyAbnormal(nextOnlyAbnormal);
      const snapshot = ordersRef.current;
      const hasAnalyzed = snapshot.some(
        (o) => o.target?.pdfBytes && (o.status === 'repaired' || o.status === 'ok'),
      );
      if (!hasAnalyzed || running) return;

      setTogglingAbnormal(true);
      try {
        const updatedList: CertBatchOrderItem[] = [];
        for (const item of snapshot) {
          if (
            item.status !== 'uploaded' &&
            item.target?.pdfBytes &&
            item.localJpgBytes &&
            (item.status === 'repaired' || item.status === 'ok')
          ) {
            const reevaluated = await evaluateAndSynthesizeCertOrder(item, {
              onlyAbnormal: nextOnlyAbnormal,
              selectedPicKey: item.selectedPicKey,
              selectedPdfSlotKey: item.selectedPdfSlotKey,
              allowPartialReplace: item.allowPartialReplace,
            });
            updatedList.push(reevaluated);
            await yieldToMain();
          } else {
            updatedList.push(item);
          }
        }
        if (!mountedRef.current) return;
        setOrders(updatedList);
        const readyCnt = updatedList.filter((o) => o.status === 'repaired').length;
        showToast(
          nextOnlyAbnormal
            ? `已开启「仅修复异常身份证」：当前待覆盖 ${readyCnt} 笔`
            : `已切换为全量替换模式：当前待覆盖 ${readyCnt} 笔`,
        );
      } catch (err) {
        if (mountedRef.current) {
          showToast(`重算替换件失败：${extractErrorMessage(err)}`, true);
        }
      } finally {
        if (mountedRef.current) setTogglingAbnormal(false);
      }
    },
    [running, showToast],
  );

  const handleChangeTargets = useCallback(
    async (
      order: CertBatchOrderItem,
      next: {
        selectedPicKey: string | null;
        selectedPdfSlotKey: string | null;
        allowPartialReplace: boolean;
      },
    ) => {
      if (rebuilding || order.status === 'uploaded' || !order.target?.pdfBytes) return;
      const nextSeq = (rebuildSeqMapRef.current.get(order.orderNo) ?? 0) + 1;
      rebuildSeqMapRef.current.set(order.orderNo, nextSeq);
      setRebuilding(true);
      try {
        let workingOrder = order;
        if (next.selectedPicKey) {
          const idx = order.picCandidates.findIndex((p) => p.key === next.selectedPicKey);
          if (idx >= 0 && !order.picCandidates[idx].origBytes) {
            const loadedPic = await ensurePicCandidateBytesLoaded(order.picCandidates[idx]);
            const nextCands = [...order.picCandidates];
            nextCands[idx] = loadedPic;
            workingOrder = { ...order, picCandidates: nextCands };
          }
        }

        // 用户手动改选目标时，对该单不因 onlyAbnormal 自动跳过（用户显式指定就是要修这单），除非两侧都清空
        const effectiveOnlyAbnormal =
          next.selectedPicKey !== order.selectedPicKey ||
          next.selectedPdfSlotKey !== order.selectedPdfSlotKey ||
          next.allowPartialReplace
            ? false
            : onlyAbnormal;

        const updated = await evaluateAndSynthesizeCertOrder(workingOrder, {
          onlyAbnormal: effectiveOnlyAbnormal,
          selectedPicKey: next.selectedPicKey,
          selectedPdfSlotKey: next.selectedPdfSlotKey,
          allowPartialReplace: next.allowPartialReplace,
        });

        if (!mountedRef.current || rebuildSeqMapRef.current.get(order.orderNo) !== nextSeq) return;
        setOrders((prev) => prev.map((o) => (o.orderNo === order.orderNo ? updated : o)));
        showToast(
          updated.optimizeInfo
            ? `已更新目标并重新合成 PDF（${formatPdfOptimizeBrief(updated.optimizeInfo)}）`
            : '已更新替换目标配置',
        );
      } catch (err) {
        if (!mountedRef.current || rebuildSeqMapRef.current.get(order.orderNo) !== nextSeq) return;
        showToast(`更新替换目标失败：${extractErrorMessage(err)}`, true);
      } finally {
        if (mountedRef.current && rebuildSeqMapRef.current.get(order.orderNo) === nextSeq) {
          setRebuilding(false);
        }
      }
    },
    [onlyAbnormal, rebuilding, showToast],
  );

  const handleExportSingleRepaired = useCallback(
    async (order: CertBatchOrderItem) => {
      if (!order.repairedPdfBytes || !order.target) return;
      try {
        const safeName = sanitizeFileName(
          `${order.target.caseNo}-cert-${order.orderNo}.pdf`,
          `${order.orderNo}.pdf`,
        );
        const saved = await saveBytesWithDialog(
          safeName,
          bytesToBase64(order.repairedPdfBytes),
          'application/pdf',
          [{ name: 'PDF 文档', extensions: ['pdf'] }],
        );
        if (saved) {
          showToast(
            order.optimizeInfo
              ? `已导出替换后 PDF（${formatPdfOptimizeBrief(order.optimizeInfo)}）：${saved}`
              : `已导出替换后 PDF：${saved}`,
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
        void refreshCertBatchRuns();
      }
    },
    [refreshCertBatchRuns],
  );

  const handleSelectOrder = useCallback((orderNo: string) => {
    setSelectedHistoryRun(null);
    setSelectedOrderNo(orderNo);
  }, []);

  const handleOpenCompareModal = useCallback((order: CertBatchOrderItem) => {
    setCompareOrderNo(order.orderNo);
  }, []);

  const handleOpenUploadModal = useCallback(() => {
    if (uploadableOrders.length === 0) {
      showToast('当前没有待覆盖上传的订单', true);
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
              stageText: '已覆盖',
              uploadedAt,
              // 释放已完成上传订单的大字节缓冲区，控制长队列内存
              repairedPdfBytes: undefined,
              repairedPages: undefined,
              localJpgBytes: undefined,
              target: o.target ? { ...o.target, pdfBytes: undefined } : undefined,
              picCandidates: o.picCandidates.map((p) => ({ ...p, origBytes: undefined })),
              pdfSlotCandidates: o.pdfSlotCandidates.map((s) => ({ ...s, cropPngBytes: undefined })),
            }
          : o,
      ),
    );
  }, []);

  const handleToggleOnlyAbnormalClick = useCallback(
    (val: boolean) => {
      void handleToggleOnlyAbnormal(val);
    },
    [handleToggleOnlyAbnormal],
  );

  const handleChangeTargetsClick = useCallback(
    (
      order: CertBatchOrderItem,
      next: {
        selectedPicKey: string | null;
        selectedPdfSlotKey: string | null;
        allowPartialReplace: boolean;
      },
    ) => {
      void handleChangeTargets(order, next);
    },
    [handleChangeTargets],
  );

  const handleExportSingleRepairedClick = useCallback(
    (order: CertBatchOrderItem) => {
      void handleExportSingleRepaired(order);
    },
    [handleExportSingleRepaired],
  );

  const handleSwitchToHistory = useCallback(() => {
    handleChangeSideTab('history');
  }, [handleChangeSideTab]);

  const handleCloseCompareModal = useCallback(() => {
    setCompareOrderNo(null);
  }, []);

  const handleCloseUploadModal = useCallback(() => {
    setUploadOpen(false);
  }, []);

  const handleAfterUpload = useCallback(async () => {
    await refreshCertBatchRuns();
    void refreshLogs();
  }, [refreshCertBatchRuns, refreshLogs]);

  return (
    <div className="batch-split">
      <CertBatchSidebar
        folderPath={folderPath}
        scannedCount={scannedFiles.length}
        ignoredCount={ignoredCount}
        scanningFolder={scanningFolder}
        startMonth={startMonth}
        endMonth={endMonth}
        rangeMode={rangeMode}
        concurrency={concurrency}
        onlyAbnormal={onlyAbnormal}
        running={running}
        togglingAbnormal={togglingAbnormal}
        sideTab={sideTab}
        orders={orders}
        filteredOrders={filteredOrders}
        counts={counts}
        statusFilter={statusFilter}
        selectedOrderNo={selectedOrder?.orderNo ?? null}
        uploadableCount={uploadableOrders.length}
        certBatchRuns={certBatchRuns}
        selectedHistoryRunId={selectedHistoryRun?.id ?? null}
        onPickFolder={handlePickFolderClick}
        onRescanFolder={handleRescanFolder}
        onStartMonthChange={setStartMonth}
        onEndMonthChange={setEndMonth}
        onRangeModeChange={setRangeMode}
        onConcurrencyChange={handleConcurrencyChange}
        onToggleOnlyAbnormal={handleToggleOnlyAbnormalClick}
        onStartAnalyze={handleStartAnalyzeClick}
        onStopAnalyze={handleStopAnalyze}
        onOpenUploadModal={handleOpenUploadModal}
        onChangeSideTab={handleChangeSideTab}
        onChangeStatusFilter={setStatusFilter}
        onSelectOrder={handleSelectOrder}
        onOpenCompareModal={handleOpenCompareModal}
        onSelectHistoryRun={setSelectedHistoryRun}
        onExportSingleRepaired={handleExportSingleRepairedClick}
        onSendToWorkQuery={sendToWorkQuery}
        onSendToTableQuery={sendToTableQuery}
        showToast={showToast}
      />

      <CertBatchDetailPanel
        sideTab={sideTab}
        selectedHistoryRun={selectedHistoryRun}
        selectedOrder={selectedOrder}
        rebuilding={rebuilding}
        certBatchRunCount={certBatchRuns.length}
        onPickFolder={handlePickFolderClick}
        onOpenCompareModal={handleOpenCompareModal}
        onExportSingleRepaired={handleExportSingleRepairedClick}
        onSendToWorkQuery={sendToWorkQuery}
        onSwitchToHistory={handleSwitchToHistory}
        showToast={showToast}
      />

      <CertBatchCompareModal
        open={Boolean(compareModalOrder)}
        order={compareModalOrder}
        rebuilding={rebuilding}
        onClose={handleCloseCompareModal}
        onChangeTargets={handleChangeTargetsClick}
        onSendToWorkQuery={sendToWorkQuery}
      />

      <CertBatchUploadModal
        open={uploadOpen}
        envName={currentEnv.name}
        envLevel={envLevel}
        folderPath={folderPath}
        onlyAbnormal={onlyAbnormal}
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
