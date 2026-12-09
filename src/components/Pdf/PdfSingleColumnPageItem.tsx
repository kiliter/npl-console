import React, { useCallback, useMemo, useRef } from 'react';
import { Button, Space, Tag } from 'antd';
import { Copy, Maximize2, Sparkles, X } from 'lucide-react';
import {
  PDF_PAGE_KIND_META,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import { isPerfLogEnabled, perfLog } from '../../lib/perfLogger';
import { PdfPageCanvas } from './PdfPageCanvas';
import type { PdfRegionActionPayload } from './usePdfRegionInspector';

export type BatchPdfImageActionPayload = PdfRegionActionPayload;

/**
 * 通用单栏 PDF 预览高亮补丁项契约（彻底解耦各业务模块的专属领域字段）。
 */
export interface PdfOverlayHighlight {
  id: string;
  label: string;
  targetPageIndex: number;
  targetRect: CropRectNormalized;
  fixable?: boolean;
  checked?: boolean;
  sourceCaseNo?: string;
  sourcePage?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  slotIndex?: number;
  isExpandedPage?: boolean;
  expandedPageNo?: number;
  patchBadgeText?: string;
  patchHoverText?: string;
}

export interface PdfSingleColumnPageItemProps<
  TPatch extends PdfOverlayHighlight = PdfOverlayHighlight,
> {
  page: PdfAnalyzedPage;
  totalPages: number;
  title: string;
  caseNo: string;
  bytes: Uint8Array;
  docToken: string;
  scale: number;
  activePageIndex: number;
  evictDistance: number;
  isRepairedPage: boolean;
  isExpandedPage: boolean;
  pagePatchedItems: readonly TPatch[];
  selectedImg: PdfDetectedImage | null;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  registerPageEl: (pageIndex: number, el: HTMLDivElement | null) => void;
  onSelectImage: (pageIndex: number, img: PdfDetectedImage | null) => void;
  onOpenPageContextMenu: (e: React.MouseEvent, pageIndex: number) => void;
  onOpenImageContextMenu: (
    e: React.MouseEvent,
    pageIndex: number,
    img: PdfDetectedImage,
  ) => void;
  onOpenPatchContextMenu: (
    e: React.MouseEvent,
    pageIndex: number,
    patchItem: TPatch,
  ) => void;
  onInspectImage: (payload: BatchPdfImageActionPayload) => void;
  onCopyImageBase64: (payload: BatchPdfImageActionPayload) => void;
  onSelectPatchedItem?: (item: TPatch) => void;
}

interface RenderTrackSnapshot {
  docToken: string;
  scale: number;
  isActive: boolean;
  isFar: boolean;
  isRepairedPage: boolean;
  isExpandedPage: boolean;
  selectedImgId: string | null;
  patchedCount: number;
}

function PdfSingleColumnPageItemInner<
  TPatch extends PdfOverlayHighlight = PdfOverlayHighlight,
>({
  page,
  totalPages,
  title,
  caseNo,
  bytes,
  docToken,
  scale,
  activePageIndex,
  evictDistance,
  isRepairedPage,
  isExpandedPage,
  pagePatchedItems,
  selectedImg,
  scrollRef,
  registerPageEl,
  onSelectImage,
  onOpenPageContextMenu,
  onOpenImageContextMenu,
  onOpenPatchContextMenu,
  onInspectImage,
  onCopyImageBase64,
  onSelectPatchedItem,
}: PdfSingleColumnPageItemProps<TPatch>): React.ReactElement {
  const isActive = activePageIndex === page.pageIndex;
  const isFar = Math.abs(page.pageIndex - activePageIndex) > evictDistance;

  const prevSnapRef = useRef<RenderTrackSnapshot | null>(null);
  if (isPerfLogEnabled()) {
    const curSnap: RenderTrackSnapshot = {
      docToken,
      scale,
      isActive,
      isFar,
      isRepairedPage,
      isExpandedPage,
      selectedImgId: selectedImg?.id ?? null,
      patchedCount: pagePatchedItems.length,
    };
    const prev = prevSnapRef.current;
    const triggers: string[] = [];
    if (!prev) {
      triggers.push('mount');
    } else {
      if (prev.docToken !== curSnap.docToken) triggers.push('docToken');
      if (prev.scale !== curSnap.scale) triggers.push('scale');
      if (prev.isActive !== curSnap.isActive) triggers.push('isActive');
      if (prev.isFar !== curSnap.isFar) triggers.push('isFar');
      if (prev.isRepairedPage !== curSnap.isRepairedPage) triggers.push('isRepairedPage');
      if (prev.isExpandedPage !== curSnap.isExpandedPage) triggers.push('isExpandedPage');
      if (prev.selectedImgId !== curSnap.selectedImgId) triggers.push('selectedImg');
      if (prev.patchedCount !== curSnap.patchedCount) triggers.push('patchedItems');
    }
    prevSnapRef.current = curSnap;
    perfLog('react', 'PdfSingleColumnPageItem_render', {
      pageIndex: page.pageIndex,
      isActive,
      isFar,
      activePageIndex,
      triggers: triggers.length > 0 ? triggers.join(',') : 'props',
    });
  }

  const expectedWidth = Math.max(120, Math.round(page.widthPt * scale));
  const expectedHeight = Math.max(150, Math.round(page.heightPt * scale));
  const kindMeta = PDF_PAGE_KIND_META[page.kind];

  const sortedImages = useMemo(
    () =>
      [...page.images].sort(
        (a, b) =>
          b.rect.width * b.rect.height - a.rect.width * a.rect.height ||
          a.objectIndex - b.objectIndex,
      ),
    [page.images],
  );

  const bindPageRef = useCallback(
    (el: HTMLDivElement | null) => {
      registerPageEl(page.pageIndex, el);
    },
    [registerPageEl, page.pageIndex],
  );

  const handlePageContextMenu = useCallback(
    (e: React.MouseEvent) => {
      onOpenPageContextMenu(e, page.pageIndex);
    },
    [onOpenPageContextMenu, page.pageIndex],
  );

  return (
    <div
      ref={bindPageRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 5,
        width: 'max-content',
        marginInline: 'auto',
        contain: 'layout style',
      }}
    >
      <div
        style={{
          width: expectedWidth,
          maxWidth: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '3px 9px',
          borderRadius: 6,
          background: isRepairedPage ? 'var(--warn-soft)' : 'var(--bg-panel-solid)',
          border: `1px solid ${
            isRepairedPage
              ? 'var(--warn)'
              : isActive
                ? 'var(--accent)'
                : 'var(--line-strong)'
          }`,
        }}
      >
        <Space size={5}>
          <span
            className="mono"
            style={{
              fontWeight: 800,
              fontSize: 11.5,
              color: isRepairedPage
                ? 'var(--warn)'
                : isActive
                  ? 'var(--accent)'
                  : 'var(--ink)',
            }}
          >
            P{page.pageIndex + 1} / {totalPages}
          </span>
          <Tag color={kindMeta.color} style={{ margin: 0, fontSize: 10.5, lineHeight: '16px' }}>
            {kindMeta.short}
          </Tag>
          {isExpandedPage && (
            <Tag
              color="purple"
              style={{ margin: 0, fontSize: 10.5, fontWeight: 700, lineHeight: '16px' }}
            >
              扩页补图
            </Tag>
          )}
          {isRepairedPage && (
            <Tag
              color="gold"
              icon={<Sparkles size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />}
              style={{ margin: 0, fontSize: 10.5, fontWeight: 700, lineHeight: '16px' }}
            >
              {pagePatchedItems.length > 0
                ? `新补 ${pagePatchedItems.length} 图 · 点击溯源`
                : '本页已补齐'}
            </Tag>
          )}
        </Space>
        {sortedImages.length > 0 && (
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
            {sortedImages.length} 图可点
          </span>
        )}
      </div>

      <div
        className="a4-paper"
        onContextMenu={handlePageContextMenu}
        style={{
          width: expectedWidth,
          height: expectedHeight,
          overflow: 'visible',
          boxShadow: isRepairedPage
            ? '0 0 0 2px var(--warn), 0 3px 12px rgba(217, 119, 6, 0.16)'
            : isActive
              ? '0 0 0 1.5px var(--accent), 0 2px 10px rgba(37, 99, 235, 0.14)'
              : '0 2px 8px rgba(15, 23, 42, 0.08)',
        }}
      >
        <PdfPageCanvas
          bytes={bytes}
          pageIndex={page.pageIndex}
          zoom={scale}
          widthPt={page.widthPt}
          heightPt={page.heightPt}
          docToken={docToken}
          scrollRootRef={scrollRef}
          activePageIndex={activePageIndex}
          evictDistance={evictDistance}
          rootMarginPx={220}
        />

        {sortedImages.map((img, rank) => {
          const isSel = selectedImg?.id === img.id;
          const tipAlignRight = img.rect.x > 0.52;
          const tipShowBelow = img.rect.y < 0.09;
          return (
            <div
              key={img.id}
              className={`batch-pdf-overlay-interactive batch-pdf-img-hotspot${isSel ? ' is-selected' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectImage(page.pageIndex, img);
              }}
              onContextMenu={(e) => onOpenImageContextMenu(e, page.pageIndex, img)}
              style={{
                position: 'absolute',
                left: `${img.rect.x * 100}%`,
                top: `${img.rect.y * 100}%`,
                width: `${img.rect.width * 100}%`,
                height: `${img.rect.height * 100}%`,
                borderRadius: 3,
                cursor: 'pointer',
                zIndex: 10 + rank,
              }}
            >
              <div
                className="batch-pdf-hover-tip batch-pdf-img-tip"
                style={{
                  position: 'absolute',
                  ...(tipAlignRight ? { right: 0 } : { left: 0 }),
                  ...(tipShowBelow
                    ? { top: '100%', transform: 'translateY(5px)' }
                    : { bottom: '100%', transform: 'translateY(-5px)' }),
                  background: 'rgba(15, 23, 42, 0.88)',
                  color: '#ffffff',
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: '2px 7px',
                  borderRadius: 4,
                  whiteSpace: 'nowrap',
                  pointerEvents: 'none',
                  zIndex: 210,
                }}
              >
                {img.label} · {img.pixelWidth}×{img.pixelHeight}（点击查看）
              </div>
            </div>
          );
        })}

        {pagePatchedItems.map((patchItem, patchRank) => {
          const badgeInside = patchItem.targetRect.y < 0.055;
          const alignRight = patchItem.targetRect.x > 0.42;
          const showBelow = patchItem.targetRect.y < 0.11;
          return (
            <div
              key={patchItem.id}
              className="batch-pdf-overlay-interactive batch-pdf-patch-hotspot"
              onClick={(e) => {
                e.stopPropagation();
                onSelectImage(page.pageIndex, null);
                onSelectPatchedItem?.(patchItem);
              }}
              onContextMenu={(e) => onOpenPatchContextMenu(e, page.pageIndex, patchItem)}
              style={{
                position: 'absolute',
                left: `${patchItem.targetRect.x * 100}%`,
                top: `${patchItem.targetRect.y * 100}%`,
                width: `${patchItem.targetRect.width * 100}%`,
                height: `${patchItem.targetRect.height * 100}%`,
                borderRadius: 4,
                cursor: 'pointer',
                zIndex: 100 + patchRank,
              }}
            >
              <span
                className="mono batch-pdf-patch-badge"
                style={{
                  position: 'absolute',
                  ...(badgeInside
                    ? { top: 2, left: 2 }
                    : { left: 0, bottom: '100%', transform: 'translateY(-3px)' }),
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '1px 6px',
                  borderRadius: 4,
                  background: patchItem.isExpandedPage ? '#7c3aed' : '#d97706',
                  color: '#ffffff',
                  fontSize: 10,
                  fontWeight: 700,
                  lineHeight: '14px',
                  whiteSpace: 'nowrap',
                  boxShadow: '0 1px 4px rgba(15, 23, 42, 0.2)',
                  pointerEvents: 'none',
                }}
              >
                {patchItem.patchBadgeText
                  ? patchItem.patchBadgeText
                  : patchItem.isExpandedPage && patchItem.slotIndex !== undefined
                    ? `扩页·格${patchItem.slotIndex + 1} · 源P${patchItem.sourcePage}`
                    : patchItem.slotIndex !== undefined
                      ? `格${patchItem.slotIndex + 1} · 源P${patchItem.sourcePage}`
                      : `补 · 源P${patchItem.sourcePage}`}
              </span>

              <div
                className="batch-pdf-hover-tip batch-pdf-patch-tip"
                style={{
                  position: 'absolute',
                  ...(alignRight ? { right: 0 } : { left: 0 }),
                  ...(showBelow
                    ? { top: '100%', transform: 'translateY(6px)' }
                    : { bottom: '100%', transform: 'translateY(-22px)' }),
                  background: 'linear-gradient(135deg, #065f46, #047857)',
                  color: '#ffffff',
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '4px 9px',
                  borderRadius: 6,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 4px 12px rgba(6, 95, 70, 0.3)',
                  border: '1px solid rgba(255,255,255,0.22)',
                  pointerEvents: 'none',
                  zIndex: 215,
                }}
              >
                {patchItem.patchHoverText ? (
                  patchItem.patchHoverText
                ) : (
                  <>
                    {patchItem.isExpandedPage && patchItem.slotIndex !== undefined
                      ? `扩充第 ${patchItem.expandedPageNo ?? 1} 页 · 格 ${patchItem.slotIndex + 1}｜`
                      : patchItem.slotIndex !== undefined
                        ? `签字页格 ${patchItem.slotIndex + 1}｜`
                        : ''}
                    补自 {patchItem.sourceCaseNo} 第 {patchItem.sourcePage} 页 · 点击查看来源与单据详情
                  </>
                )}
              </div>
            </div>
          );
        })}

        {selectedImg &&
          (() => {
            const alignRight = selectedImg.rect.x > 0.32;
            return (
              <div
                className="batch-pdf-overlay-interactive"
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  ...(alignRight
                    ? {
                        right: `${Math.max(
                          0,
                          (1 - (selectedImg.rect.x + selectedImg.rect.width)) * 100,
                        )}%`,
                      }
                    : { left: `${selectedImg.rect.x * 100}%` }),
                  top:
                    selectedImg.rect.y < 0.09
                      ? `${(selectedImg.rect.y + selectedImg.rect.height) * 100}%`
                      : `${selectedImg.rect.y * 100}%`,
                  transform:
                    selectedImg.rect.y < 0.09
                      ? 'translateY(6px)'
                      : 'translateY(calc(-100% - 6px))',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '3px 6px 3px 8px',
                  borderRadius: 7,
                  background: '#ffffff',
                  border: '1px solid var(--accent)',
                  boxShadow: 'var(--shadow-lg)',
                  whiteSpace: 'nowrap',
                  pointerEvents: 'auto',
                  zIndex: 220,
                }}
              >
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                  {selectedImg.pixelWidth}×{selectedImg.pixelHeight}
                </span>
                <Button
                  size="small"
                  type="primary"
                  icon={<Maximize2 size={11} />}
                  style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                  onClick={() =>
                    onInspectImage({
                      bytes,
                      pageIndex: page.pageIndex,
                      rect: selectedImg.rect,
                      label: selectedImg.label,
                      pixelWidth: selectedImg.pixelWidth,
                      pixelHeight: selectedImg.pixelHeight,
                      sourceTitle: `${title} · ${caseNo} · 第 ${page.pageIndex + 1} 页`,
                    })
                  }
                >
                  放大 / Base64
                </Button>
                <Button
                  size="small"
                  icon={<Copy size={11} />}
                  style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                  onClick={() =>
                    onCopyImageBase64({
                      bytes,
                      pageIndex: page.pageIndex,
                      rect: selectedImg.rect,
                      label: selectedImg.label,
                      pixelWidth: selectedImg.pixelWidth,
                      pixelHeight: selectedImg.pixelHeight,
                      sourceTitle: `${title} · ${caseNo} · 第 ${page.pageIndex + 1} 页`,
                    })
                  }
                >
                  复制 Base64
                </Button>
                <Button
                  size="small"
                  type="text"
                  icon={<X size={12} />}
                  style={{ width: 20, height: 20, padding: 0 }}
                  onClick={() => onSelectImage(page.pageIndex, null)}
                />
              </div>
            );
          })()}
      </div>
    </div>
  );
}

function areSingleColPageItemPropsEqual<TPatch extends PdfOverlayHighlight>(
  prev: PdfSingleColumnPageItemProps<TPatch>,
  next: PdfSingleColumnPageItemProps<TPatch>,
): boolean {
  if (
    prev.page !== next.page ||
    prev.totalPages !== next.totalPages ||
    prev.title !== next.title ||
    prev.caseNo !== next.caseNo ||
    prev.bytes !== next.bytes ||
    prev.docToken !== next.docToken ||
    prev.scale !== next.scale ||
    prev.evictDistance !== next.evictDistance ||
    prev.isRepairedPage !== next.isRepairedPage ||
    prev.isExpandedPage !== next.isExpandedPage ||
    prev.pagePatchedItems !== next.pagePatchedItems ||
    prev.selectedImg !== next.selectedImg ||
    prev.scrollRef !== next.scrollRef ||
    prev.registerPageEl !== next.registerPageEl ||
    prev.onSelectImage !== next.onSelectImage ||
    prev.onOpenPageContextMenu !== next.onOpenPageContextMenu ||
    prev.onOpenImageContextMenu !== next.onOpenImageContextMenu ||
    prev.onOpenPatchContextMenu !== next.onOpenPatchContextMenu ||
    prev.onInspectImage !== next.onInspectImage ||
    prev.onCopyImageBase64 !== next.onCopyImageBase64 ||
    prev.onSelectPatchedItem !== next.onSelectPatchedItem
  ) {
    return false;
  }

  const prevActive = prev.activePageIndex === prev.page.pageIndex;
  const nextActive = next.activePageIndex === next.page.pageIndex;
  if (prevActive !== nextActive) return false;

  const prevFar = Math.abs(prev.page.pageIndex - prev.activePageIndex) > prev.evictDistance;
  const nextFar = Math.abs(next.page.pageIndex - next.activePageIndex) > next.evictDistance;
  if (prevFar !== nextFar) return false;

  return true;
}

export const PdfSingleColumnPageItem = React.memo(
  PdfSingleColumnPageItemInner,
  areSingleColPageItemPropsEqual,
) as typeof PdfSingleColumnPageItemInner;

export { PdfSingleColumnPageItem as BatchComparePageItem };
