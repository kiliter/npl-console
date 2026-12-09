import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, Tag, Tooltip, Typography } from 'antd';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  FileUp,
  Scissors,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import type { CropRectNormalized, PdfDetectedImage } from '../../lib/pdfEngine';
import {
  PdfThumbnailRail,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { clamp } from './editorHelpers';
import { EditorSourcePageItem } from './EditorSourcePageItem';
import type { CropDraftState, LoadedPdfDoc, SelectedSourceImg, SharedMaterial } from './types';

const EMPTY_ANCHORS: SharedMaterial[] = [];

export interface EditorSourceHeaderProps {
  oldDoc: LoadedPdfDoc | null;
  oldPage: number; // 1-based
  manualCropMode: boolean;
  oldThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  oldPageLabelRef?: React.RefObject<HTMLSpanElement | null>;
  onThumbScroll: (ratio: number) => void;
  onSelectPage: (pageNumber: number) => void; // 1-based
  onStepPage?: (delta: -1 | 1) => void;
  onToggleManualCrop: () => void;
  onImportLocalPdf: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onCopyCaseNo: (caseNo: string) => void;
}

/**
 * 老单顶部栏头 + 横向缩略图导航进度条：
 * - 独立 React.memo 隔离；
 * - 页码文本节点绑定 `oldPageLabelRef`，连续滚动期由 rAF 直接更新 DOM 文本（0 次 React setState）。
 */
export const EditorSourceHeader: React.FC<EditorSourceHeaderProps> = React.memo(
  ({
    oldDoc,
    oldPage,
    manualCropMode,
    oldThumbRailRef,
    oldPageLabelRef,
    onThumbScroll,
    onSelectPage,
    onStepPage,
    onToggleManualCrop,
    onImportLocalPdf,
    onCopyCaseNo,
  }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const { showContextMenu } = useContextMenu();

    const pageImageCounts = useMemo<Record<number, number>>(() => {
      const map: Record<number, number> = {};
      oldDoc?.analyzedPages.forEach((p) => {
        map[p.pageIndex] = p.images.length;
      });
      return map;
    }, [oldDoc]);

    const handleThumbSelectPage = useCallback(
      (pageIdx: number) => onSelectPage(pageIdx + 1),
      [onSelectPage],
    );

    const handleThumbContextMenu = useCallback(
      (pageIdx: number, e: React.MouseEvent) => {
        if (!oldDoc) return;
        showContextMenu(e, [
          {
            type: 'header',
            label: `来源老单 · 第 ${pageIdx + 1} 页 (${pageImageCounts[pageIdx] ?? 0} 图)`,
          },
          {
            key: 'jump',
            label: `跳转到第 ${pageIdx + 1} 页`,
            onClick: () => onSelectPage(pageIdx + 1),
          },
          {
            key: 'crop',
            label: manualCropMode ? '退出手动框选模式' : '开启手动框选区域',
            icon: <Crop size={13} />,
            onClick: onToggleManualCrop,
          },
          { type: 'divider' },
          {
            key: 'copy-case',
            label: `复制老单据号 (${oldDoc.caseNo})`,
            icon: <Copy size={13} />,
            onClick: () => onCopyCaseNo(oldDoc.caseNo),
          },
        ]);
      },
      [
        manualCropMode,
        oldDoc,
        onCopyCaseNo,
        onSelectPage,
        onToggleManualCrop,
        pageImageCounts,
        showContextMenu,
      ],
    );

    const totalPages = oldDoc?.analyzedPages.length ?? 0;

    return (
      <>
        {/* 严格单行防遮挡栏头（不折行、单据号可点击复制） */}
        <div
          className="repair-col-hd"
          style={{ flexWrap: 'nowrap', minWidth: 0, gap: 6, overflow: 'hidden', padding: '0 10px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
            <Tag
              color="blue"
              style={{ margin: 0, fontWeight: 800, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              老单
            </Tag>
            {oldDoc ? (
              <>
                <Tooltip title={`点击复制单据号：${oldDoc.caseNo}`}>
                  <Tag
                    color="success"
                    className="mono"
                    onClick={() => onCopyCaseNo(oldDoc.caseNo)}
                    style={{
                      margin: 0,
                      maxWidth: 132,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                    }}
                  >
                    {oldDoc.caseNo}
                  </Tag>
                </Tooltip>
                {(oldDoc.alignedAddedPages ?? 0) > 0 && (
                  <Tooltip title={`签字页已自动补齐 ${oldDoc.alignedAddedPages} 页`}>
                    <Tag
                      color="processing"
                      style={{ margin: 0, fontSize: 10.5, flexShrink: 0, whiteSpace: 'nowrap' }}
                    >
                      补+{oldDoc.alignedAddedPages}
                    </Tag>
                  </Tooltip>
                )}
              </>
            ) : (
              <span style={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' }}>未载入</span>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            {oldDoc ? (
              <>
                <Tooltip
                  title={
                    manualCropMode
                      ? '退出手动框选，切回内嵌图片点击/多选'
                      : '手动拖拽框选任意区域提取'
                  }
                >
                  <Button
                    size="small"
                    type={manualCropMode ? 'primary' : 'default'}
                    icon={<Crop size={12} />}
                    style={{ paddingInline: 6, fontSize: 11 }}
                    onClick={onToggleManualCrop}
                  >
                    框选
                  </Button>
                </Tooltip>
                <Button
                  size="small"
                  disabled={oldPage <= 1}
                  icon={<ChevronLeft size={12} />}
                  onClick={() =>
                    onStepPage ? onStepPage(-1) : onSelectPage(Math.max(1, oldPage - 1))
                  }
                />
                <Tag className="mono" style={{ margin: 0, paddingInline: 5, fontSize: 11 }}>
                  <span ref={oldPageLabelRef}>{`${oldPage}/${totalPages}`}</span>
                </Tag>
                <Button
                  size="small"
                  disabled={oldPage >= totalPages}
                  icon={<ChevronRight size={12} />}
                  onClick={() =>
                    onStepPage ? onStepPage(1) : onSelectPage(Math.min(totalPages, oldPage + 1))
                  }
                />
              </>
            ) : null}
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              style={{ display: 'none' }}
              onChange={onImportLocalPdf}
            />
            <Tooltip title="从本地导入老单据 PDF">
              <Button
                size="small"
                icon={<FileUp size={12} />}
                style={{ paddingInline: 6, fontSize: 11 }}
                onClick={() => fileInputRef.current?.click()}
              >
                本地
              </Button>
            </Tooltip>
          </div>
        </div>

        {oldDoc && oldDoc.analyzedPages.length > 0 && (
          <PdfThumbnailRail
            ref={oldThumbRailRef}
            bytes={oldDoc.bytes}
            pages={oldDoc.analyzedPages}
            activePageIndex={oldPage - 1}
            orientation="horizontal"
            autoScrollActive={false}
            docToken={oldDoc.docToken}
            badgeCounts={pageImageCounts}
            badgeColor="#2563eb"
            paddedPageIndices={oldDoc.paddedPageIndices}
            onSelectPage={handleThumbSelectPage}
            onPageContextMenu={handleThumbContextMenu}
            onScroll={onThumbScroll}
          />
        )}
      </>
    );
  },
);

EditorSourceHeader.displayName = 'EditorSourceHeader';

export interface EditorSourcePaneProps {
  oldDoc: LoadedPdfDoc | null;
  oldPage: number; // 1-based
  zoomPercent: number;
  sharedFitScale: number;
  manualCropMode: boolean;
  extracting: boolean;
  assets: SharedMaterial[];
  activeAssetId: string | null;
  selectedSourceImgs: SelectedSourceImg[];
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  oldThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  oldPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  /** 栏头页码 DOM 节点 ref（供滚动 rAF 零开销直写页码文本） */
  oldPageLabelRef?: React.RefObject<HTMLSpanElement | null>;
  onColumnScroll: () => void;
  onThumbScroll: (ratio: number) => void;
  onSelectPage: (pageNumber: number) => void; // 1-based
  onStepPage?: (delta: -1 | 1) => void;
  onToggleManualCrop: () => void;
  onImportLocalPdf: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClickSourceImage: (pageIndex: number, image: PdfDetectedImage, multiKey: boolean) => void;
  onClearSelection: () => void;
  onExtractSingleImage: (
    pageIndex: number,
    rect: CropRectNormalized,
    label: string,
    options: { removeWhiteBg: boolean; autoInsert: boolean; sourceKey?: string },
  ) => void;
  onInspectSourceImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onCopySourceImageBase64: (pageIndex: number, image: PdfDetectedImage) => void;
  onSelectActiveAsset: (assetId: string) => void;
  onCopyCaseNo: (caseNo: string) => void;
  onPageRendered: () => void;
  onWheelZoom: (deltaY: number) => void;
}

export const EditorSourcePane: React.FC<EditorSourcePaneProps> = React.memo(
  ({
    oldDoc,
    oldPage,
    zoomPercent,
    sharedFitScale,
    manualCropMode,
    extracting,
    assets,
    activeAssetId,
    selectedSourceImgs,
    oldColBodyRef,
    oldThumbRailRef,
    oldPageWrapperRefs,
    oldPageLabelRef,
    onColumnScroll,
    onThumbScroll,
    onSelectPage,
    onStepPage,
    onToggleManualCrop,
    onImportLocalPdf,
    onClickSourceImage,
    onClearSelection,
    onExtractSingleImage,
    onInspectSourceImage,
    onCopySourceImageBase64,
    onSelectActiveAsset,
    onCopyCaseNo,
    onPageRendered,
    onWheelZoom,
  }) => {
    const emptyFileInputRef = useRef<HTMLInputElement | null>(null);
    const paperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
    const [cropDraft, setCropDraft] = useState<CropDraftState | null>(null);
    const cropDraftRef = useRef<CropDraftState | null>(null);
    const cropMoveRafRef = useRef<number | null>(null);
    const pendingCropPtrRef = useRef<{
      pageIndex: number;
      clientX: number;
      clientY: number;
    } | null>(null);
    const assetsLenRef = useRef(assets.length);
    assetsLenRef.current = assets.length;

    useEffect(() => {
      return () => {
        if (cropMoveRafRef.current !== null) {
          cancelAnimationFrame(cropMoveRafRef.current);
        }
      };
    }, []);

    useEffect(() => {
      if (!manualCropMode && cropDraftRef.current) {
        cropDraftRef.current = null;
        setCropDraft(null);
      }
    }, [manualCropMode]);

    useEffect(() => {
      const el = oldColBodyRef.current;
      if (!el) return;
      const handleWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        onWheelZoom(e.deltaY);
      };
      el.addEventListener('wheel', handleWheel, { passive: false });
      return () => el.removeEventListener('wheel', handleWheel);
    }, [oldColBodyRef, onWheelZoom]);

    const selectedIndexMap = useMemo(() => {
      const map = new Map<string, number>();
      selectedSourceImgs.forEach((item, idx) => {
        map.set(item.image.id, idx + 1);
      });
      return map;
    }, [selectedSourceImgs]);

    const paddedSet = useMemo(
      () => new Set<number>(oldDoc?.paddedPageIndices ?? []),
      [oldDoc?.paddedPageIndices],
    );

    // 按页预分组已提取锚点，避免在 .map() 内 .filter() 产生新数组击穿 EditorSourcePageItem 的 React.memo
    const anchorsByPage = useMemo(() => {
      const map = new Map<number, SharedMaterial[]>();
      for (const a of assets) {
        if (a.sourcePageIndex === undefined || !a.sourceRect) continue;
        const list = map.get(a.sourcePageIndex);
        if (list) list.push(a);
        else map.set(a.sourcePageIndex, [a]);
      }
      return map;
    }, [assets]);

    const setWrapperRef = useCallback(
      (pageIndex: number, el: HTMLDivElement | null) => {
        if (el) oldPageWrapperRefs.current.set(pageIndex, el);
        else oldPageWrapperRefs.current.delete(pageIndex);
      },
      [oldPageWrapperRefs],
    );

    const setPaperRef = useCallback((pageIndex: number, el: HTMLDivElement | null) => {
      if (el) paperRefs.current.set(pageIndex, el);
      else paperRefs.current.delete(pageIndex);
    }, []);

    const getNormPointFromCoords = useCallback(
      (pageIndex: number, clientX: number, clientY: number) => {
        const container = paperRefs.current.get(pageIndex);
        if (!container) return null;
        const rect = container.getBoundingClientRect();
        return {
          x: clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
          y: clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1),
        };
      },
      [],
    );

    const handlePointerDown = useCallback(
      (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
        if (!manualCropMode || !oldDoc || extracting || e.button !== 0) return;
        const pt = getNormPointFromCoords(pageIndex, e.clientX, e.clientY);
        if (!pt) return;
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // ignore if capture unsupported
        }
        onClearSelection();
        const next: CropDraftState = {
          pageIndex,
          startX: pt.x,
          startY: pt.y,
          currX: pt.x,
          currY: pt.y,
        };
        cropDraftRef.current = next;
        setCropDraft(next);
      },
      [manualCropMode, oldDoc, extracting, getNormPointFromCoords, onClearSelection],
    );

    const handlePointerMove = useCallback(
      (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
        const prev = cropDraftRef.current;
        if (!prev || prev.pageIndex !== pageIndex) return;
        pendingCropPtrRef.current = { pageIndex, clientX: e.clientX, clientY: e.clientY };
        if (cropMoveRafRef.current !== null) return;
        cropMoveRafRef.current = requestAnimationFrame(() => {
          cropMoveRafRef.current = null;
          const pending = pendingCropPtrRef.current;
          const cur = cropDraftRef.current;
          if (!pending || !cur || cur.pageIndex !== pending.pageIndex) return;
          const pt = getNormPointFromCoords(pending.pageIndex, pending.clientX, pending.clientY);
          if (!pt) return;
          const next: CropDraftState = { ...cur, currX: pt.x, currY: pt.y };
          cropDraftRef.current = next;
          setCropDraft(next);
        });
      },
      [getNormPointFromCoords],
    );

    const handlePointerUp = useCallback(
      (pageIndex: number) => {
        if (cropMoveRafRef.current !== null) {
          cancelAnimationFrame(cropMoveRafRef.current);
          cropMoveRafRef.current = null;
        }
        const pending = pendingCropPtrRef.current;
        pendingCropPtrRef.current = null;
        let draft = cropDraftRef.current;
        if (draft && pending && draft.pageIndex === pending.pageIndex) {
          const pt = getNormPointFromCoords(pending.pageIndex, pending.clientX, pending.clientY);
          if (pt) {
            draft = { ...draft, currX: pt.x, currY: pt.y };
          }
        }
        cropDraftRef.current = null;
        setCropDraft(null);
        if (!draft || draft.pageIndex !== pageIndex || !oldDoc) {
          return;
        }
        const x = Math.min(draft.startX, draft.currX);
        const y = Math.min(draft.startY, draft.currY);
        const width = Math.abs(draft.currX - draft.startX);
        const height = Math.abs(draft.currY - draft.startY);
        if (width < 0.025 || height < 0.02) return;

        onExtractSingleImage(
          pageIndex,
          { x, y, width, height },
          `老单 P${pageIndex + 1} 框选 #${assetsLenRef.current + 1}`,
          { removeWhiteBg: false, autoInsert: true },
        );
      },
      [getNormPointFromCoords, oldDoc, onExtractSingleImage],
    );

    // 兜底监听 window pointerup / pointercancel，防止拖出纸张边界松手后选框永久卡死
    useEffect(() => {
      if (!cropDraft) return;
      const onGlobalEnd = () => {
        const cur = cropDraftRef.current;
        if (cur) handlePointerUp(cur.pageIndex);
      };
      window.addEventListener('pointerup', onGlobalEnd);
      window.addEventListener('pointercancel', onGlobalEnd);
      return () => {
        window.removeEventListener('pointerup', onGlobalEnd);
        window.removeEventListener('pointercancel', onGlobalEnd);
      };
    }, [cropDraft, handlePointerUp]);

    const scale = zoomPercent / 100;
    const pageZoomScale = sharedFitScale * scale;
    const totalPages = oldDoc?.analyzedPages.length ?? 0;

    return (
      <div className="repair-col">
        <EditorSourceHeader
          oldDoc={oldDoc}
          oldPage={oldPage}
          manualCropMode={manualCropMode}
          oldThumbRailRef={oldThumbRailRef}
          oldPageLabelRef={oldPageLabelRef}
          onThumbScroll={onThumbScroll}
          onSelectPage={onSelectPage}
          onStepPage={onStepPage}
          onToggleManualCrop={onToggleManualCrop}
          onImportLocalPdf={onImportLocalPdf}
          onCopyCaseNo={onCopyCaseNo}
        />

        <div
          className="repair-col-body"
          ref={oldColBodyRef}
          onScroll={onColumnScroll}
          style={{ gap: 14, padding: 14, paddingBottom: 32, alignItems: 'flex-start' }}
        >
          {oldDoc ? (
            oldDoc.analyzedPages.map((page) => (
              <EditorSourcePageItem
                key={`${oldDoc.docToken}-${page.pageIndex}`}
                pdfBytes={oldDoc.bytes}
                docToken={oldDoc.docToken}
                page={page}
                totalPages={totalPages}
                activePage={oldPage}
                zoomScale={pageZoomScale}
                isPadded={paddedSet.has(page.pageIndex)}
                manualCropMode={manualCropMode}
                extracting={extracting}
                pageAnchors={anchorsByPage.get(page.pageIndex) ?? EMPTY_ANCHORS}
                activeAssetId={activeAssetId}
                selectedIndexMap={selectedIndexMap}
                selectedCount={selectedSourceImgs.length}
                pageDraft={cropDraft && cropDraft.pageIndex === page.pageIndex ? cropDraft : null}
                scrollRootRef={oldColBodyRef}
                setWrapperRef={setWrapperRef}
                setPaperRef={setPaperRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onClickSourceImage={onClickSourceImage}
                onClearSelection={onClearSelection}
                onExtractSingleImage={onExtractSingleImage}
                onInspectSourceImage={onInspectSourceImage}
                onCopySourceImageBase64={onCopySourceImageBase64}
                onSelectActiveAsset={onSelectActiveAsset}
                onToggleManualCrop={onToggleManualCrop}
                onPageRendered={onPageRendered}
              />
            ))
          ) : (
            <Card
              className="v4-card"
              style={{ maxWidth: 320, margin: '44px auto 0', textAlign: 'center' }}
              styles={{
                body: {
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                  padding: 22,
                },
              }}
            >
              <input
                ref={emptyFileInputRef}
                type="file"
                accept="application/pdf"
                style={{ display: 'none' }}
                onChange={onImportLocalPdf}
              />
              <div className="tc-ico">
                <Scissors size={18} />
              </div>
              <div style={{ fontWeight: 800, fontSize: 13.5 }}>载入来源老单据 PDF</div>
              <Typography.Text type="secondary" style={{ fontSize: 11.5, lineHeight: 1.55 }}>
                点击内嵌图可放大查看 Base64 或一键提取补入右侧，按住 Ctrl/⌘ 支持连续多选。
              </Typography.Text>
              <Button
                type="primary"
                size="small"
                icon={<FileUp size={13} />}
                onClick={() => emptyFileInputRef.current?.click()}
              >
                导入本地老单 PDF
              </Button>
            </Card>
          )}
        </div>
      </div>
    );
  },
);

EditorSourcePane.displayName = 'EditorSourcePane';
