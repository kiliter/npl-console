import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Space, Tag } from 'antd';
import { Copy, FileSearch, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useToastActions } from '../../store/appStore';
import type { PdfAnalyzedPage, PdfDetectedImage } from '../../lib/pdfEngine';
import {
  computeFitPageScale,
  PdfThumbnailRail,
  useContainerSize,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import { isPerfLogEnabled, perfLog } from '../../lib/perfLogger';
import type { RepairItemCandidate } from './batchHelpers';
import {
  BatchComparePageItem,
  type BatchPdfImageActionPayload,
} from './BatchComparePageItem';

export type { BatchPdfImageActionPayload };

const BATCH_PDF_EVICT_DISTANCE = 6;
const EMPTY_PATCHED_ITEMS: readonly RepairItemCandidate[] = [];

// 纯 CSS 驱动热区 hover 与滚动中 pointer-events 屏蔽，彻底杜绝鼠标划过触发 React 重渲染风暴
const BATCH_PDF_OVERLAY_CSS = `
.batch-pdf-scrolling .batch-pdf-overlay-interactive {
  pointer-events: none !important;
}
.batch-pdf-scrolling .batch-pdf-hover-tip {
  display: none !important;
}
.batch-pdf-img-hotspot {
  border: 1px dashed rgba(37, 99, 235, 0.24);
  background: transparent;
}
.batch-pdf-img-hotspot:hover {
  border: 1.5px dashed #3b82f6;
  background: rgba(59, 130, 246, 0.07);
  z-index: 95 !important;
}
.batch-pdf-img-hotspot.is-selected {
  border: 2px solid var(--accent);
  background: rgba(37, 99, 235, 0.12);
}
.batch-pdf-img-tip {
  display: none;
}
.batch-pdf-img-hotspot:not(.is-selected):hover .batch-pdf-img-tip {
  display: block;
}
.batch-pdf-patch-hotspot {
  border: 2px solid #d97706;
  background: rgba(245, 158, 11, 0.14);
  box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.25);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.batch-pdf-patch-hotspot:hover {
  border: 2.5px solid #059669;
  background: rgba(16, 185, 129, 0.20);
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.30), 0 4px 12px rgba(5, 150, 105, 0.22);
  z-index: 215 !important;
}
.batch-pdf-patch-hotspot:hover .batch-pdf-patch-badge {
  background: #059669 !important;
}
.batch-pdf-patch-tip {
  display: none;
}
.batch-pdf-patch-hotspot:hover .batch-pdf-patch-tip {
  display: block;
}
`;

interface BatchComparePaneProps {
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
  /** 仅修复后画布传入：因签字页满 4 图自动扩充出的新页索引集合（0-based） */
  expandedPages?: ReadonlySet<number>;
  /** 仅修复后画布传入：所有已生效（checked && fixable）的新补入图片，用于醒目高亮与点击溯源 */
  patchedItems?: RepairItemCandidate[];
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
  onSelectPatchedItem?: (item: RepairItemCandidate) => void;
  onCopyPatchedImageBase64?: (item: RepairItemCandidate) => void;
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

export const BatchComparePane: React.FC<BatchComparePaneProps> = React.memo(
  ({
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
  }) => {
    const { showContextMenu } = useContextMenu();
    const { showToast } = useToastActions();
    const [selectedImg, setSelectedImg] = useState<{
      pageIndex: number;
      img: PdfDetectedImage;
    } | null>(null);

    // 切换订单或预览文档时清空旧选中状态，避免跨单残留浮条并用旧坐标裁剪新文档
    useEffect(() => {
      setSelectedImg(null);
    }, [docToken]);

    const paneSize = useContainerSize(scrollRef, 40, 76, docToken);

    const fullTotalPages = documentTotalPages && documentTotalPages > 0 ? documentTotalPages : pages.length;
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
      perfLog('react', 'BatchComparePane_render', {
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

    // 按页分组新补入图片并按面积降序排布（小补图永远压在大补图之上）
    const patchedItemsByPage = useMemo(() => {
      const map = new Map<number, RepairItemCandidate[]>();
      if (!patchedItems || patchedItems.length === 0) return map;
      for (const item of patchedItems) {
        if (!item.fixable || !item.checked) continue;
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
      (e: React.MouseEvent, pageIndex: number, patchItem: RepairItemCandidate) => {
        e.stopPropagation();
        setSelectedImg(null);
        const payload: BatchPdfImageActionPayload = {
          bytes,
          pageIndex,
          rect: patchItem.targetRect,
          label: patchItem.label,
          pixelWidth: patchItem.pixelWidth,
          pixelHeight: patchItem.pixelHeight,
          sourceTitle: `补自 ${patchItem.sourceCaseNo} 第 ${patchItem.sourcePage} 页 → ${caseNo} 第 ${pageIndex + 1} 页`,
        };
        showContextMenu(e, [
          {
            type: 'header',
            label: `新补图 · 源 ${patchItem.sourceCaseNo} P${patchItem.sourcePage}`,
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
        <style>{BATCH_PDF_OVERLAY_CSS}</style>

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

        {/* 连续多页滚动画布区（每页由独立的 React.memo BatchComparePageItem 渲染，翻页仅更新受影响页） */}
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
            <BatchComparePageItem
              key={`${docToken}-${page.pageIndex}`}
              page={page}
              totalPages={fullTotalPages}
              title={title}
              caseNo={caseNo}
              bytes={bytes}
              docToken={docToken}
              scale={scale}
              activePageIndex={activePageIndex}
              evictDistance={BATCH_PDF_EVICT_DISTANCE}
              isRepairedPage={highlightedPages.has(page.pageIndex)}
              isExpandedPage={Boolean(expandedPages?.has(page.pageIndex))}
              pagePatchedItems={patchedItemsByPage.get(page.pageIndex) ?? EMPTY_PATCHED_ITEMS}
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
  },
);

BatchComparePane.displayName = 'BatchComparePane';
