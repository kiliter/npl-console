import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAutoSignFillPlan,
  type AutoFillSuggestion,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import {
  computeFitPageScale,
  computeWheelZoomNext,
  PdfImageInspectModal,
  useContainerSize,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { OBS_CONFIRM_PHRASE } from '../../components/Modals/ObsWriteGuard';
import { copyTextToClipboard } from '../../lib/platform';
import { useActiveNav, useAppStore } from '../../store/appStore';
import { createEditorHistory } from './editorHelpers';
import type { EditorHistoryState, SelectedTargetNativeImg } from './types';
import { EditorFlowOverlay, type EditorFlowOverlayHandle } from './EditorFlowOverlay';
import { EditorSharedPane } from './EditorSharedPane';
import { EditorSourcePane } from './EditorSourcePane';
import { EditorTargetPane } from './EditorTargetPane';
import { EditorToolbar } from './EditorToolbar';
import { EditorUploadModal } from './EditorUploadModal';
import { useEditorDocuments } from './useEditorDocuments';
import { useEditorExportUpload } from './useEditorExportUpload';
import { useEditorImageInspect } from './useEditorImageInspect';
import { useEditorOverlayOps } from './useEditorOverlayOps';
import { useOverlayDragAndKeys } from './useOverlayDragAndKeys';
import { useSyncScroll } from './useSyncScroll';

export const PdfEditorPage: React.FC = () => {
  const activeNav = useActiveNav();
  const isEditorActive = activeNav === 'editor';
  const {
    settings,
    currentEnv,
    envLevel,
    editorSeedPair,
    clearEditorSeedPair,
    setRepairDirty,
    refreshLogs,
    showToast,
  } = useAppStore();

  const [oldPage, setOldPage] = useState(1);
  const [newPage, setNewPage] = useState(1);
  const [syncScroll, setSyncScroll] = useState(true);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [history, setHistory] = useState<EditorHistoryState>(() => createEditorHistory());
  const [selectedTargetNativeImg, setSelectedTargetNativeImg] =
    useState<SelectedTargetNativeImg | null>(null);
  const [layoutVersion, setLayoutVersion] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const oldColBodyRef = useRef<HTMLDivElement | null>(null);
  const midColRef = useRef<HTMLDivElement | null>(null);
  const newColBodyRef = useRef<HTMLDivElement | null>(null);
  const oldThumbRailRef = useRef<PdfThumbnailRailHandle | null>(null);
  const newThumbRailRef = useRef<PdfThumbnailRailHandle | null>(null);
  const oldPageLabelRef = useRef<HTMLSpanElement | null>(null);
  const newPageLabelRef = useRef<HTMLSpanElement | null>(null);
  const flowOverlayRef = useRef<EditorFlowOverlayHandle | null>(null);

  const oldPageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const newPageWrapperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const newPaperRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const resetSourceSelectionRef = useRef<() => void>(() => {});
  const resetTargetSelectionRef = useRef<() => void>(() => {});

  const handleResetOldSide = useCallback(() => {
    setOldPage(1);
    resetSourceSelectionRef.current();
    if (oldColBodyRef.current) {
      oldColBodyRef.current.scrollTop = 0;
      oldColBodyRef.current.scrollLeft = 0;
    }
    oldThumbRailRef.current?.setScrollRatio(0);
    oldThumbRailRef.current?.setActivePageDom(0, false);
  }, []);

  const handleResetNewSide = useCallback(() => {
    setNewPage(1);
    setHistory(createEditorHistory());
    setSelectedTargetNativeImg(null);
    resetTargetSelectionRef.current();
    if (newColBodyRef.current) {
      newColBodyRef.current.scrollTop = 0;
      newColBodyRef.current.scrollLeft = 0;
    }
    newThumbRailRef.current?.setScrollRatio(0);
    newThumbRailRef.current?.setActivePageDom(0, false);
  }, []);

  const docs = useEditorDocuments({
    settings,
    editorSeedPair,
    clearEditorSeedPair,
    pageOps: history.present.pageOps,
    oldColBodyRef,
    newColBodyRef,
    onResetOldSide: handleResetOldSide,
    onResetNewSide: handleResetNewSide,
    setNewPage,
    refreshLogs,
    showToast,
  });

  // 双栏统一 Fit-Page 整页适配：扣除左右 padding/滚动条余量(36px)与每页标头+上下留白(76px)，确保默认 100% 完整展示整页
  const oldSize = useContainerSize(
    oldColBodyRef,
    36,
    76,
    `${docs.oldDoc?.docToken ?? 0}-${isEditorActive}`,
  );
  const newSize = useContainerSize(
    newColBodyRef,
    36,
    76,
    `${docs.workingTargetToken}-${isEditorActive}`,
  );
  const sharedInnerWidth =
    oldSize.width > 0 && newSize.width > 0
      ? Math.min(oldSize.width, newSize.width)
      : oldSize.width || newSize.width;
  const sharedInnerHeight =
    oldSize.height > 0 && newSize.height > 0
      ? Math.min(oldSize.height, newSize.height)
      : oldSize.height || newSize.height;
  const sharedPageSizePt = useMemo(() => {
    let maxW = 0;
    let maxH = 0;
    const scan = (pages?: ReadonlyArray<{ widthPt: number; heightPt: number }>) => {
      if (!pages) return;
      for (const p of pages) {
        if (p.widthPt > maxW) maxW = p.widthPt;
        if (p.heightPt > maxH) maxH = p.heightPt;
      }
    };
    scan(docs.oldDoc?.analyzedPages);
    scan(docs.workingTargetPages);
    return {
      width: maxW > 0 ? maxW : 595,
      height: maxH > 0 ? maxH : 842,
    };
  }, [docs.oldDoc?.analyzedPages, docs.workingTargetPages]);
  const sharedFitScale = useMemo(
    () =>
      computeFitPageScale(
        sharedInnerWidth,
        sharedInnerHeight,
        sharedPageSizePt.width,
        sharedPageSizePt.height,
        0.3,
        1.6,
      ),
    [sharedInnerWidth, sharedInnerHeight, sharedPageSizePt.width, sharedPageSizePt.height],
  );

  const exportUpload = useEditorExportUpload({
    newDoc: docs.newDoc,
    defaultBucket: settings.bucket,
    overlays: history.present.overlays,
    pageOps: history.present.pageOps,
    erasedRegions: history.present.erasedRegions,
    setRepairDirty,
    refreshLogs,
    showToast,
  });

  const scheduleFlowUpdate = useCallback(() => {
    flowOverlayRef.current?.scheduleUpdate();
  }, []);

  const handleWheelZoomRaw = useCallback((rawDeltaY: number) => {
    setZoomPercent((prev) => computeWheelZoomNext(prev, rawDeltaY, 60, 200));
  }, []);

  const sync = useSyncScroll({
    syncScroll,
    oldPage,
    newPage,
    oldPageCount: docs.oldDoc?.analyzedPages.length ?? 0,
    newPageCount: docs.workingTargetPages.length,
    layoutKey: `${docs.oldDoc?.docToken ?? 0}:${docs.workingTargetToken}:${sharedFitScale}:${zoomPercent}`,
    oldColBodyRef,
    newColBodyRef,
    oldThumbRailRef,
    newThumbRailRef,
    oldPageWrapperRefs,
    newPageWrapperRefs,
    oldPageLabelRef,
    newPageLabelRef,
    setOldPage,
    setNewPage,
    onFlowUpdate: scheduleFlowUpdate,
    onWheelZoomRaw: handleWheelZoomRaw,
  });

  const {
    scrollToPage,
    stepPage,
    getLivePage,
    finishScrollingActivity,
    alignToActiveSide,
  } = sync;

  const hasOldDoc = Boolean(docs.oldDoc);
  const hasNewDoc = Boolean(docs.newDoc);

  // 切换顶栏「同步」开关：独立双栏容器不卸载，关闭时原地保留位置；重新开启时立即按最近活跃侧比例同步对齐 4 条进度条
  const handleToggleSyncScroll = useCallback(
    (nextSync: boolean) => {
      finishScrollingActivity();
      setSyncScroll(nextSync);
      if (nextSync) {
        alignToActiveSide();
      }
    },
    [finishScrollingActivity, alignToActiveSide],
  );

  const autoFillSuggestions = useMemo<AutoFillSuggestion[]>(() => {
    if (!docs.oldDoc || docs.workingTargetPages.length === 0) return [];
    return buildAutoSignFillPlan(docs.oldDoc.analyzedPages, docs.workingTargetPages);
  }, [docs.oldDoc, docs.workingTargetPages]);

  const ops = useEditorOverlayOps({
    oldDoc: docs.oldDoc,
    newDoc: docs.newDoc,
    workingTargetBytes: docs.workingTargetBytes,
    workingTargetPages: docs.workingTargetPages,
    workingTargetToken: docs.workingTargetToken,
    newPage,
    history,
    setHistory,
    autoFillSuggestions,
    scrollToPage,
    showToast,
  });

  const inspect = useEditorImageInspect({
    oldBytes: docs.oldDoc?.bytes ?? null,
    newBytes: docs.workingTargetBytes,
    showToast,
  });

  // 稳定化组合回调，防止内联函数击穿 React.memo（直接透传的 Hook 回调已通过 useCallback 稳定）
  const { setSelectedSourceImgs, setSelectedOverlayId, setActiveAssetId, setManualCropMode } = ops;
  const { setUploadModalOpen } = exportUpload;
  const { handleInspectPdfImage, handleCopyPdfImageBase64 } = inspect;

  const handleCloseUploadModal = useCallback(
    () => setUploadModalOpen(false),
    [setUploadModalOpen],
  );
  const handlePhrasePasteBlocked = useCallback(
    () => showToast(`为确保写操作安全，请手动输入口令「${OBS_CONFIRM_PHRASE}」`, true),
    [showToast],
  );
  const clearSourceSelection = useCallback(() => setSelectedSourceImgs([]), [setSelectedSourceImgs]);
  const handleToggleManualCrop = useCallback(() => {
    setManualCropMode((v) => !v);
    setSelectedSourceImgs([]);
  }, [setManualCropMode, setSelectedSourceImgs]);
  const handleSelectOldPage = useCallback((p: number) => scrollToPage('old', p), [scrollToPage]);
  const handleSelectNewPage = useCallback((p: number) => scrollToPage('new', p), [scrollToPage]);
  const handleStepOldPage = useCallback((delta: -1 | 1) => stepPage('old', delta), [stepPage]);
  const handleStepNewPage = useCallback((delta: -1 | 1) => stepPage('new', delta), [stepPage]);
  const handleSelectTargetOverlay = useCallback(
    (ovId: string | null, assetId?: string | null) => {
      setSelectedOverlayId(ovId);
      if (assetId !== undefined) setActiveAssetId(assetId);
    },
    [setSelectedOverlayId, setActiveAssetId],
  );
  const handleInspectOldImage = useCallback(
    (pageIndex: number, image: PdfDetectedImage) => void handleInspectPdfImage('old', pageIndex, image),
    [handleInspectPdfImage],
  );
  const handleCopyOldImageBase64 = useCallback(
    (pageIndex: number, image: PdfDetectedImage) => void handleCopyPdfImageBase64('old', pageIndex, image),
    [handleCopyPdfImageBase64],
  );
  const handleInspectNewImage = useCallback(
    (pageIndex: number, image: PdfDetectedImage) => void handleInspectPdfImage('new', pageIndex, image),
    [handleInspectPdfImage],
  );
  const handleCopyNewImageBase64 = useCallback(
    (pageIndex: number, image: PdfDetectedImage) => void handleCopyPdfImageBase64('new', pageIndex, image),
    [handleCopyPdfImageBase64],
  );
  const handleCopyCaseNo = useCallback(
    (caseNo: string) => {
      void copyTextToClipboard(caseNo)
        .then(() => showToast(`已复制单据号：${caseNo}`))
        .catch(() => showToast('复制单据号失败', true));
    },
    [showToast],
  );

  const dragAndKeys = useOverlayDragAndKeys({
    isActive: isEditorActive,
    hasNewDoc,
    modalOpen: exportUpload.uploadModalOpen || inspect.inspectState.open,
    history,
    setHistory,
    selectedOverlayId: ops.selectedOverlayId,
    setSelectedOverlayId,
    selectedTargetNativeImg,
    setSelectedTargetNativeImg,
    setActiveAssetId,
    clearSourceSelection,
    onDeleteOverlay: ops.handleDeleteOverlay,
    onDeleteTargetImage: ops.handleDeleteTargetImage,
    onFlowUpdate: scheduleFlowUpdate,
    newPaperRefs,
    showToast,
  });

  const { handleRotateTargetPage, handleDuplicateTargetPage } = dragAndKeys;
  const handleRotateCurrentNewPage = useCallback(() => {
    finishScrollingActivity();
    handleRotateTargetPage(Math.max(0, getLivePage('new') - 1));
  }, [finishScrollingActivity, handleRotateTargetPage, getLivePage]);

  const handleDuplicateCurrentNewPage = useCallback(() => {
    finishScrollingActivity();
    handleDuplicateTargetPage(Math.max(0, getLivePage('new') - 1));
  }, [finishScrollingActivity, handleDuplicateTargetPage, getLivePage]);

  resetSourceSelectionRef.current = clearSourceSelection;
  resetTargetSelectionRef.current = () => {
    setSelectedOverlayId(null);
    setSelectedTargetNativeImg(null);
  };

  const isDirty =
    history.present.overlays.length > 0 ||
    history.present.pageOps.length > 0 ||
    history.present.erasedRegions.length > 0 ||
    (docs.newDoc?.alignedAddedPages ?? 0) > 0;

  useEffect(() => {
    setRepairDirty(isDirty);
  }, [isDirty, setRepairDirty]);

  const selectedSourceCount =
    docs.oldDoc && !ops.manualCropMode ? ops.selectedSourceImgs.length : 0;

  // 仅在已提交的快照叠层或缩放/文档变更时推进 layoutVersion（拖拽期间由 useOverlayDragAndKeys 直接调用 scheduleFlowUpdate，消除双重整树重渲染）
  useEffect(() => {
    setLayoutVersion((v) => v + 1);
  }, [
    history.present.overlays,
    zoomPercent,
    sharedFitScale,
    docs.oldDoc,
    docs.workingTargetPages,
  ]);

  return (
    <div className="repair-wrap">
      <EditorToolbar
        oldCaseInput={docs.oldCaseInput}
        newCaseInput={docs.newCaseInput}
        loadingOld={docs.loadingOld}
        loadingNew={docs.loadingNew}
        hasOldDoc={hasOldDoc}
        hasNewDoc={hasNewDoc}
        alignResult={docs.alignResult}
        autoFillSuggestions={autoFillSuggestions}
        autoFilling={ops.autoFilling}
        syncScroll={syncScroll}
        zoomPercent={zoomPercent}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        exporting={exportUpload.exporting}
        onChangeOldCase={docs.setOldCaseInput}
        onChangeNewCase={docs.setNewCaseInput}
        onLoadOld={docs.loadOldDoc}
        onLoadNew={docs.loadNewDoc}
        onAutoFill={ops.handleAutoSignFill}
        onToggleSyncScroll={handleToggleSyncScroll}
        onChangeZoom={setZoomPercent}
        onUndo={dragAndKeys.handleUndo}
        onRedo={dragAndKeys.handleRedo}
        onExportLocal={exportUpload.handleExportLocalPdf}
        onOpenUploadModal={exportUpload.openUploadModal}
      />

      <div className="repair-stage" ref={stageRef}>
        <EditorFlowOverlay
          ref={flowOverlayRef}
          stageRef={stageRef}
          oldColBodyRef={oldColBodyRef}
          midColRef={midColRef}
          newColBodyRef={newColBodyRef}
          assets={ops.assets}
          activeAssetId={ops.activeAssetId}
          layoutVersion={layoutVersion}
        />

        <EditorSourcePane
          oldDoc={docs.oldDoc}
          oldPage={oldPage}
          zoomPercent={zoomPercent}
          sharedFitScale={sharedFitScale}
          manualCropMode={ops.manualCropMode}
          extracting={ops.extracting}
          assets={ops.assets}
          activeAssetId={ops.activeAssetId}
          selectedSourceImgs={ops.selectedSourceImgs}
          oldColBodyRef={oldColBodyRef}
          oldThumbRailRef={oldThumbRailRef}
          oldPageWrapperRefs={oldPageWrapperRefs}
          oldPageLabelRef={oldPageLabelRef}
          onColumnScroll={sync.handleOldColumnScroll}
          onThumbScroll={sync.handleOldThumbScroll}
          onSelectPage={handleSelectOldPage}
          onStepPage={handleStepOldPage}
          onToggleManualCrop={handleToggleManualCrop}
          onImportLocalPdf={docs.importOldLocalPdf}
          onClickSourceImage={ops.handleClickSourceImage}
          onClearSelection={clearSourceSelection}
          onExtractSingleImage={ops.handleExtractSingleImage}
          onInspectSourceImage={handleInspectOldImage}
          onCopySourceImageBase64={handleCopyOldImageBase64}
          onSelectActiveAsset={setActiveAssetId}
          onCopyCaseNo={handleCopyCaseNo}
          onPageRendered={scheduleFlowUpdate}
          onWheelZoom={sync.handleWheelZoom}
        />

        <EditorSharedPane
          midColRef={midColRef}
          assets={ops.assets}
          displayedOverlays={dragAndKeys.displayedOverlays}
          activeAssetId={ops.activeAssetId}
          newPage={newPage}
          hasTargetDoc={hasNewDoc}
          selectedSourceCount={selectedSourceCount}
          extracting={ops.extracting}
          onBatchExtractSelected={ops.handleBatchExtractSelected}
          onClearSourceSelection={clearSourceSelection}
          onImportLocalImage={ops.handleImportAssetImage}
          onSelectAsset={ops.handleLocateAsset}
          onLocateAsset={ops.handleLocateAsset}
          onInspectAsset={inspect.handleInspectMaterial}
          onToggleWhiteBg={ops.handleToggleAssetWhiteBg}
          onInsertAssetToTarget={ops.handleInsertAssetToTarget}
          onRemoveAsset={ops.handleRemoveAsset}
          onClearAssets={ops.handleClearAssets}
        />

        <EditorTargetPane
          newDoc={docs.newDoc}
          workingTargetBytes={docs.workingTargetBytes}
          workingTargetPages={docs.workingTargetPages}
          workingTargetToken={docs.workingTargetToken}
          workingPaddedPageIndices={docs.workingPaddedPageIndices}
          newPage={newPage}
          zoomPercent={zoomPercent}
          sharedFitScale={sharedFitScale}
          isDirty={isDirty}
          displayedOverlays={dragAndKeys.displayedOverlays}
          erasedRegions={history.present.erasedRegions}
          assets={ops.assets}
          selectedOverlayId={ops.selectedOverlayId}
          selectedTargetNativeImg={selectedTargetNativeImg}
          newColBodyRef={newColBodyRef}
          newThumbRailRef={newThumbRailRef}
          newPageWrapperRefs={newPageWrapperRefs}
          newPaperRefs={newPaperRefs}
          newPageLabelRef={newPageLabelRef}
          onColumnScroll={sync.handleNewColumnScroll}
          onThumbScroll={sync.handleNewThumbScroll}
          onSelectPage={handleSelectNewPage}
          onStepPage={handleStepNewPage}
          onRotateCurrentPage={handleRotateCurrentNewPage}
          onDuplicateCurrentPage={handleDuplicateCurrentNewPage}
          onImportLocalPdf={docs.importNewLocalPdf}
          onRotatePage={dragAndKeys.handleRotateTargetPage}
          onDuplicatePage={dragAndKeys.handleDuplicateTargetPage}
          onSelectOverlay={handleSelectTargetOverlay}
          onSelectTargetNativeImg={setSelectedTargetNativeImg}
          onStartOverlayDrag={dragAndKeys.startOverlayDrag}
          onInspectOverlay={inspect.handleInspectOverlay}
          onFlipOverlayHorizontal={ops.handleFlipOverlayHorizontal}
          onDuplicateOverlay={ops.handleDuplicateOverlay}
          onToggleOverlayWhiteBg={ops.handleToggleOverlayWhiteBg}
          onDeleteOverlay={ops.handleDeleteOverlay}
          onInspectTargetImage={handleInspectNewImage}
          onCopyTargetImageBase64={handleCopyNewImageBase64}
          onExtractTargetImageToShared={ops.handleExtractTargetImageToShared}
          onDeleteTargetImage={ops.handleDeleteTargetImage}
          onRestoreErasedRegion={ops.handleRestoreErasedRegion}
          onRestorePageErasedRegions={ops.handleRestorePageErasedRegions}
          onCopyCaseNo={handleCopyCaseNo}
          onPageRendered={scheduleFlowUpdate}
          onWheelZoom={sync.handleWheelZoom}
        />
      </div>

      <EditorUploadModal
        open={exportUpload.uploadModalOpen}
        newDoc={docs.newDoc}
        envName={currentEnv.name}
        envLevel={envLevel}
        overlayCount={history.present.overlays.length}
        erasedCount={history.present.erasedRegions.length}
        pageOpsCount={history.present.pageOps.length}
        uploadBucket={exportUpload.uploadBucket}
        uploadObject={exportUpload.uploadObject}
        uploadExt8={exportUpload.uploadExt8}
        uploadTargetsChecked={exportUpload.uploadTargetsChecked}
        backupResult={exportUpload.backupResult}
        backingUp={exportUpload.backingUp}
        uploadBackupChecked={exportUpload.uploadBackupChecked}
        uploadPhrase={exportUpload.uploadPhrase}
        uploadingObs={exportUpload.uploadingObs}
        uploadError={exportUpload.uploadError}
        preparingUpload={exportUpload.preparingUpload}
        optimizeInfo={exportUpload.optimizeInfo}
        prepareError={exportUpload.prepareError}
        onRetryPrepare={exportUpload.retryPrepareUpload}
        onChangeBucket={exportUpload.setUploadBucket}
        onChangeObject={exportUpload.setUploadObject}
        onChangeExt8={exportUpload.setUploadExt8}
        onChangeTargetsChecked={exportUpload.setUploadTargetsChecked}
        onBackupOriginal={exportUpload.handleBackupOriginal}
        onChangeBackupChecked={exportUpload.setUploadBackupChecked}
        onChangePhrase={exportUpload.setUploadPhrase}
        onPhrasePasteBlocked={handlePhrasePasteBlocked}
        onClose={handleCloseUploadModal}
        onConfirmUpload={exportUpload.handleConfirmUploadObs}
      />

      <PdfImageInspectModal
        open={inspect.inspectState.open}
        onClose={inspect.handleCloseInspect}
        title={inspect.inspectState.title}
        subtitle={inspect.inspectState.subtitle}
        dataUrl={inspect.inspectState.dataUrl}
        bytes={inspect.inspectState.bytes}
        mimeType={inspect.inspectState.mimeType}
        pixelWidth={inspect.inspectState.pixelWidth}
        pixelHeight={inspect.inspectState.pixelHeight}
        byteSize={inspect.inspectState.byteSize}
        pageIndex={inspect.inspectState.pageIndex}
        rect={inspect.inspectState.rect}
        md5={inspect.inspectState.md5}
        loading={inspect.inspectState.loading}
        error={inspect.inspectState.error}
      />
    </div>
  );
};
