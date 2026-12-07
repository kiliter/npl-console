import React from 'react';
import { Button, Dropdown, Space, Tag, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import {
  Copy,
  CopyPlus,
  FlipHorizontal2,
  RotateCw,
  Sparkles,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import {
  PDF_PAGE_KIND_META,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
  type PlacedOverlay,
} from '../../lib/pdfEngine';
import { PdfPageCanvas } from '../../components/Pdf';
import { TargetNativeImageLayer } from './TargetNativeImageLayer';
import type { EditorErasedRegion, SelectedTargetNativeImg, SharedMaterial } from './types';

export interface EditorTargetPageItemProps {
  pdfBytes: Uint8Array;
  docToken: number;
  page: PdfAnalyzedPage;
  totalPages: number;
  activePage: number; // 1-based
  zoomScale: number;
  isPadded: boolean;
  pageOverlays: PlacedOverlay[];
  pageErasedRegions: EditorErasedRegion[];
  assetMap: Map<string, SharedMaterial>;
  selectedOverlayId: string | null;
  selectedTargetNativeImg: SelectedTargetNativeImg | null;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  setWrapperRef: (pageIndex: number, el: HTMLDivElement | null) => void;
  setPaperRef: (pageIndex: number, el: HTMLDivElement | null) => void;
  onRotatePage: (pageIndex: number) => void;
  onDuplicatePage: (pageIndex: number) => void;
  onSelectOverlay: (overlayId: string | null, assetId?: string | null) => void;
  onSelectTargetNativeImg: (sel: SelectedTargetNativeImg | null) => void;
  onStartOverlayDrag: (
    e: React.PointerEvent,
    overlay: PlacedOverlay,
    mode: 'move' | 'resize',
  ) => void;
  onInspectOverlay: (overlay: PlacedOverlay) => void;
  onFlipOverlayHorizontal: (overlayId: string) => void;
  onDuplicateOverlay: (overlayId: string) => void;
  onToggleOverlayWhiteBg: (overlay: PlacedOverlay) => void;
  onDeleteOverlay: (overlayId: string) => void;
  onInspectTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onCopyTargetImageBase64: (pageIndex: number, image: PdfDetectedImage) => void;
  onExtractTargetImageToShared: (pageIndex: number, image: PdfDetectedImage) => void;
  onDeleteTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onRestoreErasedRegion: (regionId: string) => void;
  onPageRendered: () => void;
}

export const EditorTargetPageItem: React.FC<EditorTargetPageItemProps> = React.memo(
  ({
    pdfBytes,
    docToken,
    page,
    totalPages,
    activePage,
    zoomScale,
    isPadded,
    pageOverlays,
    pageErasedRegions,
    assetMap,
    selectedOverlayId,
    selectedTargetNativeImg,
    scrollRootRef,
    setWrapperRef,
    setPaperRef,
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
    onPageRendered,
  }) => {
    const selectedNativeImgId =
      selectedTargetNativeImg?.pageIndex === page.pageIndex
        ? selectedTargetNativeImg.image.id
        : null;

    const kindMeta = PDF_PAGE_KIND_META[page.kind];
    const expectedW = Math.max(140, Math.round(page.widthPt * zoomScale));
    const expectedH = Math.max(180, Math.round(page.heightPt * zoomScale));
    const isCurrentPage = activePage === page.pageIndex + 1;

    const buildOverlayMenu = (ov: PlacedOverlay): MenuProps['items'] => {
      const linkedAsset = assetMap.get(ov.assetId);
      const isWhiteBgRemoved = linkedAsset?.removeWhiteBg ?? false;
      return [
        {
          key: 'inspect',
          icon: <ZoomIn size={13} />,
          label: '放大查看 / 大小与 Base64',
          onClick: () => onInspectOverlay(ov),
        },
        {
          key: 'flip-h',
          icon: <FlipHorizontal2 size={13} />,
          label: '水平镜像',
          onClick: () => onFlipOverlayHorizontal(ov.id),
        },
        {
          key: 'duplicate',
          icon: <Copy size={13} />,
          label: '复制一份',
          onClick: () => onDuplicateOverlay(ov.id),
        },
        {
          key: 'toggle-bg',
          icon: <Sparkles size={13} />,
          label: isWhiteBgRemoved ? '关闭透明去背（恢复原底色）' : '开启透明去背',
          onClick: () => onToggleOverlayWhiteBg(ov),
        },
        { type: 'divider' },
        {
          key: 'delete',
          icon: <Trash2 size={13} />,
          label: '删除此补入图',
          danger: true,
          onClick: () => onDeleteOverlay(ov.id),
        },
      ];
    };

    return (
      <div
        ref={(el) => setWrapperRef(page.pageIndex, el)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          minWidth: '100%',
          width: 'max-content',
        }}
      >
        {/* 页面类型标头 */}
        <div
          style={{
            width: expectedW,
            maxWidth: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 6,
            background: isCurrentPage ? 'var(--bg-panel-solid)' : '#ffffff',
            border: `1px solid ${isCurrentPage ? 'var(--accent-border)' : 'var(--line)'}`,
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

          <Space size={3}>
            {pageOverlays.length > 0 && (
              <Tag color="success" style={{ margin: 0, fontSize: 10.5 }}>
                已补 {pageOverlays.length}
              </Tag>
            )}
            {pageErasedRegions.length > 0 && (
              <Tag color="error" style={{ margin: 0, fontSize: 10.5 }}>
                已删 {pageErasedRegions.length}
              </Tag>
            )}
            <Tooltip title="顺时针旋转此页 90°">
              <Button
                size="small"
                type="text"
                style={{ width: 22, height: 22, padding: 0 }}
                icon={<RotateCw size={11} />}
                onClick={() => onRotatePage(page.pageIndex)}
              />
            </Tooltip>
            <Tooltip title="复制此页">
              <Button
                size="small"
                type="text"
                style={{ width: 22, height: 22, padding: 0 }}
                icon={<CopyPlus size={11} />}
                onClick={() => onDuplicatePage(page.pageIndex)}
              />
            </Tooltip>
          </Space>
        </div>

        {/* 目标白纸容器 */}
        <div
          ref={(el) => setPaperRef(page.pageIndex, el)}
          className="a4-paper"
          style={{
            width: expectedW,
            height: expectedH,
            overflow: 'visible',
            zIndex: 2,
            userSelect: 'none',
          }}
          onClick={() => {
            onSelectOverlay(null);
            onSelectTargetNativeImg(null);
          }}
        >
          <PdfPageCanvas
            bytes={pdfBytes}
            docToken={docToken}
            pageIndex={page.pageIndex}
            widthPt={page.widthPt}
            heightPt={page.heightPt}
            zoom={zoomScale}
            scrollRootRef={scrollRootRef}
            activePageIndex={activePage - 1}
            onRendered={onPageRendered}
          />

          <TargetNativeImageLayer
            pageIndex={page.pageIndex}
            images={page.images}
            pageErasedRegions={pageErasedRegions}
            selectedNativeImgId={selectedNativeImgId}
            onSelectNativeImg={(img) => {
              if (img) onSelectOverlay(null);
              onSelectTargetNativeImg(img ? { pageIndex: page.pageIndex, image: img } : null);
            }}
            onInspectTargetImage={onInspectTargetImage}
            onCopyTargetImageBase64={onCopyTargetImageBase64}
            onExtractTargetImageToShared={onExtractTargetImageToShared}
            onDeleteTargetImage={onDeleteTargetImage}
            onRestoreErasedRegion={onRestoreErasedRegion}
          />

          {/* 已注入补入叠加层（层级 zIndex: 120+，拖拽移动/缩放 + 统一右键/浮标操作菜单） */}
          {pageOverlays.map((ov) => {
            const selected = selectedOverlayId === ov.id;
            return (
              <Dropdown
                key={ov.id}
                trigger={['contextMenu']}
                menu={{ items: buildOverlayMenu(ov) }}
              >
                <div
                  data-dst-anchor={ov.assetId}
                  onPointerDown={(e) => {
                    if (e.button === 0) {
                      onSelectTargetNativeImg(null);
                      onStartOverlayDrag(e, ov, 'move');
                    }
                  }}
                  onContextMenu={() => {
                    onSelectTargetNativeImg(null);
                    onSelectOverlay(ov.id, ov.assetId);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectTargetNativeImg(null);
                    onSelectOverlay(ov.id, ov.assetId);
                  }}
                  style={{
                    position: 'absolute',
                    left: `${ov.x * 100}%`,
                    top: `${ov.y * 100}%`,
                    width: `${ov.width * 100}%`,
                    height: `${ov.height * 100}%`,
                    border: selected ? '2px solid var(--accent)' : '1.5px dashed var(--ok)',
                    background: selected
                      ? 'rgba(37, 99, 235, 0.08)'
                      : 'rgba(5, 150, 105, 0.03)',
                    borderRadius: 3,
                    cursor: 'move',
                    boxShadow: selected ? '0 0 0 2px rgba(37, 99, 235, 0.18)' : 'none',
                    zIndex: selected ? 140 : 120,
                  }}
                >
                  <img
                    src={ov.dataUrl}
                    alt={ov.label}
                    draggable={false}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'fill',
                      pointerEvents: 'none',
                      display: 'block',
                    }}
                  />

                  {selected ? (
                    <>
                      <div
                        style={{
                          position: 'absolute',
                          [ov.y < 0.08 ? 'bottom' : 'top']: -25,
                          left: 0,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 3,
                          background: 'var(--accent)',
                          color: '#ffffff',
                          borderRadius: 4,
                          padding: '2px 5px',
                          fontSize: 10,
                          fontWeight: 700,
                          whiteSpace: 'nowrap',
                          zIndex: 160,
                        }}
                      >
                        <span
                          style={{ maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis' }}
                        >
                          {ov.label}
                        </span>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectOverlay(ov);
                          }}
                          style={{
                            border: 'none',
                            background: 'rgba(255,255,255,0.22)',
                            color: '#ffffff',
                            borderRadius: 3,
                            cursor: 'pointer',
                            padding: '1px 4px',
                            lineHeight: 1.2,
                            display: 'inline-flex',
                            alignItems: 'center',
                          }}
                          title="放大查看 / 大小与 Base64"
                        >
                          <ZoomIn size={10} />
                        </button>
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteOverlay(ov.id);
                          }}
                          style={{
                            border: 'none',
                            background: 'rgba(255,255,255,0.22)',
                            color: '#ffffff',
                            borderRadius: 3,
                            cursor: 'pointer',
                            padding: '0 4px',
                            lineHeight: 1.3,
                          }}
                          title="移除此补入对象"
                        >
                          ×
                        </button>
                      </div>
                      <div
                        onPointerDown={(e) => {
                          if (e.button === 0) onStartOverlayDrag(e, ov, 'resize');
                        }}
                        style={{
                          position: 'absolute',
                          right: -6,
                          bottom: -6,
                          width: 13,
                          height: 13,
                          borderRadius: 3,
                          background: '#ffffff',
                          border: '2px solid var(--accent)',
                          cursor: 'nwse-resize',
                          boxShadow: '0 2px 6px rgba(15, 23, 42, 0.2)',
                        }}
                        title="拖拽缩放尺寸"
                      />
                    </>
                  ) : null}
                </div>
              </Dropdown>
            );
          })}
        </div>
      </div>
    );
  },
);

EditorTargetPageItem.displayName = 'EditorTargetPageItem';
