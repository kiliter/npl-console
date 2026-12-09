import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Space, Tag } from 'antd';
import { Copy, FileSearch, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useContextMenu } from '../ContextMenu';
import { useToastActions } from '../../store/appStore';
import type { PdfAnalyzedPage, PdfDetectedImage } from '../../lib/pdfEngine';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import { isPerfLogEnabled, perfLog } from '../../lib/perfLogger';
import { computeFitPageScale, useContainerSize } from './usePdfFitWidth';
import { PdfThumbnailRail, type PdfThumbnailRailHandle } from './PdfThumbnailRail';
import {
  PdfSingleColumnPageItem,
  type BatchPdfImageActionPayload,
  type PdfOverlayHighlight,
} from './PdfSingleColumnPageItem';

export type { BatchPdfImageActionPayload, PdfOverlayHighlight };

const SINGLE_COL_PDF_EVICT_DISTANCE = 6;
const EMPTY_PATCHED_ITEMS: readonly PdfOverlayHighlight[] = [];

export interface PdfSingleColumnPaneProps<
  TPatch extends PdfOverlayHighlight = PdfOverlayHighlight,
> {
  title: string;
  badgeColor: string;
  caseNo: string;
  bytes: Uint8Array;
  pages: PdfAnalyzedPage[];
  /** 整份原始 PDF 的真实总页数（当 pages 仅传入筛选后的问题单页时，用于准确显示「P18 / 18（整单共 18 页）」） */
  documentTotalPages?: number;
  docToken: string;
  zoom: number;
  activePageIndex: number;
  highlightedPages: ReadonlySet<number>;
  highlightLabel?: string;
  expandedPages?: ReadonlySet<number>;
  patchedItems?: readonly TPatch[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  thumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  onScrollMain: () => void;
  onScrollThumb: (ratio: number) => void;
  onSelectPage: (pageIndex: number) => void;
  onWheelZoom: (deltaY: number) => void;
  onResetZoom?: () => void;
  registerPageEl: (pageIndex: number, el: HTMLDivElement | null) => void;
  onInspectImage: (payload: BatchPdfImageActionPayload) => void;
  onCopyImageBase64: (payload: BatchPdfImageActionPayload) => void;
  onSelectPatchedItem?: (item: TPatch) => void;
  onCopyPatchedImageBase64?: (item: TPatch) => void;
}

interface PaneRenderTrackSnapshot {
  docToken: string;
  zoom: number;
  activePageIndex: number;
  pagesLen: number;
  paneWidth: number;
  paneHeight: number;
  selectedKey: string | null;
}

function PdfSingleColumnPaneInner<
  TPatch extends PdfOverlayHighlight = PdfOverlayHighlight,
>({
  title,
  badgeColor,
  caseNo,
  bytes,
  pages,
  documentTotalPages,
  docToken,
  zoom,
  activePageIndex,
  highlightedPages,
  highlightLabel = '已修',
  expandedPages,
  patchedItems,
  scrollRef,
  thumbRailRef,
  onScrollMain,
  onScrollThumb,
  onSelectPage,
  onWheelZoom,
  onResetZoom,
  registerPageEl,
  onInspectImage,
  onCopyImageBase64,
  onSelectPatchedItem,
  onCopyPatchedImageBase64,
}: PdfSingleColumnPaneProps<TPatch>): React.ReactElement {
  const { showContextMenu } = useContextMenu();
  const { showToast } = useToastActions();
  const [selectedImg, setSelectedImg] = useState<{
    pageIndex: number;
    img: PdfDetectedImage;
  } | null>(null);

  useEffect(() => {
    setSelectedImg(null);
  }, [docToken]);

  const paneSize = useContainerSize(scrollRef, 40, 76, docToken);

  const fullTotalPages =
    documentTotalPages && documentTotalPages > 0 ? documentTotalPages : pages.length;
  const isSubsetView = fullTotalPages > pages.length && pages.length > 0;
  const showThumbRail = pages.length > 1;
  const prevTrackRef = useRef<PaneRenderTrackSnapshot | null>(null);
  if (isPerfLogEnabled()) {
    const cur: PaneRenderTrackSnapshot = {
      docToken,
      zoom,
      activePageIndex,
      pagesLen: pages.length,
      paneWidth: paneSize.width,
      paneHeight: paneSize.height,
      selectedKey: selectedImg ? `${selectedImg.pageIndex}:${selectedImg.img.id}` : null,
    };
    const prev = prevTrackRef.current;
    const triggers: string[] = [];
    if (!prev) {
      triggers.push('mount');
    } else {
      if (prev.docToken !== cur.docToken) triggers.push('docToken');
      if (prev.zoom !== cur.zoom) triggers.push('zoom');
      if (prev.activePageIndex !== cur.activePageIndex) triggers.push('activePageIndex');
      if (prev.pagesLen !== cur.pagesLen) triggers.push('pages');
      if (prev.paneWidth !== cur.paneWidth || prev.paneHeight !== cur.paneHeight) {
        triggers.push('paneSize');
      }
      if (prev.selectedKey !== cur.selectedKey) triggers.push('selectedImg');
    }
    prevTrackRef.current = cur;
    perfLog('react', 'PdfSingleColumnPane_render', {
      docToken,
      activePageIndex,
      zoom,
      pageCount: pages.length,
      triggers: triggers.length > 0 ? triggers.join(',') : 'props',
    });
  }

  const { maxPageWidthPt, maxPageHeightPt } = useMemo(() => {
    if (pages.length === 0) {
      return { maxPageWidthPt: 595, maxPageHeightPt: 842 };
    }
    let maxW = 0;
    let maxH = 0;
    for (const p of pages) {
      if ((p.widthPt || 0) > maxW) maxW = p.widthPt;
      if ((p.heightPt || 0) > maxH) maxH = p.heightPt;
    }
    return {
      maxPageWidthPt: maxW > 0 ? maxW : 595,
      maxPageHeightPt: maxH > 0 ? maxH : 842,
    };
  }, [pages]);

  const fitBaseScale = useMemo(
    () =>
      computeFitPageScale(
        paneSize.width,
        paneSize.height,
        maxPageWidthPt,
        maxPageHeightPt,
        0.3,
        1.6,
      ),
    [paneSize.width, paneSize.height, maxPageWidthPt, maxPageHeightPt],
  );
  const scale = fitBaseScale * (zoom / 100);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        onWheelZoom(e.deltaY);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [scrollRef, onWheelZoom]);

  const patchedItemsByPage = useMemo(() => {
    const map = new Map<number, TPatch[]>();
    if (!patchedItems || patchedItems.length === 0) return map;
    for (const item of patchedItems) {
      if (item.fixable === false || item.checked === false) continue;
      const arr = map.get(item.targetPageIndex);
      if (arr) arr.push(item);
      else map.set(item.targetPageIndex, [item]);
    }
    for (const [pageIdx, list] of map) {
      map.set(
        pageIdx,
        [...list].sort(
          (a, b) =>
            b.targetRect.width * b.targetRect.height -
            a.targetRect.width * a.targetRect.height,
        ),
      );
    }
    return map;
  }, [patchedItems]);

  const copyCaseNo = useCallback(() => {
    if (!caseNo) return;
    void copyTextToClipboard(caseNo)
      .then(() => showToast(`已复制单据号：${caseNo}`))
      .catch(() => showToast('复制单据号失败', true));
  }, [caseNo, showToast]);

  const handleThumbPageContextMenu = useCallback(
    (idx: number, e: React.MouseEvent) => {
      showContextMenu(e, [
        { type: 'header', label: `${title} · 第 ${idx + 1} 页` },
        {
          key: 'jump',
          label: `跳转到第 ${idx + 1} 页`,
          onClick: () => onSelectPage(idx),
        },
        {
          key: 'copy-case',
          label: `复制单据号 (${caseNo})`,
          icon: <Copy size={13} />,
          disabled: !caseNo,
          onClick: copyCaseNo,
        },
      ]);
    },
    [showContextMenu, title, onSelectPage, caseNo, copyCaseNo],
  );

  const handleSelectImage = useCallback(
    (pageIndex: number, img: PdfDetectedImage | null) => {
      setSelectedImg(img ? { pageIndex, img } : null);
    },
    [],
  );

  const handleClearSelectedImage = useCallback(() => {
    setSelectedImg(null);
  }, []);

  const openPageContextMenu = useCallback(
    (e: React.MouseEvent, pageIndex: number) => {
      showContextMenu(e, [
        { type: 'header', label: `${title} · P${pageIndex + 1}/${fullTotalPages}` },
        {
          key: 'copy-case',
          label: `复制单据号 (${caseNo})`,
          icon: <Copy size={13} />,
          disabled: !caseNo,
          onClick: copyCaseNo,
        },
        { type: 'divider' },
        {
          key: 'zoom-in',
          label: '放大视图',
          icon: <ZoomIn size={13} />,
          disabled: zoom >= 180,
          onClick: () => onWheelZoom(-100),
        },
        {
          key: 'zoom-out',
          label: '缩小视图',
          icon: <ZoomOut size={13} />,
          disabled: zoom <= 60,
          onClick: () => onWheelZoom(100),
        },
        onResetZoom
          ? {
              key: 'zoom-reset',
              label: `重置完整整页 (当前 ${zoom}%)`,
              disabled: zoom === 100,
              onClick: onResetZoom,
            }
          : null,
      ]);
    },
    [showContextMenu, title, fullTotalPages, caseNo, copyCaseNo, zoom, onWheelZoom, onResetZoom],
  );

  const openImageContextMenu = useCallback(
    (e: React.MouseEvent, pageIndex: number, img: PdfDetectedImage) => {
      setSelectedImg({ pageIndex, img });
      const payload: BatchPdfImageActionPayload = {
        bytes,
        pageIndex,
        rect: img.rect,
        label: img.label,
        pixelWidth: img.pixelWidth,
        pixelHeight: img.pixelHeight,
        sourceTitle: `${title} · ${caseNo} · 第 ${pageIndex + 1} 页`,
      };
      showContextMenu(e, [
        {
          type: 'header',
          label: `${img.label} · ${img.pixelWidth}×${img.pixelHeight}`,
        },
        {
          key: 'inspect',
          label: '放大查看 / 大小与 Base64',
          icon: <Maximize2 size={13} />,
          onClick: () => onInspectImage(payload),
        },
        {
          key: 'copy-b64',
          label: '复制图片 Base64',
          icon: <Copy size={13} />,
          onClick: () => onCopyImageBase64(payload),
        },
        { type: 'divider' },
        {
          key: 'clear-sel',
          label: '取消选中',
          icon: <X size={13} />,
          onClick: () => setSelectedImg(null),
        },
      ]);
    },
    [bytes, title, caseNo, showContextMenu, onInspectImage, onCopyImageBase64],
  );

  const openPatchContextMenu = useCallback(
    (e: React.MouseEvent, pageIndex: number, patchItem: TPatch) => {
      e.stopPropagation();
      setSelectedImg(null);
      const hasSourceTrace = Boolean(patchItem.sourceCaseNo);
      const srcPage = patchItem.sourcePage ?? pageIndex + 1;
      const payload: BatchPdfImageActionPayload = {
        bytes,
        pageIndex,
        rect: patchItem.targetRect,
        label: patchItem.label,
        pixelWidth: patchItem.pixelWidth ?? 0,
        pixelHeight: patchItem.pixelHeight ?? 0,
        sourceTitle: hasSourceTrace
          ? `补自 ${patchItem.sourceCaseNo} 第 ${srcPage} 页 → ${caseNo} 第 ${pageIndex + 1} 页`
          : `${patchItem.label} · ${caseNo} 第 ${pageIndex + 1} 页`,
      };
      showContextMenu(e, [
        {
          type: 'header',
          label: hasSourceTrace
            ? `新补图 · 源 ${patchItem.sourceCaseNo} P${srcPage}`
            : patchItem.label,
        },
        {
          key: 'trace-source',
          label: '查看来源单据与详情',
          icon: <FileSearch size={13} />,
          onClick: () => onSelectPatchedItem?.(patchItem),
        },
        { type: 'divider' },
        {
          key: 'inspect-patch',
          label: '放大查看 / 大小与 Base64',
          icon: <Maximize2 size={13} />,
          onClick: () => onInspectImage(payload),
        },
        {
          key: 'copy-patch-b64',
          label: '复制图片 Base64',
          icon: <Copy size={13} />,
          onClick: () => {
            if (onCopyPatchedImageBase64) {
              onCopyPatchedImageBase64(patchItem);
            } else {
              onCopyImageBase64(payload);
            }
          },
        },
      ]);
    },
    [
      bytes,
      caseNo,
      showContextMenu,
      onSelectPatchedItem,
      onInspectImage,
      onCopyPatchedImageBase64,
      onCopyImageBase64,
    ],
  );

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--bg-well)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          height: 32,
          flexShrink: 0,
          padding: '0 10px',
          background: 'var(--bg-panel-solid)',
          borderBottom: '1px solid var(--line)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <Space size={6} style={{ minWidth: 0 }}>
          <Tag color={badgeColor} style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
            {title}
          </Tag>
          <span
            className="mono"
            title={caseNo}
            style={{
              fontSize: 11.5,
              fontWeight: 700,
              color: 'var(--ink)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {caseNo}
          </span>
        </Space>
        <span className="mono" style={{ fontSize: 11, color: 'var(--muted)', flexShrink: 0 }}>
          {isSubsetView
            ? `仅展示问题页 ${pages.map((p) => `P${p.pageIndex + 1}`).join(', ')}（整单共 ${fullTotalPages} 页保留） · ${formatByteSize(bytes.length)}`
            : `${fullTotalPages} 页 · ${formatByteSize(bytes.length)}`}
        </span>
      </div>

      {showThumbRail && (
        <div
          style={{
            flexShrink: 0,
            background: 'var(--bg-panel)',
            borderBottom: '1px solid var(--line-strong)',
            padding: '3px 6px',
          }}
        >
          <PdfThumbnailRail
            ref={thumbRailRef}
            bytes={bytes}
            pages={pages}
            activePageIndex={activePageIndex}
            onSelectPage={onSelectPage}
            onPageContextMenu={handleThumbPageContextMenu}
            onScroll={onScrollThumb}
            orientation="horizontal"
            docToken={docToken}
            thumbnailMaxWidth={72}
            autoScrollActive={false}
            highlightedPageIndices={highlightedPages}
            highlightLabel={highlightLabel}
          />
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={onScrollMain}
        onClick={handleClearSelectedImage}
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          padding: '10px 14px 20px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 14,
        }}
      >
        {pages.map((page) => (
          <PdfSingleColumnPageItem<TPatch>
            key={`${docToken}-${page.pageIndex}`}
            page={page}
            totalPages={fullTotalPages}
            title={title}
            caseNo={caseNo}
            bytes={bytes}
            docToken={docToken}
            scale={scale}
            activePageIndex={activePageIndex}
            evictDistance={SINGLE_COL_PDF_EVICT_DISTANCE}
            isRepairedPage={highlightedPages.has(page.pageIndex)}
            isExpandedPage={Boolean(expandedPages?.has(page.pageIndex))}
            pagePatchedItems={
              patchedItemsByPage.get(page.pageIndex) ??
              (EMPTY_PATCHED_ITEMS as readonly TPatch[])
            }
            selectedImg={
              selectedImg && selectedImg.pageIndex === page.pageIndex ? selectedImg.img : null
            }
            scrollRef={scrollRef}
            registerPageEl={registerPageEl}
            onSelectImage={handleSelectImage}
            onOpenPageContextMenu={openPageContextMenu}
            onOpenImageContextMenu={openImageContextMenu}
            onOpenPatchContextMenu={openPatchContextMenu}
            onInspectImage={onInspectImage}
            onCopyImageBase64={onCopyImageBase64}
            onSelectPatchedItem={onSelectPatchedItem}
          />
        ))}
      </div>
    </div>
  );
}

export const PdfSingleColumnPane = React.memo(
  PdfSingleColumnPaneInner,
) as typeof PdfSingleColumnPaneInner;

export { PdfSingleColumnPane as BatchComparePane };
