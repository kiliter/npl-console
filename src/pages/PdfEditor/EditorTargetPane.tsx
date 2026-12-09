import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { Button, Card, Tag, Tooltip, Typography } from 'antd';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  FileUp,
  Layers,
  RotateCw,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import type { PdfAnalyzedPage, PdfDetectedImage } from '../../lib/pdfEngine';
import {
  PdfThumbnailRail,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { EditorTargetPageItem } from './EditorTargetPageItem';
import type {
  EditorErasedRegion,
  EditorOverlay,
  LoadedPdfDoc,
  SelectedTargetNativeImg,
  SharedMaterial,
} from './types';

const EMPTY_OVERLAYS: EditorOverlay[] = [];
const EMPTY_ERASED: EditorErasedRegion[] = [];

export interface EditorTargetHeaderProps {
  newDoc: LoadedPdfDoc | null;
  workingTargetBytes: Uint8Array | null;
  workingTargetPages: PdfAnalyzedPage[];
  workingTargetToken: number;
  workingPaddedPageIndices?: number[];
  newPage: number; // 1-based
  isDirty: boolean;
  displayedOverlays: EditorOverlay[];
  erasedRegions: EditorErasedRegion[];
  newThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  newPageLabelRef?: React.RefObject<HTMLSpanElement | null>;
  onThumbScroll: (ratio: number) => void;
  onSelectPage: (pageNumber: number) => void; // 1-based
  onStepPage?: (delta: -1 | 1) => void;
  onRotateCurrentPage?: () => void;
  onDuplicateCurrentPage?: () => void;
  onImportLocalPdf: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRotatePage: (pageIndex: number) => void;
  onDuplicatePage: (pageIndex: number) => void;
  onCopyCaseNo: (caseNo: string) => void;
}

/**
 * 新单顶部栏头 + 横向缩略图导航进度条：
 * - 独立 React.memo 隔离；
 * - 页码文本节点绑定 `newPageLabelRef`，连续滚动期由 rAF 直接更新 DOM 文本（0 次 React setState）。
 */
export const EditorTargetHeader: React.FC<EditorTargetHeaderProps> = React.memo(
  ({
    newDoc,
    workingTargetBytes,
    workingTargetPages,
    workingTargetToken,
    workingPaddedPageIndices,
    newPage,
    isDirty,
    displayedOverlays,
    erasedRegions,
    newThumbRailRef,
    newPageLabelRef,
    onThumbScroll,
    onSelectPage,
    onStepPage,
    onRotateCurrentPage,
    onDuplicateCurrentPage,
    onImportLocalPdf,
    onRotatePage,
    onDuplicatePage,
    onCopyCaseNo,
  }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const { showContextMenu } = useContextMenu();

    const overlayCounts = useMemo<Record<number, number>>(() => {
      const map: Record<number, number> = {};
      for (const ov of displayedOverlays) {
        map[ov.pageIndex] = (map[ov.pageIndex] ?? 0) + 1;
      }
      return map;
    }, [displayedOverlays]);

    const handleThumbSelectPage = useCallback(
      (pageIdx: number) => onSelectPage(pageIdx + 1),
      [onSelectPage],
    );

    const handleThumbContextMenu = useCallback(
      (pageIdx: number, e: React.MouseEvent) => {
        if (!newDoc) return;
        showContextMenu(e, [
          { type: 'header', label: `目标新单 · 第 ${pageIdx + 1} 页` },
          {
            key: 'jump',
            label: `跳转到第 ${pageIdx + 1} 页`,
            onClick: () => onSelectPage(pageIdx + 1),
          },
          {
            key: 'rotate',
            label: '顺时针旋转此页 90°',
            icon: <RotateCw size={13} />,
            onClick: () => onRotatePage(pageIdx),
          },
          {
            key: 'dup',
            label: '复制此页',
            icon: <CopyPlus size={13} />,
            onClick: () => onDuplicatePage(pageIdx),
          },
          { type: 'divider' },
          {
            key: 'copy-case',
            label: `复制新单据号 (${newDoc.caseNo})`,
            icon: <Copy size={13} />,
            onClick: () => onCopyCaseNo(newDoc.caseNo),
          },
        ]);
      },
      [newDoc, onCopyCaseNo, onDuplicatePage, onRotatePage, onSelectPage, showContextMenu],
    );

    const effectivePaddedIndices = workingPaddedPageIndices ?? newDoc?.paddedPageIndices;
    const totalPages = workingTargetPages.length || newDoc?.meta.pageCount || 1;

    return (
      <>
        {/* 严格单行防遮挡栏头（不折行、单据号可点击复制） */}
        <div
          className="repair-col-hd"
          style={{ flexWrap: 'nowrap', minWidth: 0, gap: 6, overflow: 'hidden', padding: '0 10px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
            <Tag
              color={isDirty ? 'warning' : 'success'}
              style={{ margin: 0, fontWeight: 800, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              新单
            </Tag>
            {newDoc ? (
              <>
                <Tooltip title={`点击复制单据号：${newDoc.caseNo}${isDirty ? '（有未保存修改）' : ''}`}>
                  <Tag
                    color={isDirty ? 'warning' : 'success'}
                    className="mono"
                    onClick={() => onCopyCaseNo(newDoc.caseNo)}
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
                    {newDoc.caseNo}
                  </Tag>
                </Tooltip>
                {(newDoc.alignedAddedPages ?? 0) > 0 && (
                  <Tooltip title={`签字页已自动补齐 ${newDoc.alignedAddedPages} 页`}>
                    <Tag
                      color="warning"
                      style={{ margin: 0, fontSize: 10.5, flexShrink: 0, whiteSpace: 'nowrap' }}
                    >
                      补+{newDoc.alignedAddedPages}
                    </Tag>
                  </Tooltip>
                )}
                {displayedOverlays.length > 0 && (
                  <Tag
                    color="success"
                    className="mono"
                    style={{ margin: 0, fontSize: 10, flexShrink: 0, whiteSpace: 'nowrap' }}
                  >
                    补{displayedOverlays.length}
                  </Tag>
                )}
                {erasedRegions.length > 0 && (
                  <Tag
                    color="error"
                    className="mono"
                    style={{ margin: 0, fontSize: 10, flexShrink: 0, whiteSpace: 'nowrap' }}
                  >
                    删{erasedRegions.length}
                  </Tag>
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
            {newDoc ? (
              <>
                <Tooltip title={`顺时针旋转第 ${newPage} 页 90°`}>
                  <Button
                    size="small"
                    icon={<RotateCw size={12} />}
                    onClick={() =>
                      onRotateCurrentPage ? onRotateCurrentPage() : onRotatePage(newPage - 1)
                    }
                  />
                </Tooltip>
                <Tooltip title={`复制第 ${newPage} 页`}>
                  <Button
                    size="small"
                    icon={<CopyPlus size={12} />}
                    onClick={() =>
                      onDuplicateCurrentPage
                        ? onDuplicateCurrentPage()
                        : onDuplicatePage(newPage - 1)
                    }
                  />
                </Tooltip>
                <Button
                  size="small"
                  disabled={newPage <= 1}
                  icon={<ChevronLeft size={12} />}
                  onClick={() =>
                    onStepPage ? onStepPage(-1) : onSelectPage(Math.max(1, newPage - 1))
                  }
                />
                <Tag className="mono" style={{ margin: 0, paddingInline: 5, fontSize: 11 }}>
                  <span ref={newPageLabelRef}>{`${newPage}/${totalPages}`}</span>
                </Tag>
                <Button
                  size="small"
                  disabled={newPage >= totalPages}
                  icon={<ChevronRight size={12} />}
                  onClick={() =>
                    onStepPage ? onStepPage(1) : onSelectPage(Math.min(totalPages, newPage + 1))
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
            <Tooltip title="从本地导入目标新单据 PDF">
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

        {newDoc && workingTargetBytes && workingTargetPages.length > 0 && (
          <PdfThumbnailRail
            ref={newThumbRailRef}
            bytes={workingTargetBytes}
            pages={workingTargetPages}
            activePageIndex={newPage - 1}
            orientation="horizontal"
            autoScrollActive={false}
            docToken={workingTargetToken}
            badgeCounts={overlayCounts}
            badgeColor="#059669"
            paddedPageIndices={effectivePaddedIndices}
            onSelectPage={handleThumbSelectPage}
            onPageContextMenu={handleThumbContextMenu}
            onScroll={onThumbScroll}
          />
        )}
      </>
    );
  },
);

EditorTargetHeader.displayName = 'EditorTargetHeader';

export interface EditorTargetPaneProps {
  newDoc: LoadedPdfDoc | null;
  workingTargetBytes: Uint8Array | null;
  workingTargetPages: PdfAnalyzedPage[];
  workingTargetToken: number;
  workingPaddedPageIndices?: number[];
  newPage: number; // 1-based
  zoomPercent: number;
  sharedFitScale: number;
  isDirty: boolean;
  displayedOverlays: EditorOverlay[];
  erasedRegions: EditorErasedRegion[];
  assets: SharedMaterial[];
  selectedOverlayId: string | null;
  selectedTargetNativeImg: SelectedTargetNativeImg | null;
  newColBodyRef: React.RefObject<HTMLDivElement | null>;
  newThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  newPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  newPaperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  /** 栏头页码 DOM 节点 ref（供滚动 rAF 零开销直写页码文本） */
  newPageLabelRef?: React.RefObject<HTMLSpanElement | null>;
  onColumnScroll: () => void;
  onThumbScroll: (ratio: number) => void;
  onSelectPage: (pageNumber: number) => void; // 1-based
  onStepPage?: (delta: -1 | 1) => void;
  onRotateCurrentPage?: () => void;
  onDuplicateCurrentPage?: () => void;
  onImportLocalPdf: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRotatePage: (pageIndex: number) => void;
  onDuplicatePage: (pageIndex: number) => void;
  onSelectOverlay: (overlayId: string | null, assetId?: string | null) => void;
  onSelectTargetNativeImg: (sel: SelectedTargetNativeImg | null) => void;
  onStartOverlayDrag: (
    e: React.PointerEvent,
    overlay: EditorOverlay,
    mode: 'move' | 'resize',
  ) => void;
  onInspectOverlay: (overlay: EditorOverlay) => void;
  onFlipOverlayHorizontal: (overlayId: string) => void;
  onDuplicateOverlay: (overlayId: string) => void;
  onToggleOverlayWhiteBg: (overlay: EditorOverlay) => void;
  onDeleteOverlay: (overlayId: string) => void;
  onInspectTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onCopyTargetImageBase64: (pageIndex: number, image: PdfDetectedImage) => void;
  onExtractTargetImageToShared: (pageIndex: number, image: PdfDetectedImage) => void;
  onDeleteTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onRestoreErasedRegion: (regionId: string) => void;
  onRestorePageErasedRegions: (pageIndex: number) => void;
  onCopyCaseNo: (caseNo: string) => void;
  onPageRendered: () => void;
  onWheelZoom: (deltaY: number) => void;
}

export const EditorTargetPane: React.FC<EditorTargetPaneProps> = React.memo(
  ({
    newDoc,
    workingTargetBytes,
    workingTargetPages,
    workingTargetToken,
    workingPaddedPageIndices,
    newPage,
    zoomPercent,
    sharedFitScale,
    isDirty,
    displayedOverlays,
    erasedRegions,
    assets,
    selectedOverlayId,
    selectedTargetNativeImg,
    newColBodyRef,
    newThumbRailRef,
    newPageWrapperRefs,
    newPaperRefs,
    newPageLabelRef,
    onColumnScroll,
    onThumbScroll,
    onSelectPage,
    onStepPage,
    onRotateCurrentPage,
    onDuplicateCurrentPage,
    onImportLocalPdf,
    onRotatePage,
    onDuplicatePage,
    onSelectOverlay,
    onSelectTargetNativeImg,
    onStartOverlayDrag,
    onInspectOverlay,
    onFlipOverlayHorizontal,
    onDuplicateOverlay,
    onToggleOverlayWhiteBg,
    onDeleteOverlay,
    onInspectTargetImage,
    onCopyTargetImageBase64,
    onExtractTargetImageToShared,
    onDeleteTargetImage,
    onRestoreErasedRegion,
    onRestorePageErasedRegions,
    onCopyCaseNo,
    onPageRendered,
    onWheelZoom,
  }) => {
    const emptyFileInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
      const el = newColBodyRef.current;
      if (!el) return;
      const handleWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        onWheelZoom(e.deltaY);
      };
      el.addEventListener('wheel', handleWheel, { passive: false });
      return () => el.removeEventListener('wheel', handleWheel);
    }, [newColBodyRef, onWheelZoom]);

    const assetMap = useMemo(() => {
      const map = new Map<string, SharedMaterial>();
      for (const a of assets) map.set(a.id, a);
      return map;
    }, [assets]);

    const effectivePaddedIndices = workingPaddedPageIndices ?? newDoc?.paddedPageIndices;
    const paddedSet = useMemo(
      () => new Set<number>(effectivePaddedIndices ?? []),
      [effectivePaddedIndices],
    );

    // 按页预分组叠加层与擦除区，防止 .filter() 生成新引用击穿 EditorTargetPageItem 的 React.memo
    const overlaysByPage = useMemo(() => {
      const map = new Map<number, EditorOverlay[]>();
      for (const ov of displayedOverlays) {
        const list = map.get(ov.pageIndex);
        if (list) list.push(ov);
        else map.set(ov.pageIndex, [ov]);
      }
      return map;
    }, [displayedOverlays]);

    const erasedByPage = useMemo(() => {
      const map = new Map<number, EditorErasedRegion[]>();
      for (const r of erasedRegions) {
        const list = map.get(r.pageIndex);
        if (list) list.push(r);
        else map.set(r.pageIndex, [r]);
      }
      return map;
    }, [erasedRegions]);

    const setWrapperRef = useCallback(
      (pageIndex: number, el: HTMLDivElement | null) => {
        if (el) newPageWrapperRefs.current.set(pageIndex, el);
        else newPageWrapperRefs.current.delete(pageIndex);
      },
      [newPageWrapperRefs],
    );

    const setPaperRef = useCallback(
      (pageIndex: number, el: HTMLDivElement | null) => {
        if (el) newPaperRefs.current.set(pageIndex, el);
        else newPaperRefs.current.delete(pageIndex);
      },
      [newPaperRefs],
    );

    const scale = zoomPercent / 100;
    const pageZoomScale = sharedFitScale * scale;
    const totalPages = workingTargetPages.length || newDoc?.meta.pageCount || 1;

    return (
      <div className="repair-col">
        <EditorTargetHeader
          newDoc={newDoc}
          workingTargetBytes={workingTargetBytes}
          workingTargetPages={workingTargetPages}
          workingTargetToken={workingTargetToken}
          workingPaddedPageIndices={workingPaddedPageIndices}
          newPage={newPage}
          isDirty={isDirty}
          displayedOverlays={displayedOverlays}
          erasedRegions={erasedRegions}
          newThumbRailRef={newThumbRailRef}
          newPageLabelRef={newPageLabelRef}
          onThumbScroll={onThumbScroll}
          onSelectPage={onSelectPage}
          onStepPage={onStepPage}
          onRotateCurrentPage={onRotateCurrentPage}
          onDuplicateCurrentPage={onDuplicateCurrentPage}
          onImportLocalPdf={onImportLocalPdf}
          onRotatePage={onRotatePage}
          onDuplicatePage={onDuplicatePage}
          onCopyCaseNo={onCopyCaseNo}
        />

        <div
          className="repair-col-body"
          ref={newColBodyRef}
          onScroll={onColumnScroll}
          style={{ gap: 14, padding: 14, paddingBottom: 32, alignItems: 'flex-start' }}
        >
          {newDoc && workingTargetBytes && workingTargetPages.length > 0 ? (
            workingTargetPages.map((page) => (
              <EditorTargetPageItem
                key={`${workingTargetToken}-${page.pageIndex}`}
                pdfBytes={workingTargetBytes}
                docToken={workingTargetToken}
                page={page}
                totalPages={totalPages}
                activePage={newPage}
                zoomScale={pageZoomScale}
                isPadded={paddedSet.has(page.pageIndex)}
                pageOverlays={overlaysByPage.get(page.pageIndex) ?? EMPTY_OVERLAYS}
                pageErasedRegions={erasedByPage.get(page.pageIndex) ?? EMPTY_ERASED}
                assetMap={assetMap}
                selectedOverlayId={selectedOverlayId}
                selectedTargetNativeImg={selectedTargetNativeImg}
                scrollRootRef={newColBodyRef}
                setWrapperRef={setWrapperRef}
                setPaperRef={setPaperRef}
                onRotatePage={onRotatePage}
                onDuplicatePage={onDuplicatePage}
                onSelectOverlay={onSelectOverlay}
                onSelectTargetNativeImg={onSelectTargetNativeImg}
                onStartOverlayDrag={onStartOverlayDrag}
                onInspectOverlay={onInspectOverlay}
                onFlipOverlayHorizontal={onFlipOverlayHorizontal}
                onDuplicateOverlay={onDuplicateOverlay}
                onToggleOverlayWhiteBg={onToggleOverlayWhiteBg}
                onDeleteOverlay={onDeleteOverlay}
                onInspectTargetImage={onInspectTargetImage}
                onCopyTargetImageBase64={onCopyTargetImageBase64}
                onExtractTargetImageToShared={onExtractTargetImageToShared}
                onDeleteTargetImage={onDeleteTargetImage}
                onRestoreErasedRegion={onRestoreErasedRegion}
                onRestorePageErasedRegions={onRestorePageErasedRegions}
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
                <Layers size={18} />
              </div>
              <div style={{ fontWeight: 800, fontSize: 13.5 }}>载入目标新单据 PDF</div>
              <Typography.Text type="secondary" style={{ fontSize: 11.5, lineHeight: 1.55 }}>
                支持签字页自动对齐、双栏全轴同步滚动、补入图拖拽缩放/右键菜单及任意图片放大查 Base64。
              </Typography.Text>
              <Button
                type="primary"
                size="small"
                icon={<FileUp size={13} />}
                onClick={() => emptyFileInputRef.current?.click()}
              >
                导入本地新单 PDF
              </Button>
            </Card>
          )}
        </div>
      </div>
    );
  },
);

EditorTargetPane.displayName = 'EditorTargetPane';
