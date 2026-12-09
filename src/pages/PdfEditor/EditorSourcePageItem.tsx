import React, { useCallback, useMemo } from 'react';
import { Button, Space, Tag, Tooltip } from 'antd';
import {
  ArrowRight,
  CheckSquare,
  Copy,
  Crop,
  Image as ImageIcon,
  ImagePlus,
  Sparkles,
  Square,
  X,
  ZoomIn,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import {
  canUseMacOffscreenGpu,
  PDF_PAGE_KIND_META,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import { PdfPageCanvas } from '../../components/Pdf';
import type { CropDraftState, SharedMaterial } from './types';

const EVICT_DISTANCE = 5;

export interface EditorSourcePageItemProps {
  pdfBytes: Uint8Array;
  docToken: number;
  page: PdfAnalyzedPage;
  totalPages: number;
  activePage: number; // 1-based
  zoomScale: number;
  isPadded: boolean;
  manualCropMode: boolean;
  extracting: boolean;
  pageAnchors: SharedMaterial[];
  activeAssetId: string | null;
  selectedIndexMap: Map<string, number>;
  selectedCount: number;
  pageDraft: CropDraftState | null;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  setWrapperRef: (pageIndex: number, el: HTMLDivElement | null) => void;
  setPaperRef: (pageIndex: number, el: HTMLDivElement | null) => void;
  onPointerDown: (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (pageIndex: number) => void;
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
  onToggleManualCrop: () => void;
  onPageRendered: () => void;
}

function areEditorSourcePageItemPropsEqual(
  prev: EditorSourcePageItemProps,
  next: EditorSourcePageItemProps,
): boolean {
  if (
    prev.pdfBytes !== next.pdfBytes ||
    prev.docToken !== next.docToken ||
    prev.page !== next.page ||
    prev.totalPages !== next.totalPages ||
    prev.zoomScale !== next.zoomScale ||
    prev.isPadded !== next.isPadded ||
    prev.manualCropMode !== next.manualCropMode ||
    prev.extracting !== next.extracting ||
    prev.pageAnchors !== next.pageAnchors ||
    prev.selectedIndexMap !== next.selectedIndexMap ||
    prev.selectedCount !== next.selectedCount ||
    prev.pageDraft !== next.pageDraft ||
    prev.scrollRootRef !== next.scrollRootRef ||
    prev.setWrapperRef !== next.setWrapperRef ||
    prev.setPaperRef !== next.setPaperRef ||
    prev.onPointerDown !== next.onPointerDown ||
    prev.onPointerMove !== next.onPointerMove ||
    prev.onPointerUp !== next.onPointerUp ||
    prev.onClickSourceImage !== next.onClickSourceImage ||
    prev.onClearSelection !== next.onClearSelection ||
    prev.onExtractSingleImage !== next.onExtractSingleImage ||
    prev.onInspectSourceImage !== next.onInspectSourceImage ||
    prev.onCopySourceImageBase64 !== next.onCopySourceImageBase64 ||
    prev.onSelectActiveAsset !== next.onSelectActiveAsset ||
    prev.onToggleManualCrop !== next.onToggleManualCrop ||
    prev.onPageRendered !== next.onPageRendered
  ) {
    return false;
  }

  if (prev.activeAssetId !== next.activeAssetId) {
    const prevHasAnchor =
      prev.activeAssetId !== null && prev.pageAnchors.some((a) => a.id === prev.activeAssetId);
    const nextHasAnchor =
      next.activeAssetId !== null && next.pageAnchors.some((a) => a.id === next.activeAssetId);
    if (prevHasAnchor || nextHasAnchor) return false;
  }

  const pageNum = next.page.pageIndex + 1;
  const prevIsActive = prev.activePage === pageNum;
  const nextIsActive = next.activePage === pageNum;
  if (prevIsActive !== nextIsActive) return false;

  const knownMacResident =
    next.totalPages > 0 && next.totalPages <= 32 && canUseMacOffscreenGpu();
  if (!knownMacResident) {
    const prevInKeep = Math.abs(prev.activePage - pageNum) <= EVICT_DISTANCE;
    const nextInKeep = Math.abs(next.activePage - pageNum) <= EVICT_DISTANCE;
    if (prevInKeep !== nextInKeep) return false;
  }

  return true;
}

export const EditorSourcePageItem: React.FC<EditorSourcePageItemProps> = React.memo(
  ({
    pdfBytes,
    docToken,
    page,
    totalPages,
    activePage,
    zoomScale,
    isPadded,
    manualCropMode,
    extracting,
    pageAnchors,
    activeAssetId,
    selectedIndexMap,
    selectedCount,
    pageDraft,
    scrollRootRef,
    setWrapperRef,
    setPaperRef,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onClickSourceImage,
    onClearSelection,
    onExtractSingleImage,
    onInspectSourceImage,
    onCopySourceImageBase64,
    onSelectActiveAsset,
    onToggleManualCrop,
    onPageRendered,
  }) => {
    const { showContextMenu } = useContextMenu();

    // 热区按归一化面积从大到小排序：大图在底层，小图永远压在大图之上
    const sortedImages = useMemo(() => {
      return [...page.images].sort((a, b) => {
        const areaA = a.rect.width * a.rect.height;
        const areaB = b.rect.width * b.rect.height;
        if (Math.abs(areaB - areaA) > 1e-7) return areaB - areaA;
        return a.objectIndex - b.objectIndex;
      });
    }, [page.images]);

    const singleSelectedImg = useMemo(() => {
      if (selectedCount !== 1) return null;
      return sortedImages.find((img) => selectedIndexMap.has(img.id)) ?? null;
    }, [selectedCount, sortedImages, selectedIndexMap]);

    const kindMeta = PDF_PAGE_KIND_META[page.kind];
    const expectedW = Math.max(140, Math.round(page.widthPt * zoomScale));
    const expectedH = Math.max(180, Math.round(page.heightPt * zoomScale));
    const isCurrentPage = activePage === page.pageIndex + 1;

    const bindWrapperRef = useCallback(
      (el: HTMLDivElement | null) => setWrapperRef(page.pageIndex, el),
      [page.pageIndex, setWrapperRef],
    );

    const bindPaperRef = useCallback(
      (el: HTMLDivElement | null) => setPaperRef(page.pageIndex, el),
      [page.pageIndex, setPaperRef],
    );

    const openSourcePageMenu = (e: React.MouseEvent) => {
      showContextMenu(e, [
        {
          type: 'header',
          label: `老单 P${page.pageIndex + 1}/${totalPages} · ${kindMeta.label} (${page.images.length} 图)`,
        },
        {
          key: 'toggle-crop',
          label: manualCropMode ? '退出手动框选模式' : '开启手动框选区域',
          icon: <Crop size={13} />,
          onClick: onToggleManualCrop,
        },
        selectedCount > 0
          ? {
              key: 'clear-sel',
              label: `清空当前已选 (${selectedCount} 张)`,
              icon: <X size={13} />,
              shortcut: 'Esc',
              onClick: onClearSelection,
            }
          : null,
      ]);
    };

    const openSourceImageMenu = (e: React.MouseEvent, img: PdfDetectedImage) => {
      const isSelected = selectedIndexMap.has(img.id);
      const label = `P${page.pageIndex + 1} · ${img.label}`;
      const sourceKey = `old-img:${page.pageIndex}:${img.id}`;
      showContextMenu(e, [
        {
          type: 'header',
          label: `${img.label} · ${img.pixelWidth}×${img.pixelHeight}`,
        },
        {
          key: 'extract-insert',
          label: '提取并插入右侧新单',
          icon: <ArrowRight size={13} />,
          disabled: extracting,
          onClick: () =>
            onExtractSingleImage(page.pageIndex, img.rect, label, {
              removeWhiteBg: false,
              autoInsert: true,
              sourceKey,
            }),
        },
        {
          key: 'extract-nobg',
          label: '透明去背并插入右侧新单',
          icon: <Sparkles size={13} />,
          disabled: extracting,
          onClick: () =>
            onExtractSingleImage(page.pageIndex, img.rect, label, {
              removeWhiteBg: true,
              autoInsert: true,
              sourceKey,
            }),
        },
        {
          key: 'to-shared-only',
          label: '仅收入共享素材区',
          icon: <ImagePlus size={13} />,
          disabled: extracting,
          onClick: () =>
            onExtractSingleImage(page.pageIndex, img.rect, label, {
              removeWhiteBg: false,
              autoInsert: false,
              sourceKey,
            }),
        },
        { type: 'divider' },
        {
          key: 'toggle-multi',
          label: isSelected ? '从多选中移出' : '加入批量多选队列',
          icon: isSelected ? <CheckSquare size={13} /> : <Square size={13} />,
          onClick: () => onClickSourceImage(page.pageIndex, img, true),
        },
        { type: 'divider' },
        {
          key: 'inspect',
          label: '放大查看 / 大小与 Base64',
          icon: <ZoomIn size={13} />,
          onClick: () => onInspectSourceImage(page.pageIndex, img),
        },
        {
          key: 'copy-b64',
          label: '复制图片 Base64',
          icon: <Copy size={13} />,
          onClick: () => onCopySourceImageBase64(page.pageIndex, img),
        },
      ]);
    };

    return (
      <div
        ref={bindWrapperRef}
        className={`editor-page-item${isCurrentPage ? ' is-current-page' : ''}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          minWidth: '100%',
          width: 'max-content',
          contain: 'layout style',
        }}
      >
        {/* 每页类型标头（高亮态由外层 .is-current-page DOM class 驱动，滚动跨页零 React 重渲染） */}
        <div
          className="editor-page-item-hd"
          onContextMenu={openSourcePageMenu}
          style={{
            width: expectedW,
            maxWidth: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 6,
          }}
        >
          <Space size={6}>
            <span className="mono" style={{ fontWeight: 800, fontSize: 11.5 }}>
              P{page.pageIndex + 1}/{totalPages}
            </span>
            <Tag color={kindMeta.color} style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
              {kindMeta.label}
            </Tag>
            {isPadded && (
              <Tag color="success" style={{ margin: 0, fontSize: 10.5 }}>
                补
              </Tag>
            )}
          </Space>
          <Tag
            color={page.images.length > 0 ? 'geekblue' : 'default'}
            icon={<ImageIcon size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />}
            style={{ margin: 0, fontSize: 10.5 }}
          >
            {page.images.length} 图
          </Tag>
        </div>

        {/* 白纸容器 */}
        <div
          ref={bindPaperRef}
          className="a4-paper"
          style={{
            width: expectedW,
            height: expectedH,
            overflow: 'visible',
            cursor: extracting ? 'wait' : manualCropMode ? 'crosshair' : 'default',
            userSelect: 'none',
            zIndex: 2,
          }}
          onClick={() => {
            if (!manualCropMode) onClearSelection();
          }}
          onContextMenu={openSourcePageMenu}
          onPointerDown={(e) => onPointerDown(page.pageIndex, e)}
          onPointerMove={(e) => onPointerMove(page.pageIndex, e)}
          onPointerUp={() => onPointerUp(page.pageIndex)}
          onPointerCancel={() => onPointerUp(page.pageIndex)}
        >
          <PdfPageCanvas
            bytes={pdfBytes}
            docToken={docToken}
            pageIndex={page.pageIndex}
            widthPt={page.widthPt}
            heightPt={page.heightPt}
            totalPages={totalPages}
            zoom={zoomScale}
            scrollRootRef={scrollRootRef}
            activePageIndex={activePage - 1}
            onRendered={onPageRendered}
          />

          {/* 已提取锚点框（SVG 流光连线起点） */}
          {pageAnchors.map((a) => (
            <div
              key={a.id}
              data-src-anchor={a.id}
              onClick={(e) => {
                e.stopPropagation();
                onSelectActiveAsset(a.id);
              }}
              style={{
                position: 'absolute',
                left: `${a.sourceRect!.x * 100}%`,
                top: `${a.sourceRect!.y * 100}%`,
                width: `${a.sourceRect!.width * 100}%`,
                height: `${a.sourceRect!.height * 100}%`,
                border: activeAssetId === a.id ? '2px solid var(--ok)' : '1.5px dashed var(--ok)',
                background: 'rgba(5, 150, 105, 0.07)',
                borderRadius: 3,
                pointerEvents: 'none',
                zIndex: 4,
              }}
            />
          ))}

          {/* PDF 真实内嵌图片热区：纯 CSS :hover 驱动，零 JS hover state 重渲染 */}
          {!manualCropMode &&
            sortedImages.map((img, rank) => {
              const isSelected = selectedIndexMap.has(img.id);
              const floatBelow = img.rect.y < 0.12;

              return (
                <div
                  key={img.id}
                  className={`pdf-overlay-interactive editor-src-img-hotspot${isSelected ? ' is-selected' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClickSourceImage(page.pageIndex, img, e.ctrlKey || e.metaKey);
                  }}
                  onContextMenu={(e) => openSourceImageMenu(e, img)}
                  style={{
                    position: 'absolute',
                    left: `${img.rect.x * 100}%`,
                    top: `${img.rect.y * 100}%`,
                    width: `${img.rect.width * 100}%`,
                    height: `${img.rect.height * 100}%`,
                    borderRadius: 3,
                    cursor: 'pointer',
                    boxShadow: isSelected ? '0 0 0 2px rgba(37, 99, 235, 0.22)' : 'none',
                    zIndex: 10 + rank,
                  }}
                >
                  <div
                    className="pdf-hover-tip"
                    style={{
                      position: 'absolute',
                      left: 0,
                      [floatBelow ? 'bottom' : 'top']: -24,
                      background: 'rgba(15, 23, 42, 0.88)',
                      color: '#ffffff',
                      fontSize: 10,
                      fontWeight: 600,
                      padding: '2px 6px',
                      borderRadius: 4,
                      whiteSpace: 'nowrap',
                      pointerEvents: 'none',
                      zIndex: 220,
                    }}
                  >
                    {img.label} · {img.pixelWidth}×{img.pixelHeight}（单击菜单 · Ctrl/⌘ 多选）
                  </div>
                </div>
              );
            })}

          {/* 独立同级兄弟浮层：右上角多选序号徽标（zIndex: 210） */}
          {!manualCropMode &&
            sortedImages.map((img) => {
              const orderNum = selectedIndexMap.get(img.id);
              if (orderNum === undefined) return null;
              return (
                <div
                  key={`badge-${img.id}`}
                  className="mono"
                  style={{
                    position: 'absolute',
                    left: `${(img.rect.x + img.rect.width) * 100}%`,
                    top: `${img.rect.y * 100}%`,
                    transform: 'translate(-50%, -50%)',
                    minWidth: 20,
                    height: 20,
                    padding: '0 5px',
                    borderRadius: 10,
                    background: 'var(--accent)',
                    color: '#ffffff',
                    border: '2px solid #ffffff',
                    boxShadow: '0 2px 6px rgba(15, 23, 42, 0.28)',
                    fontSize: 11,
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    lineHeight: 1,
                    pointerEvents: 'none',
                    zIndex: 210,
                  }}
                >
                  {orderNum}
                </div>
              );
            })}

          {/* 独立同级兄弟浮层：单选紧凑操作菜单（含提取插入、去背插入、放大/Base64、复制 Base64） */}
          {!manualCropMode &&
            singleSelectedImg &&
            (() => {
              const floatBelow = singleSelectedImg.rect.y < 0.12;
              const alignRight = singleSelectedImg.rect.x > 0.35;
              return (
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    ...(alignRight
                      ? {
                          right: `${Math.max(
                            0,
                            (1 - (singleSelectedImg.rect.x + singleSelectedImg.rect.width)) * 100,
                          )}%`,
                        }
                      : { left: `${singleSelectedImg.rect.x * 100}%` }),
                    top: floatBelow
                      ? `calc(${(singleSelectedImg.rect.y + singleSelectedImg.rect.height) * 100}% + 6px)`
                      : `calc(${singleSelectedImg.rect.y * 100}% - 36px)`,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '3px 5px',
                    borderRadius: 7,
                    background: '#ffffff',
                    border: '1px solid var(--accent-border)',
                    boxShadow: '0 6px 18px rgba(15, 23, 42, 0.18)',
                    whiteSpace: 'nowrap',
                    pointerEvents: 'auto',
                    zIndex: 230,
                  }}
                >
                  <Button
                    size="small"
                    type="primary"
                    loading={extracting}
                    style={{ height: 24, fontSize: 11, paddingInline: 7 }}
                    onClick={() =>
                      onExtractSingleImage(
                        page.pageIndex,
                        singleSelectedImg.rect,
                        `P${page.pageIndex + 1} · ${singleSelectedImg.label}`,
                        {
                          removeWhiteBg: false,
                          autoInsert: true,
                          sourceKey: `old-img:${page.pageIndex}:${singleSelectedImg.id}`,
                        },
                      )
                    }
                  >
                    提取插入右侧
                  </Button>
                  <Button
                    size="small"
                    loading={extracting}
                    style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                    onClick={() =>
                      onExtractSingleImage(
                        page.pageIndex,
                        singleSelectedImg.rect,
                        `P${page.pageIndex + 1} · ${singleSelectedImg.label}`,
                        {
                          removeWhiteBg: true,
                          autoInsert: true,
                          sourceKey: `old-img:${page.pageIndex}:${singleSelectedImg.id}`,
                        },
                      )
                    }
                  >
                    去背插入
                  </Button>
                  <Tooltip title="放大预览 / 查看大小与 Base64">
                    <Button
                      size="small"
                      icon={<ZoomIn size={11} />}
                      style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                      onClick={() => onInspectSourceImage(page.pageIndex, singleSelectedImg)}
                    >
                      放大
                    </Button>
                  </Tooltip>
                  <Tooltip title="复制图片 Base64">
                    <Button
                      size="small"
                      icon={<Copy size={11} />}
                      style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                      onClick={() => onCopySourceImageBase64(page.pageIndex, singleSelectedImg)}
                    >
                      Base64
                    </Button>
                  </Tooltip>
                  <Button
                    size="small"
                    type="text"
                    icon={<X size={12} />}
                    style={{ width: 22, height: 22, padding: 0 }}
                    onClick={onClearSelection}
                  />
                </div>
              );
            })()}

          {/* 手动框选拖拽选框 */}
          {pageDraft && (
            <div
              className="crop-selection-rect"
              style={{
                left: `${Math.min(pageDraft.startX, pageDraft.currX) * 100}%`,
                top: `${Math.min(pageDraft.startY, pageDraft.currY) * 100}%`,
                width: `${Math.abs(pageDraft.currX - pageDraft.startX) * 100}%`,
                height: `${Math.abs(pageDraft.currY - pageDraft.startY) * 100}%`,
                zIndex: 240,
              }}
            />
          )}
        </div>
      </div>
    );
  },
  areEditorSourcePageItemPropsEqual,
);

EditorSourcePageItem.displayName = 'EditorSourcePageItem';
