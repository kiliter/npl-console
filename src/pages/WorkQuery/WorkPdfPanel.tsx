import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Empty, Space, Spin, Tag, Typography } from 'antd';
import {
  AlertTriangle,
  Copy,
  Crop,
  Download,
  PanelLeft,
  RefreshCw,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useAppStore } from '../../store/appStore';
import {
  base64ToUint8Array, downloadObsFile, extractErrorMessage,
  formatByteSize, resolveWorkObsBucket, saveBytesWithDialog,
} from '../../lib/ipc';
import { copyTextToClipboard, sanitizeFileName } from '../../lib/platform';
import {
  analyzePdfDocument, extractRegionAsPng, type CropRectNormalized, type PdfAnalyzedPage, type PdfDetectedImage,
} from '../../lib/pdfEngine';
import {
  computeFitPageScale,
  PdfImageInspectModal,
  PdfThumbnailRail,
  useContainerSize,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import type { JsonRecord } from '../../types/ipc';
import { PdfImageObsModal, type SelectedSourceItem } from './PdfImageObsModal';
import { PdfUploadRepairModal } from './PdfUploadRepairModal';
import { WorkPdfPageItem, type CropDraftState } from './WorkPdfPageItem';
import { WorkPdfToolbar } from './WorkPdfToolbar';
import { useWorkPdfSyncScroll } from './useWorkPdfSyncScroll';

interface WorkPdfPanelProps {
  work: JsonRecord;
  uploadModalOpen: boolean;
  onCloseUploadModal: () => void;
  onOpenUploadModal: () => void;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export const WorkPdfPanel: React.FC<WorkPdfPanelProps> = ({
  work,
  uploadModalOpen,
  onCloseUploadModal,
  onOpenUploadModal,
}) => {
  const { settings, currentEnv, envLevel, refreshLogs, showToast } = useAppStore();
  const { showContextMenu } = useContextMenu();
  const caseNo = String(work.caseNo ?? '').trim();
  const ext8 = String(work.ext8 ?? '0').trim() || '0';

  const [pdfBase64, setPdfBase64] = useState<string | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfSize, setPdfSize] = useState(0);
  const [docToken, setDocToken] = useState(0);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [analyzedPages, setAnalyzedPages] = useState<PdfAnalyzedPage[]>([]);
  const [thumbRailOpen, setThumbRailOpen] = useState(true);
  const [activePage, setActivePage] = useState(1);
  const [zoom, setZoom] = useState(100);

  const [manualCropMode, setManualCropMode] = useState(false);
  const [selectedDetected, setSelectedDetected] = useState<{
    pageIndex: number;
    image: PdfDetectedImage;
  } | null>(null);
  const [hoveredImageId, setHoveredImageId] = useState<string | null>(null);
  const [manualCrop, setManualCrop] = useState<{
    pageIndex: number;
    rect: CropRectNormalized;
  } | null>(null);
  const [cropDraft, setCropDraft] = useState<CropDraftState | null>(null);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [modalSelection, setModalSelection] = useState<SelectedSourceItem | null>(null);
  const [inspectState, setInspectState] = useState<{
    open: boolean;
    loading: boolean;
    error: string | null;
    title: string;
    subtitle: string;
    dataUrl?: string;
    bytes?: Uint8Array;
    pixelWidth?: number;
    pixelHeight?: number;
    pageIndex?: number;
    rect?: CropRectNormalized;
    downloadFileName?: string;
  }>({ open: false, loading: false, error: null, title: '', subtitle: '' });

  const wellRef = useRef<HTMLDivElement | null>(null);
  const thumbRailRef = useRef<PdfThumbnailRailHandle | null>(null);
  const pageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const paperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const cropDraftRef = useRef<CropDraftState | null>(null);
  const loadSeqRef = useRef(0);
  const inspectSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      inspectSeqRef.current += 1;
    };
  }, []);

  // Fit-Page 整页适配：扣除左右余量 52px 以及单页标头(~36px)+上下 padding(~50px)=86px，默认 100% 完整展示整页
  const wellSize = useContainerSize(wellRef, 52, 86, `${docToken}-${thumbRailOpen}`);
  const maxPageSizePt = useMemo(
    () =>
      analyzedPages.reduce(
        (acc, p) => ({
          width: Math.max(acc.width, p.widthPt || 595),
          height: Math.max(acc.height, p.heightPt || 842),
        }),
        { width: 595, height: 842 },
      ),
    [analyzedPages],
  );
  const fitBaseScale = useMemo(
    () =>
      computeFitPageScale(
        wellSize.width,
        wellSize.height,
        maxPageSizePt.width,
        maxPageSizePt.height,
        0.3,
        1.6,
      ),
    [wellSize.width, wellSize.height, maxPageSizePt.width, maxPageSizePt.height],
  );
  const scale = fitBaseScale * (zoom / 100);

  const pageCount = analyzedPages.length;
  const totalDetectedImages = useMemo(
    () => analyzedPages.reduce((sum, p) => sum + p.images.length, 0),
    [analyzedPages],
  );
  const resolvedBucket = useMemo(() => {
    try {
      return resolveWorkObsBucket(work, settings);
    } catch {
      return settings.bucket || `receipt${String(work.regionCode ?? '')}`;
    }
  }, [work, settings]);
  const objectName = `${caseNo}.pdf`;

  const activeSelection = useMemo<SelectedSourceItem | null>(() => {
    if (selectedDetected) {
      return {
        pageIndex: selectedDetected.pageIndex,
        rect: selectedDetected.image.rect,
        label: selectedDetected.image.label,
        isDetected: true,
        dimsText: `${selectedDetected.image.pixelWidth}×${selectedDetected.image.pixelHeight}`,
      };
    }
    if (manualCrop) {
      return {
        pageIndex: manualCrop.pageIndex,
        rect: manualCrop.rect,
        label: `手动框选 P${manualCrop.pageIndex + 1}`,
        isDetected: false,
        dimsText: `${Math.round(manualCrop.rect.width * 100)}%×${Math.round(manualCrop.rect.height * 100)}%`,
      };
    }
    return null;
  }, [selectedDetected, manualCrop]);

  const clearSelection = useCallback(() => {
    setSelectedDetected(null);
    setManualCrop(null);
    cropDraftRef.current = null;
    setCropDraft(null);
  }, []);

  const registerWrapper = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) pageWrapperRefs.current.set(idx, el);
    else pageWrapperRefs.current.delete(idx);
  }, []);

  const registerPaper = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) paperRefs.current.set(idx, el);
    else paperRefs.current.delete(idx);
  }, []);

  const { handleWellScroll, handleThumbScroll, scrollToPage } = useWorkPdfSyncScroll({
    wellRef,
    thumbRailRef,
    pageWrapperRefs,
    analyzedPages,
    docToken,
    thumbRailOpen,
    onActivePageChange: setActivePage,
  });

  const loadPdfFromObs = useCallback(async () => {
    if (!caseNo) return;
    const seq = ++loadSeqRef.current;
    setLoadingPdf(true);
    setPdfError(null);
    clearSelection();
    try {
      const bucketName = resolveWorkObsBucket(work, settings);
      const res = await downloadObsFile({ bucketName, objectName: `${caseNo}.pdf`, ext8, expectedKind: 'pdf' });
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      void refreshLogs();
      const bytes = base64ToUint8Array(res.bytesBase64);
      const analyzed = await analyzePdfDocument(bytes);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setPdfBase64(res.bytesBase64);
      setPdfBytes(bytes);
      setPdfSize(res.size);
      setAnalyzedPages(analyzed.pages);
      setActivePage(1);
      setDocToken((t) => t + 1);
      if (wellRef.current) wellRef.current.scrollTop = 0;
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setPdfError(extractErrorMessage(err));
      setPdfBase64(null);
      setPdfBytes(null);
      setAnalyzedPages([]);
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoadingPdf(false);
      }
    }
  }, [caseNo, ext8, refreshLogs, settings, work, clearSelection]);

  useEffect(() => {
    void loadPdfFromObs();
  }, [loadPdfFromObs]);

  const handleSelectDetected = useCallback((pageIndex: number, image: PdfDetectedImage) => {
    setManualCrop(null);
    cropDraftRef.current = null;
    setCropDraft(null);
    setSelectedDetected({ pageIndex, image });
    setActivePage(pageIndex + 1);
  }, []);

  const handleStartManualCrop = useCallback((pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const paper = paperRefs.current.get(pageIndex);
    if (!paper) return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
    const rect = paper.getBoundingClientRect();
    const x = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const y = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    const nextDraft: CropDraftState = { pageIndex, startX: x, startY: y, currX: x, currY: y };
    setSelectedDetected(null);
    setManualCrop(null);
    cropDraftRef.current = nextDraft;
    setCropDraft(nextDraft);
    setActivePage(pageIndex + 1);
  }, []);

  const handleMoveManualCrop = useCallback((pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
    const prev = cropDraftRef.current;
    if (!prev || prev.pageIndex !== pageIndex) return;
    const paper = paperRefs.current.get(pageIndex);
    if (!paper) return;
    const rect = paper.getBoundingClientRect();
    const nextDraft: CropDraftState = {
      ...prev,
      currX: clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      currY: clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
    };
    cropDraftRef.current = nextDraft;
    setCropDraft(nextDraft);
  }, []);

  const handleEndManualCrop = useCallback((pageIndex: number) => {
    const prev = cropDraftRef.current;
    cropDraftRef.current = null;
    setCropDraft(null);
    if (!prev || prev.pageIndex !== pageIndex) return;
    const x = Math.min(prev.startX, prev.currX);
    const y = Math.min(prev.startY, prev.currY);
    const width = Math.abs(prev.currX - prev.startX);
    const height = Math.abs(prev.currY - prev.startY);
    if (width >= 0.025 && height >= 0.018) {
      setManualCrop({ pageIndex, rect: { x, y, width, height } });
    }
  }, []);

  // 兜底监听 window pointerup / pointercancel，防止拖出纸张边界松手后选框永久卡死
  useEffect(() => {
    if (!cropDraft) return;
    const onGlobalEnd = () => {
      const cur = cropDraftRef.current;
      if (cur) handleEndManualCrop(cur.pageIndex);
    };
    window.addEventListener('pointerup', onGlobalEnd);
    window.addEventListener('pointercancel', onGlobalEnd);
    return () => {
      window.removeEventListener('pointerup', onGlobalEnd);
      window.removeEventListener('pointercancel', onGlobalEnd);
    };
  }, [cropDraft, handleEndManualCrop]);

  const handleDownloadPdf = useCallback(() => {
    if (!pdfBase64) return;
    const safeName = sanitizeFileName(objectName, 'document.pdf');
    void saveBytesWithDialog(safeName, pdfBase64, 'application/pdf', [
      { name: 'PDF 文件', extensions: ['pdf'] },
    ])
      .then((saved) => { if (saved) showToast(`已保存 PDF：${saved}`); })
      .catch((err) => showToast(`导出 PDF 失败：${extractErrorMessage(err)}`, true));
  }, [objectName, pdfBase64, showToast]);

  const openCropObsModal = useCallback((explicit?: SelectedSourceItem) => {
    const sel = explicit ?? activeSelection;
    if (!pdfBytes || !sel) {
      showToast('请先单击选中 PDF 中的图片对象，或开启「手动框选」拖拽区域', true);
      return;
    }
    setModalSelection(sel);
    setCropModalOpen(true);
  }, [activeSelection, pdfBytes, showToast]);

  const handleCloseCropModal = useCallback(() => setCropModalOpen(false), []);
  const handleCropUploaded = useCallback(() => {
    void refreshLogs();
  }, [refreshLogs]);

  const handleInspectSelection = useCallback((sel: SelectedSourceItem) => {
    if (!pdfBytes) return;
    const seq = ++inspectSeqRef.current;
    const safeName = sanitizeFileName(`${caseNo}_p${sel.pageIndex + 1}.png`, `p${sel.pageIndex + 1}.png`);
    setInspectState({
      open: true,
      loading: true,
      error: null,
      title: sel.label,
      subtitle: `单据 ${caseNo} · 第 ${sel.pageIndex + 1} 页`,
      pageIndex: sel.pageIndex,
      rect: sel.rect,
      downloadFileName: safeName,
    });
    void extractRegionAsPng(pdfBytes, sel.pageIndex + 1, sel.rect, { scale: 2.6, removeWhiteBg: false })
      .then((extracted) => {
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({
          ...prev,
          loading: false,
          dataUrl: extracted.dataUrl,
          bytes: extracted.pngBytes,
          pixelWidth: extracted.width,
          pixelHeight: extracted.height,
        }));
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== inspectSeqRef.current) return;
        setInspectState((prev) => ({ ...prev, loading: false, error: extractErrorMessage(err) }));
      });
  }, [pdfBytes, caseNo]);

  const handleCopySelectionBase64 = useCallback((sel: SelectedSourceItem) => {
    if (!pdfBytes) return;
    void extractRegionAsPng(pdfBytes, sel.pageIndex + 1, sel.rect, { scale: 2.6, removeWhiteBg: false })
      .then(async (extracted) => {
        const pureBase64 = extracted.dataUrl.replace(/^data:[^;]+;base64,/, '');
        await copyTextToClipboard(pureBase64);
        showToast(`已复制图片 Base64（${extracted.width}×${extracted.height} · ${formatByteSize(extracted.pngBytes.length)}）`);
      })
      .catch((err) => showToast(`复制图片 Base64 失败：${extractErrorMessage(err)}`, true));
  }, [pdfBytes, showToast]);

  const handleToggleThumbRail = useCallback(() => setThumbRailOpen((v) => !v), []);
  const handleToggleManualCrop = useCallback((c: boolean) => { setManualCropMode(c); clearSelection(); }, [clearSelection]);
  const handleOpenActiveCrop = useCallback(() => openCropObsModal(), [openCropObsModal]);
  const handleReloadPdf = useCallback(() => void loadPdfFromObs(), [loadPdfFromObs]);
  const handleSelectThumbPage = useCallback((idx: number) => scrollToPage(idx + 1), [scrollToPage]);

  const handleOpenPageContextMenu = useCallback(
    (pageIndex: number, e: React.MouseEvent) => {
      const targetPage = analyzedPages[pageIndex];
      showContextMenu(e, [
        {
          type: 'header',
          label: `单据 PDF · 第 ${pageIndex + 1}/${pageCount} 页${targetPage ? `（${targetPage.images.length} 图）` : ''}`,
        },
        {
          key: 'toggle-crop',
          label: manualCropMode ? '退出手动框选模式' : '开启手动框选区域',
          icon: <Crop size={13} />,
          onClick: () => handleToggleManualCrop(!manualCropMode),
        },
        {
          key: 'toggle-rail',
          label: thumbRailOpen ? '隐藏页面缩略图导航' : '显示页面缩略图导航',
          icon: <PanelLeft size={13} />,
          onClick: handleToggleThumbRail,
        },
        { type: 'divider' },
        {
          key: 'zoom-in',
          label: '放大视图 (+15%)',
          icon: <ZoomIn size={13} />,
          disabled: zoom >= 200,
          onClick: () => setZoom((z) => clamp(z + 15, 60, 200)),
        },
        {
          key: 'zoom-out',
          label: '缩小视图 (-15%)',
          icon: <ZoomOut size={13} />,
          disabled: zoom <= 60,
          onClick: () => setZoom((z) => clamp(z - 15, 60, 200)),
        },
        {
          key: 'zoom-reset',
          label: `重置完整一页 (当前 ${zoom}%)`,
          disabled: zoom === 100,
          onClick: () => setZoom(100),
        },
        { type: 'divider' },
        {
          key: 'copy-obs',
          label: '复制 OBS 路径 (桶/对象名)',
          icon: <Copy size={13} />,
          onClick: () =>
            void copyTextToClipboard(`${resolvedBucket}/${objectName}`)
              .then(() => showToast(`已复制 OBS 路径：${resolvedBucket}/${objectName}`))
              .catch(() => showToast('复制 OBS 路径失败', true)),
        },
        {
          key: 'download-pdf',
          label: '导出保存整份 PDF',
          icon: <Download size={13} />,
          disabled: !pdfBase64,
          onClick: handleDownloadPdf,
        },
        {
          key: 'upload-repair',
          label: '上传本地修复 PDF…',
          icon: <Upload size={13} />,
          onClick: onOpenUploadModal,
        },
        {
          key: 'reload-pdf',
          label: '从 OBS 重新加载 PDF',
          icon: <RefreshCw size={13} />,
          onClick: handleReloadPdf,
        },
      ]);
    },
    [
      analyzedPages,
      handleDownloadPdf,
      handleReloadPdf,
      handleToggleManualCrop,
      handleToggleThumbRail,
      manualCropMode,
      objectName,
      onOpenUploadModal,
      pageCount,
      pdfBase64,
      resolvedBucket,
      showContextMenu,
      showToast,
      thumbRailOpen,
      zoom,
    ],
  );

  const handleThumbContextMenu = useCallback(
    (pageIndex: number, e: React.MouseEvent) => {
      const targetPage = analyzedPages[pageIndex];
      showContextMenu(e, [
        {
          type: 'header',
          label: `第 ${pageIndex + 1} 页 · ${targetPage?.images.length ?? 0} 个内嵌图`,
        },
        {
          key: 'jump',
          label: `跳转到第 ${pageIndex + 1} 页`,
          onClick: () => scrollToPage(pageIndex + 1),
        },
        {
          key: 'download',
          label: '导出保存整份 PDF',
          icon: <Download size={13} />,
          disabled: !pdfBase64,
          onClick: handleDownloadPdf,
        },
        {
          key: 'reload',
          label: '从 OBS 重新加载',
          icon: <RefreshCw size={13} />,
          onClick: handleReloadPdf,
        },
      ]);
    },
    [analyzedPages, handleDownloadPdf, handleReloadPdf, pdfBase64, scrollToPage, showContextMenu],
  );

  return (
    <div className="pdf-layout">
      <WorkPdfToolbar
        thumbRailOpen={thumbRailOpen}
        resolvedBucket={resolvedBucket}
        objectName={objectName}
        pdfSize={pdfSize}
        activePage={activePage}
        pageCount={pageCount}
        loadingPdf={loadingPdf}
        zoom={zoom}
        manualCropMode={manualCropMode}
        totalDetectedImages={totalDetectedImages}
        hasActiveSelection={Boolean(activeSelection)}
        hasPdfBase64={Boolean(pdfBase64)}
        onToggleThumbRail={handleToggleThumbRail}
        onScrollToPage={scrollToPage}
        onZoomChange={setZoom}
        onToggleManualCrop={handleToggleManualCrop}
        onOpenCropUpload={handleOpenActiveCrop}
        onDownloadPdf={handleDownloadPdf}
        onOpenUploadModal={onOpenUploadModal}
        onReloadPdf={handleReloadPdf}
      />

      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        {thumbRailOpen && pdfBytes && analyzedPages.length > 0 && (
          <div style={{ width: 146, flexShrink: 0, borderRight: '1px solid var(--line-strong)', background: 'var(--bg-panel)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '7px 9px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 700, color: 'var(--ink-2)' }}>
              <span>页面导航</span>
              <Tag className="mono" style={{ margin: 0, fontSize: 10.5 }}>{pageCount} 页</Tag>
            </div>
            <PdfThumbnailRail
              ref={thumbRailRef}
              bytes={pdfBytes}
              pages={analyzedPages}
              activePageIndex={activePage - 1}
              onSelectPage={handleSelectThumbPage}
              onPageContextMenu={handleThumbContextMenu}
              onScroll={handleThumbScroll}
              autoScrollActive={false}
              orientation="vertical"
              docToken={docToken}
              style={{ flex: 1, minHeight: 0 }}
            />
          </div>
        )}

        <div ref={wellRef} className="pdf-well" onScroll={handleWellScroll}>
          {loadingPdf ? (
            <Card className="v4-card" style={{ marginTop: 44, marginInline: 'auto' }}>
              <Space size={12}>
                <Spin />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>正在从 OBS 拉取并分析 {objectName}…</div>
                  <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>自动识别页面类型与内嵌图片坐标</Typography.Text>
                </div>
              </Space>
            </Card>
          ) : pdfError ? (
            <div style={{ maxWidth: 540, width: '100%', marginTop: 28, marginInline: 'auto' }}>
              <Alert
                type="error"
                showIcon
                icon={<AlertTriangle size={16} />}
                title="无法加载单据 PDF"
                description={
                  <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                    <pre className="err-pre">{pdfError}</pre>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <Button size="small" icon={<RefreshCw size={12} />} onClick={handleReloadPdf}>重试加载</Button>
                    </div>
                  </Space>
                }
              />
            </div>
          ) : pdfBytes && analyzedPages.length > 0 ? (
            analyzedPages.map((page) => (
              <WorkPdfPageItem
                key={`${docToken}-${page.pageIndex}`}
                pdfBytes={pdfBytes}
                docToken={docToken}
                page={page}
                pageCount={pageCount}
                scale={scale}
                activePage={activePage}
                scrollRootRef={wellRef}
                manualCropMode={manualCropMode}
                selectedImageId={selectedDetected?.image.id ?? null}
                hoveredImageId={hoveredImageId}
                manualCropRect={manualCrop && manualCrop.pageIndex === page.pageIndex ? manualCrop.rect : null}
                cropDraft={cropDraft && cropDraft.pageIndex === page.pageIndex ? cropDraft : null}
                onHoverImage={setHoveredImageId}
                onSelectDetected={handleSelectDetected}
                onClearSelection={clearSelection}
                onOpenUploadSelection={openCropObsModal}
                onInspectSelection={handleInspectSelection}
                onCopySelectionBase64={handleCopySelectionBase64}
                onStartManualCrop={handleStartManualCrop}
                onMoveManualCrop={handleMoveManualCrop}
                onEndManualCrop={handleEndManualCrop}
                onPageContextMenu={handleOpenPageContextMenu}
                registerWrapper={registerWrapper}
                registerPaper={registerPaper}
              />
            ))
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 PDF 内容" style={{ marginTop: 48, marginInline: 'auto' }} />
          )}
        </div>
      </div>

      <PdfImageObsModal
        open={cropModalOpen}
        work={work}
        settings={settings}
        envName={currentEnv.name}
        envLevel={envLevel}
        resolvedBucket={resolvedBucket}
        ext8={ext8}
        pdfBytes={pdfBytes}
        selection={modalSelection}
        onClose={handleCloseCropModal}
        onUploaded={handleCropUploaded}
        showToast={showToast}
      />

      <PdfUploadRepairModal
        open={uploadModalOpen}
        caseNo={caseNo}
        resolvedBucket={resolvedBucket}
        objectName={objectName}
        ext8={ext8}
        pdfBase64={pdfBase64}
        envName={currentEnv.name}
        envLevel={envLevel}
        onClose={onCloseUploadModal}
        onUploaded={() => { void refreshLogs(); void loadPdfFromObs(); }}
        showToast={showToast}
      />

      <PdfImageInspectModal
        open={inspectState.open}
        onClose={() => {
          inspectSeqRef.current += 1;
          setInspectState((prev) => ({ ...prev, open: false }));
        }}
        title={inspectState.title}
        subtitle={inspectState.subtitle}
        dataUrl={inspectState.dataUrl}
        bytes={inspectState.bytes}
        pixelWidth={inspectState.pixelWidth}
        pixelHeight={inspectState.pixelHeight}
        pageIndex={inspectState.pageIndex}
        rect={inspectState.rect}
        loading={inspectState.loading}
        error={inspectState.error}
        downloadFileName={inspectState.downloadFileName}
      />
    </div>
  );
};
