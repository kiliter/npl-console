import React, { useMemo } from 'react';
import { Button, Space, Tag } from 'antd';
import { CloudUpload, Copy, Image as ImageIcon, Maximize2, X } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import {
  PDF_PAGE_KIND_META,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import { PdfPageCanvas } from '../../components/Pdf';
import type { SelectedSourceItem } from './PdfImageObsModal';

export interface CropDraftState {
  pageIndex: number;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
}

const EVICT_DISTANCE = 5;

interface WorkPdfPageItemProps {
  pdfBytes: Uint8Array;
  docToken: number;
  page: PdfAnalyzedPage;
  pageCount: number;
  scale: number;
  activePage: number;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  manualCropMode: boolean;
  selectedImageId: string | null;
  manualCropRect: CropRectNormalized | null;
  cropDraft: CropDraftState | null;
  onSelectDetected: (pageIndex: number, img: PdfDetectedImage) => void;
  onClearSelection: () => void;
  onOpenUploadSelection: (sel: SelectedSourceItem) => void;
  onInspectSelection: (sel: SelectedSourceItem) => void;
  onCopySelectionBase64: (sel: SelectedSourceItem) => void;
  onStartManualCrop: (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => void;
  onMoveManualCrop: (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => void;
  onEndManualCrop: (pageIndex: number) => void;
  onPageContextMenu: (pageIndex: number, e: React.MouseEvent) => void;
  registerWrapper: (pageIndex: number, el: HTMLDivElement | null) => void;
  registerPaper: (pageIndex: number, el: HTMLDivElement | null) => void;
}

const FLOAT_BAR_STYLE: React.CSSProperties = {
  position: 'absolute',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '3px 6px 3px 8px',
  borderRadius: 7,
  background: '#ffffff',
  border: '1px solid var(--accent)',
  boxShadow: 'var(--shadow-lg)',
  whiteSpace: 'nowrap',
  pointerEvents: 'auto',
  zIndex: 220,
};

function areWorkPdfPageItemPropsEqual(
  prev: WorkPdfPageItemProps,
  next: WorkPdfPageItemProps,
): boolean {
  if (
    prev.pdfBytes !== next.pdfBytes ||
    prev.docToken !== next.docToken ||
    prev.page !== next.page ||
    prev.pageCount !== next.pageCount ||
    prev.scale !== next.scale ||
    prev.scrollRootRef !== next.scrollRootRef ||
    prev.manualCropMode !== next.manualCropMode ||
    prev.manualCropRect !== next.manualCropRect ||
    prev.cropDraft !== next.cropDraft ||
    prev.onSelectDetected !== next.onSelectDetected ||
    prev.onClearSelection !== next.onClearSelection ||
    prev.onOpenUploadSelection !== next.onOpenUploadSelection ||
    prev.onInspectSelection !== next.onInspectSelection ||
    prev.onCopySelectionBase64 !== next.onCopySelectionBase64 ||
    prev.onStartManualCrop !== next.onStartManualCrop ||
    prev.onMoveManualCrop !== next.onMoveManualCrop ||
    prev.onEndManualCrop !== next.onEndManualCrop ||
    prev.onPageContextMenu !== next.onPageContextMenu ||
    prev.registerWrapper !== next.registerWrapper ||
    prev.registerPaper !== next.registerPaper
  ) {
    return false;
  }

  // selectedImageId 仅当涉及本页图片时才触发重渲染
  if (prev.selectedImageId !== next.selectedImageId) {
    const prevOnThisPage =
      prev.selectedImageId !== null &&
      prev.page.images.some((img) => img.id === prev.selectedImageId);
    const nextOnThisPage =
      next.selectedImageId !== null &&
      next.page.images.some((img) => img.id === next.selectedImageId);
    if (prevOnThisPage || nextOnThisPage) return false;
  }

  const pageNum = next.page.pageIndex + 1;
  const prevIsActive = prev.activePage === pageNum;
  const nextIsActive = next.activePage === pageNum;
  if (prevIsActive !== nextIsActive) return false;

  const prevInKeepRange = Math.abs(prev.activePage - pageNum) <= EVICT_DISTANCE;
  const nextInKeepRange = Math.abs(next.activePage - pageNum) <= EVICT_DISTANCE;
  if (prevInKeepRange !== nextInKeepRange) return false;

  return true;
}

export const WorkPdfPageItem: React.FC<WorkPdfPageItemProps> = React.memo(
  ({
    pdfBytes,
    docToken,
    page,
    pageCount,
    scale,
    activePage,
    scrollRootRef,
    manualCropMode,
    selectedImageId,
    manualCropRect,
    cropDraft,
    onSelectDetected,
    onClearSelection,
    onOpenUploadSelection,
    onInspectSelection,
    onCopySelectionBase64,
    onStartManualCrop,
    onMoveManualCrop,
    onEndManualCrop,
    onPageContextMenu,
    registerWrapper,
    registerPaper,
  }) => {
    const { showContextMenu } = useContextMenu();
    const expectedWidth = Math.max(160, Math.round(page.widthPt * scale));
    const expectedHeight = Math.max(200, Math.round(page.heightPt * scale));
    const isActive = activePage === page.pageIndex + 1;
    const kindMeta = PDF_PAGE_KIND_META[page.kind];

    // 按归一化面积从大到小排序渲染热区：大图在底层（zIndex=10），小图严格压在大图之上（zIndex=10+rank）
    const sortedImages = useMemo(
      () =>
        [...page.images].sort(
          (a, b) =>
            b.rect.width * b.rect.height - a.rect.width * a.rect.height ||
            a.objectIndex - b.objectIndex,
        ),
      [page.images],
    );

    const selectedImage = useMemo(
      () =>
        !manualCropMode && selectedImageId
          ? sortedImages.find((img) => img.id === selectedImageId) ?? null
          : null,
      [manualCropMode, selectedImageId, sortedImages],
    );

    return (
      <div
        ref={(el) => registerWrapper(page.pageIndex, el)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 7,
          minWidth: '100%',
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
            gap: 8,
            padding: '4px 10px',
            borderRadius: 7,
            background: 'var(--bg-panel-solid)',
            border: `1px solid ${isActive ? 'var(--accent)' : 'var(--line-strong)'}`,
          }}
        >
          <Space size={6}>
            <span
              className="mono"
              style={{
                fontWeight: 800,
                fontSize: 12,
                color: isActive ? 'var(--accent)' : 'var(--ink)',
              }}
            >
              第 {page.pageIndex + 1} / {pageCount} 页
            </span>
            <Tag color={kindMeta.color} style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
              {kindMeta.label}
            </Tag>
          </Space>
          {page.images.length > 0 ? (
            <Tag
              color="geekblue"
              icon={<ImageIcon size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />}
              style={{ margin: 0, fontSize: 11 }}
            >
              {page.images.length} 个图片对象
            </Tag>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--faint)' }}>无内嵌图片</span>
          )}
        </div>

        <div
          ref={(el) => registerPaper(page.pageIndex, el)}
          className="a4-paper"
          style={{
            width: expectedWidth,
            height: expectedHeight,
            overflow: 'visible',
            cursor: manualCropMode ? 'crosshair' : 'default',
            userSelect: 'none',
            boxShadow: isActive
              ? '0 4px 14px rgba(37, 99, 235, 0.14), 0 0 0 1.5px var(--accent-border)'
              : 'var(--shadow-paper)',
          }}
          onClick={() => !manualCropMode && onClearSelection()}
          onContextMenu={(e) => onPageContextMenu(page.pageIndex, e)}
          onPointerDown={(e) => manualCropMode && onStartManualCrop(page.pageIndex, e)}
          onPointerMove={(e) => manualCropMode && onMoveManualCrop(page.pageIndex, e)}
          onPointerUp={() => manualCropMode && onEndManualCrop(page.pageIndex)}
          onPointerCancel={() => manualCropMode && onEndManualCrop(page.pageIndex)}
        >
          <PdfPageCanvas
            bytes={pdfBytes}
            pageIndex={page.pageIndex}
            zoom={scale}
            widthPt={page.widthPt}
            heightPt={page.heightPt}
            docToken={docToken}
            scrollRootRef={scrollRootRef}
            activePageIndex={activePage - 1}
          />

          {/* 1) 按面积降序严格分层的图片热区（纯 CSS :hover 零 React 重渲染） */}
          {!manualCropMode &&
            sortedImages.map((img, rank) => {
              const isSel = selectedImageId === img.id;
              return (
                <div
                  key={img.id}
                  className={`batch-pdf-overlay-interactive batch-pdf-img-hotspot${isSel ? ' is-selected' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectDetected(page.pageIndex, img);
                  }}
                  onContextMenu={(e) => {
                    onSelectDetected(page.pageIndex, img);
                    const payload: SelectedSourceItem = {
                      pageIndex: page.pageIndex,
                      rect: img.rect,
                      label: img.label,
                      isDetected: true,
                      dimsText: `${img.pixelWidth}×${img.pixelHeight}`,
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
                        onClick: () => onInspectSelection(payload),
                      },
                      {
                        key: 'copy-b64',
                        label: '复制图片 Base64',
                        icon: <Copy size={13} />,
                        onClick: () => onCopySelectionBase64(payload),
                      },
                      {
                        key: 'upload-obs',
                        label: '提取并补传至 OBS…',
                        icon: <CloudUpload size={13} />,
                        onClick: () => onOpenUploadSelection(payload),
                      },
                      { type: 'divider' },
                      {
                        key: 'clear-sel',
                        label: '取消选中',
                        icon: <X size={13} />,
                        onClick: onClearSelection,
                      },
                    ]);
                  }}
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
                      left: 0,
                      [img.rect.y < 0.09 ? 'bottom' : 'top']: -24,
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
                    {img.label} · {img.pixelWidth}×{img.pixelHeight}（单击选中）
                  </div>
                </div>
              );
            })}

          {/* 2) 独立兄弟浮层：选中图片完整快捷菜单（zIndex: 220，小窗右侧自动翻转防止右溢遮挡） */}
          {selectedImage &&
            (() => {
              const selPayload: SelectedSourceItem = {
                pageIndex: page.pageIndex,
                rect: selectedImage.rect,
                label: selectedImage.label,
                isDetected: true,
                dimsText: `${selectedImage.pixelWidth}×${selectedImage.pixelHeight}`,
              };
              const alignRight = selectedImage.rect.x > 0.32;
              return (
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    ...FLOAT_BAR_STYLE,
                    ...(alignRight
                      ? {
                          right: `${Math.max(
                            0,
                            (1 - (selectedImage.rect.x + selectedImage.rect.width)) * 100,
                          )}%`,
                        }
                      : { left: `${selectedImage.rect.x * 100}%` }),
                    top:
                      selectedImage.rect.y < 0.09
                        ? `${(selectedImage.rect.y + selectedImage.rect.height) * 100}%`
                        : `${selectedImage.rect.y * 100}%`,
                    transform:
                      selectedImage.rect.y < 0.09
                        ? 'translateY(6px)'
                        : 'translateY(calc(-100% - 6px))',
                  }}
                >
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                    {selectedImage.pixelWidth}×{selectedImage.pixelHeight}
                  </span>
                  <Button
                    size="small"
                    icon={<Maximize2 size={11} />}
                    style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                    onClick={() => onInspectSelection(selPayload)}
                  >
                    放大 / Base64
                  </Button>
                  <Button
                    size="small"
                    icon={<Copy size={11} />}
                    style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                    onClick={() => onCopySelectionBase64(selPayload)}
                  >
                    复制 Base64
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<CloudUpload size={11} />}
                    style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                    onClick={() => onOpenUploadSelection(selPayload)}
                  >
                    补传 OBS
                  </Button>
                  <Button
                    size="small"
                    type="text"
                    icon={<X size={12} />}
                    style={{ width: 20, height: 20, padding: 0 }}
                    onClick={onClearSelection}
                  />
                </div>
              );
            })()}

          {manualCropRect &&
            !cropDraft &&
            (() => {
              const cropPayload: SelectedSourceItem = {
                pageIndex: page.pageIndex,
                rect: manualCropRect,
                label: `手动框选 P${page.pageIndex + 1}`,
                isDetected: false,
                dimsText: `${Math.round(manualCropRect.width * 100)}%×${Math.round(manualCropRect.height * 100)}%`,
              };
              return (
                <div
                  onClick={(e) => e.stopPropagation()}
                  onContextMenu={(e) =>
                    showContextMenu(e, [
                      { type: 'header', label: `手动框选 · P${page.pageIndex + 1}` },
                      {
                        key: 'inspect-crop',
                        label: '放大查看 / 大小与 Base64',
                        icon: <Maximize2 size={13} />,
                        onClick: () => onInspectSelection(cropPayload),
                      },
                      {
                        key: 'copy-crop-b64',
                        label: '复制框选图片 Base64',
                        icon: <Copy size={13} />,
                        onClick: () => onCopySelectionBase64(cropPayload),
                      },
                      {
                        key: 'upload-crop-obs',
                        label: '提取并补传至 OBS…',
                        icon: <CloudUpload size={13} />,
                        onClick: () => onOpenUploadSelection(cropPayload),
                      },
                      { type: 'divider' },
                      {
                        key: 'clear-crop',
                        label: '清除当前框选',
                        icon: <X size={13} />,
                        danger: true,
                        onClick: onClearSelection,
                      },
                    ])
                  }
                  style={{
                    position: 'absolute',
                    left: `${manualCropRect.x * 100}%`,
                    top: `${manualCropRect.y * 100}%`,
                    width: `${manualCropRect.width * 100}%`,
                    height: `${manualCropRect.height * 100}%`,
                    border: '2px solid var(--accent)',
                    background: 'rgba(37, 99, 235, 0.14)',
                    borderRadius: 3,
                    zIndex: 15,
                  }}
                >
                  <div
                    style={{
                      ...FLOAT_BAR_STYLE,
                      ...(manualCropRect.x > 0.35 ? { right: 0 } : { left: 0 }),
                      [manualCropRect.y < 0.09 ? 'bottom' : 'top']: -34,
                    }}
                  >
                    <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink)' }}>
                      手动框选
                    </span>
                    <Button
                      size="small"
                      icon={<Maximize2 size={11} />}
                      style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                      onClick={() => onInspectSelection(cropPayload)}
                    >
                      放大 / Base64
                    </Button>
                    <Button
                      size="small"
                      icon={<Copy size={11} />}
                      style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                      onClick={() => onCopySelectionBase64(cropPayload)}
                    >
                      复制 Base64
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<CloudUpload size={11} />}
                      style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                      onClick={() => onOpenUploadSelection(cropPayload)}
                    >
                      补传 OBS
                    </Button>
                    <Button
                      size="small"
                      type="text"
                      icon={<X size={12} />}
                      style={{ width: 20, height: 20, padding: 0 }}
                      onClick={onClearSelection}
                    />
                  </div>
                </div>
              );
            })()}

          {cropDraft && (
            <div
              className="crop-selection-rect"
              style={{
                left: `${Math.min(cropDraft.startX, cropDraft.currX) * 100}%`,
                top: `${Math.min(cropDraft.startY, cropDraft.currY) * 100}%`,
                width: `${Math.abs(cropDraft.currX - cropDraft.startX) * 100}%`,
                height: `${Math.abs(cropDraft.currY - cropDraft.startY) * 100}%`,
                zIndex: 18,
              }}
            />
          )}
        </div>
      </div>
    );
  },
  areWorkPdfPageItemPropsEqual,
);

WorkPdfPageItem.displayName = 'WorkPdfPageItem';
