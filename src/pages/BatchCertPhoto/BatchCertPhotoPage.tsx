import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clampBatchConcurrency,
  loadSavedBatchConcurrency,
  saveBatchConcurrency,
} from '../../components/Batch/BatchConcurrencyControl';
import {
  getRecentMonthsRange,
  validateMonthRange,
} from '../../components/Query/MonthRangePicker';
import type { CertBatchRunSummary, CertPhotoFileEntry } from '../../types/ipc';
import {
  extractErrorMessage,
  formatPdfOptimizeBrief,
  pickDirectoryPath,
  saveBytesWithDialog,
  scanCertPhotoFolder,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import { mapWithConcurrency } from '../../lib/async';
import { bytesToBase64 } from '../../lib/pdfEngine';
import { useAppStore } from '../../store/appStore';
import {
  CERT_QUEUE_OFFLOAD_THRESHOLD,
  analyzeSingleCertOrder,
  ensurePicCandidateBytesLoaded,
  evaluateAndSynthesizeCertOrder,
  offloadNormalCertOrderBytes,
  reloadOffloadedCertOrderBytes,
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
  const toggleAbnormalSeqRef = useRef(0);
  const rebuildSeqMapRef = useRef<Map<string, number>>(new Map());
  const reloadingSetRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const selectedOrderNoRef = useRef(selectedOrderNo);
  selectedOrderNoRef.current = selectedOrderNo;
  const compareOrderNoRef = useRef(compareOrderNo);
  compareOrderNoRef.current = compareOrderNo;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopAnalyzeRef.current = true;
      analyzeSeqRef.current += 1;
      toggleAbnormalSeqRef.current += 1;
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

  // 长队列（> 80 单）对称内存管理：
  // 1) 当用户点选或打开三图对比弹窗命中已释放内存的 ok 正常单时，按需无感重读恢复预览字节；
  // 2) 当用户切走点选其他订单时，对不再处于选中/对比态的 ok 正常单自动重新卸载大字节，确保浏览全队列后内存依然恒定有界。
  useEffect(() => {
    const activeOrderNo = selectedOrder?.orderNo ?? null;
    const activeCompareNo = compareModalOrder?.orderNo ?? null;

    if (
      orders.length > CERT_QUEUE_OFFLOAD_THRESHOLD &&
      onlyAbnormal &&
      !togglingAbnormal
    ) {
      const hasStaleHydratedOk = orders.some(
        (o) =>
          o.status === 'ok' &&
          !o.bytesOffloaded &&
          o.orderNo !== activeOrderNo &&
          o.orderNo !== activeCompareNo &&
          !reloadingSetRef.current.has(o.orderNo) &&
          Boolean(o.target?.pdfBytes || o.localJpgBytes),
      );
      if (hasStaleHydratedOk) {
        setOrders((prev) => {
          if (prev.length <= CERT_QUEUE_OFFLOAD_THRESHOLD) return prev;
          let changed = false;
          const next = prev.map((o) => {
            if (
              o.status === 'ok' &&
              !o.bytesOffloaded &&
              o.orderNo !== selectedOrderNoRef.current &&
              o.orderNo !== compareOrderNoRef.current &&
              !reloadingSetRef.current.has(o.orderNo) &&
              Boolean(o.target?.pdfBytes || o.localJpgBytes)
            ) {
              changed = true;
              return offloadNormalCertOrderBytes(o);
            }
            return o;
          });
          return changed ? next : prev;
        });
      }
    }

    if (!folderPath) return;
    const targetsToReload: CertBatchOrderItem[] = [];
    if (selectedOrder?.bytesOffloaded) {
      targetsToReload.push(selectedOrder);
    }
    if (
      compareModalOrder?.bytesOffloaded &&
      compareModalOrder.orderNo !== selectedOrder?.orderNo
    ) {
      targetsToReload.push(compareModalOrder);
    }
    if (targetsToReload.length === 0) return;

    const batchSeqAtStart = analyzeSeqRef.current;
    for (const targetOrder of targetsToReload) {
      if (reloadingSetRef.current.has(targetOrder.orderNo)) continue;
      reloadingSetRef.current.add(targetOrder.orderNo);
      void reloadOffloadedCertOrderBytes(folderPath, targetOrder)
        .then((reloaded) => {
          if (!mountedRef.current || batchSeqAtStart !== analyzeSeqRef.current) return;
          setOrders((prev) =>
            prev.map((o) => {
              if (o.orderNo !== targetOrder.orderNo || !o.bytesOffloaded) return o;
              const stillActive =
                o.orderNo === selectedOrderNoRef.current ||
                o.orderNo === compareOrderNoRef.current;
              return !stillActive &&
                prev.length > CERT_QUEUE_OFFLOAD_THRESHOLD &&
                o.status === 'ok'
                ? offloadNormalCertOrderBytes(reloaded)
                : reloaded;
            }),
          );
        })
        .catch((err) => {
          if (mountedRef.current) {
            showToast(`按需恢复订单 ${targetOrder.orderNo} 预览失败：${extractErrorMessage(err)}`, true);
          }
        })
        .finally(() => {
          reloadingSetRef.current.delete(targetOrder.orderNo);
        });
    }
  }, [
    folderPath,
    orders,
    onlyAbnormal,
    togglingAbnormal,
    selectedOrder,
    compareModalOrder,
    showToast,
  ]);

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
        analyzeSeqRef.current += 1;
        toggleAbnormalSeqRef.current += 1;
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

    // 统一复用 MonthRangePicker 跨月范围校验（与后端 12 个月规则严格对齐）
    const monthErr = validateMonthRange(startMonth, endMonth, rangeMode);
    if (monthErr) {
      showToast(monthErr, true);
      return;
    }

    const monthQuery: CertMonthQuerySpec = {
      startMonth,
      endMonth: rangeMode ? endMonth : startMonth,
      rangeMode,
    };

    const batchSeq = ++analyzeSeqRef.current;
    toggleAbnormalSeqRef.current += 1;
    setSideTab('queue');
    setSelectedHistoryRun(null);
    setStatusFilter('all');
    stopAnalyzeRef.current = false;
    setRunning(true);

    const safeConcurrency = clampBatchConcurrency(concurrency);
    const workerCount = Math.min(safeConcurrency, scannedFiles.length);
    const shouldAutoOffload = scannedFiles.length > CERT_QUEUE_OFFLOAD_THRESHOLD;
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
          nextOrderState =
            shouldAutoOffload &&
            result.status === 'ok' &&
            result.orderNo !== selectedOrderNoRef.current &&
            result.orderNo !== compareOrderNoRef.current
              ? offloadNormalCertOrderBytes(result)
              : result;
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

  /** 动态切换「仅修复异常身份证」开关：利用已缓存的数据即时重算；若 > 80 单长队列已卸载 ok 单字节则按需有界并发重读合成，并带严格序列号防竞态覆盖 */
  const handleToggleOnlyAbnormal = useCallback(
    async (nextOnlyAbnormal: boolean) => {
      setOnlyAbnormal(nextOnlyAbnormal);
      const toggleSeq = ++toggleAbnormalSeqRef.current;
      const batchSeq = analyzeSeqRef.current;
      const snapshot = ordersRef.current;
      const hasAnalyzed = snapshot.some(
        (o) =>
          (o.target?.pdfBytes || o.bytesOffloaded) &&
          (o.status === 'repaired' || o.status === 'ok'),
      );
      if (!hasAnalyzed || running) {
        setTogglingAbnormal(false);
        return;
      }

      const isStale = () =>
        !mountedRef.current ||
        toggleSeq !== toggleAbnormalSeqRef.current ||
        batchSeq !== analyzeSeqRef.current;

      const shouldAutoOffload = snapshot.length > CERT_QUEUE_OFFLOAD_THRESHOLD;
      setTogglingAbnormal(true);
      try {
        const evaluatedMap = new Map<string, CertBatchOrderItem>();
        await mapWithConcurrency(snapshot, 3, async (item) => {
          if (isStale()) return;
          if (
            item.status !== 'uploaded' &&
            (item.status === 'repaired' || item.status === 'ok') &&
            ((item.target?.pdfBytes && item.localJpgBytes) || item.bytesOffloaded)
          ) {
            const hydrated =
              !nextOnlyAbnormal && item.bytesOffloaded && folderPath
                ? await reloadOffloadedCertOrderBytes(folderPath, item)
                : item;
            if (isStale()) return;
            if (!hydrated.target?.pdfBytes || !hydrated.localJpgBytes) {
              evaluatedMap.set(item.orderNo, hydrated);
              return;
            }
            const reevaluated = await evaluateAndSynthesizeCertOrder(hydrated, {
              onlyAbnormal: nextOnlyAbnormal,
              selectedPicKey: hydrated.selectedPicKey,
              selectedPdfSlotKey: hydrated.selectedPdfSlotKey,
              allowPartialReplace: hydrated.allowPartialReplace,
            });
            if (isStale()) return;
            const finalItem =
              nextOnlyAbnormal &&
              shouldAutoOffload &&
              reevaluated.status === 'ok' &&
              reevaluated.orderNo !== selectedOrderNoRef.current &&
              reevaluated.orderNo !== compareOrderNoRef.current
                ? offloadNormalCertOrderBytes(reevaluated)
                : reevaluated;
            evaluatedMap.set(item.orderNo, finalItem);
            await yieldToMain();
          }
        });
        if (isStale()) return;

        let readyCnt = 0;
        setOrders((prev) => {
          const merged = prev.map((cur) => {
            if (cur.status === 'uploaded') return cur;
            return evaluatedMap.get(cur.orderNo) ?? cur;
          });
          readyCnt = merged.filter((o) => o.status === 'repaired').length;
          return merged;
        });
        showToast(
          nextOnlyAbnormal
            ? `已开启「仅修复异常身份证」：当前待覆盖 ${readyCnt} 笔`
            : `已切换为全量替换模式：当前待覆盖 ${readyCnt} 笔`,
        );
      } catch (err) {
        if (!isStale()) {
          showToast(`重算替换件失败：${extractErrorMessage(err)}`, true);
        }
      } finally {
        if (mountedRef.current && toggleSeq === toggleAbnormalSeqRef.current) {
          setTogglingAbnormal(false);
        }
      }
    },
    [folderPath, running, showToast],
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
      if (
        rebuilding ||
        order.status === 'uploaded' ||
        (!order.target?.pdfBytes && !order.bytesOffloaded)
      ) {
        return;
      }
      const nextSeq = (rebuildSeqMapRef.current.get(order.orderNo) ?? 0) + 1;
      rebuildSeqMapRef.current.set(order.orderNo, nextSeq);
      setRebuilding(true);
      try {
        let workingOrder =
          order.bytesOffloaded && folderPath
            ? await reloadOffloadedCertOrderBytes(folderPath, order)
            : order;
        if (next.selectedPicKey) {
          const idx = workingOrder.picCandidates.findIndex((p) => p.key === next.selectedPicKey);
          if (idx >= 0 && !workingOrder.picCandidates[idx].origBytes) {
            const loadedPic = await ensurePicCandidateBytesLoaded(workingOrder.picCandidates[idx]);
            const nextCands = [...workingOrder.picCandidates];
            nextCands[idx] = loadedPic;
            workingOrder = { ...workingOrder, picCandidates: nextCands };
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
    [folderPath, onlyAbnormal, rebuilding, showToast],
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
