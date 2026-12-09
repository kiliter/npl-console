import React, { useMemo } from 'react';
import { Button } from 'antd';
import { Copy, ImagePlus, RotateCcw, Trash2, X, ZoomIn } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import type { PdfDetectedImage } from '../../lib/pdfEngine';
import type { EditorErasedRegion } from './types';

export interface TargetNativeImageLayerProps {
  pageIndex: number;
  images: PdfDetectedImage[];
  pageErasedRegions: EditorErasedRegion[];
  selectedNativeImgId: string | null;
  onSelectNativeImg: (image: PdfDetectedImage | null) => void;
  onInspectTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onCopyTargetImageBase64: (pageIndex: number, image: PdfDetectedImage) => void;
  onExtractTargetImageToShared: (pageIndex: number, image: PdfDetectedImage) => void;
  onDeleteTargetImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onRestoreErasedRegion: (regionId: string) => void;
}

/**
 * 目标新单据原有 PDF 内嵌图片的热区、纯白擦除遮罩层与操作浮层（纯 CSS :hover 零 JS hover state 版）：
 * - 未删除的原生图按面积降序分层（zIndex: 4 + rank），支持单击菜单、右键菜单及 Delete/Backspace 删除；
 * - 已删除区域渲染纯白遮罩层（zIndex: 80，高于原 Canvas 且低于新补入叠层 120+），悬停纯 CSS 显示「恢复原图」；
 * - 选中点击菜单位于同级兄弟层（zIndex: 225），自动避让四边。
 */
export const TargetNativeImageLayer: React.FC<TargetNativeImageLayerProps> = React.memo(
  ({
    pageIndex,
    images,
    pageErasedRegions,
    selectedNativeImgId,
    onSelectNativeImg,
    onInspectTargetImage,
    onCopyTargetImageBase64,
    onExtractTargetImageToShared,
    onDeleteTargetImage,
    onRestoreErasedRegion,
  }) => {
    const { showContextMenu } = useContextMenu();

    const erasedSourceIds = useMemo(() => {
      const set = new Set<string>();
      for (const r of pageErasedRegions) {
        if (r.sourceImageId) set.add(r.sourceImageId);
      }
      return set;
    }, [pageErasedRegions]);

    // 仅对未被删除的原生图渲染检测虚线热区，并按面积从大到小分层
    const visibleImages = useMemo(() => {
      return images
        .filter((img) => !erasedSourceIds.has(img.id))
        .sort((a, b) => {
          const areaA = a.rect.width * a.rect.height;
          const areaB = b.rect.width * b.rect.height;
          if (Math.abs(areaB - areaA) > 1e-7) return areaB - areaA;
          return a.objectIndex - b.objectIndex;
        });
    }, [images, erasedSourceIds]);

    const selectedImg = useMemo(
      () =>
        selectedNativeImgId
          ? visibleImages.find((img) => img.id === selectedNativeImgId) ?? null
          : null,
      [selectedNativeImgId, visibleImages],
    );

    const openNativeContextMenu = (e: React.MouseEvent, img: PdfDetectedImage) => {
      onSelectNativeImg(img);
      showContextMenu(e, [
        {
          type: 'header',
          label: `${img.label} · ${img.pixelWidth}×${img.pixelHeight}`,
        },
        {
          key: 'inspect',
          icon: <ZoomIn size={13} />,
          label: '放大查看 / 大小与 Base64',
          onClick: () => {
            onInspectTargetImage(pageIndex, img);
            onSelectNativeImg(null);
          },
        },
        {
          key: 'copy-b64',
          icon: <Copy size={13} />,
          label: '复制图片 Base64',
          onClick: () => {
            onCopyTargetImageBase64(pageIndex, img);
            onSelectNativeImg(null);
          },
        },
        {
          key: 'to-shared',
          icon: <ImagePlus size={13} />,
          label: '收入共享素材区',
          onClick: () => {
            onExtractTargetImageToShared(pageIndex, img);
            onSelectNativeImg(null);
          },
        },
        { type: 'divider' },
        {
          key: 'delete-native',
          icon: <Trash2 size={13} />,
          label: '删除此原图（纯白擦除）',
          shortcut: 'Del',
          danger: true,
          onClick: () => {
            onDeleteTargetImage(pageIndex, img);
            onSelectNativeImg(null);
          },
        },
      ]);
    };

    return (
      <>
        {/* 1. 未删除的目标原生图热区（纯 CSS :hover 提示 + 单击菜单 + 右键菜单） */}
        {visibleImages.map((img, rank) => {
          const isSelected = selectedNativeImgId === img.id;
          const floatBelow = img.rect.y < 0.12;
          return (
            <div
              key={`target-native-${img.id}`}
              className={`pdf-overlay-interactive editor-native-img-hotspot${isSelected ? ' is-selected' : ''}`}
              onContextMenu={(e) => openNativeContextMenu(e, img)}
              onClick={(e) => {
                e.stopPropagation();
                onSelectNativeImg(isSelected ? null : img);
              }}
              style={{
                position: 'absolute',
                left: `${img.rect.x * 100}%`,
                top: `${img.rect.y * 100}%`,
                width: `${img.rect.width * 100}%`,
                height: `${img.rect.height * 100}%`,
                borderRadius: 3,
                cursor: 'pointer',
                zIndex: 4 + rank,
              }}
            >
              <div
                className="pdf-hover-tip"
                style={{
                  position: 'absolute',
                  left: 0,
                  [floatBelow ? 'bottom' : 'top']: -24,
                  background: 'rgba(15, 23, 42, 0.86)',
                  color: '#ffffff',
                  fontSize: 10,
                  fontWeight: 600,
                  padding: '2px 6px',
                  borderRadius: 4,
                  whiteSpace: 'nowrap',
                  pointerEvents: 'none',
                  zIndex: 215,
                }}
              >
                {img.label} · {img.pixelWidth}×{img.pixelHeight}（点击菜单 · Delete 删除）
              </div>
            </div>
          );
        })}

        {/* 2. 已删除区域的纯白遮罩层（zIndex: 80，纯 CSS :hover 显示恢复按钮） */}
        {pageErasedRegions.map((region) => (
          <div
            key={region.id}
            className="pdf-overlay-interactive editor-erased-region"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) =>
              showContextMenu(e, [
                {
                  type: 'header',
                  label: `已擦除区域${region.label ? ` · ${region.label}` : ''}`,
                },
                {
                  key: 'restore',
                  label: '恢复被擦除的原图',
                  icon: <RotateCcw size={13} />,
                  onClick: () => onRestoreErasedRegion(region.id),
                },
              ])
            }
            style={{
              position: 'absolute',
              left: `${region.x * 100}%`,
              top: `${region.y * 100}%`,
              width: `${region.width * 100}%`,
              height: `${region.height * 100}%`,
              boxSizing: 'border-box',
              zIndex: 80,
            }}
          >
            <button
              type="button"
              className="editor-erased-restore-btn"
              onClick={(e) => {
                e.stopPropagation();
                onRestoreErasedRegion(region.id);
              }}
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                alignItems: 'center',
                gap: 4,
                padding: '2px 7px',
                borderRadius: 999,
                border: '1px solid rgba(225, 29, 72, 0.35)',
                background: 'rgba(255, 255, 255, 0.96)',
                color: '#be123c',
                fontSize: 10.5,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(15, 23, 42, 0.14)',
                zIndex: 85,
              }}
              title={`恢复原图${region.label ? `：${region.label}` : ''}`}
            >
              <RotateCcw size={10} />
              <span>恢复原图</span>
            </button>
          </div>
        ))}

        {/* 3. 未删除原生图的点击菜单（zIndex: 225，含放大、复制 Base64、收入共享区、删除） */}
        {selectedImg &&
          (() => {
            const floatBelow = selectedImg.rect.y < 0.12;
            const alignRight = selectedImg.rect.x > 0.32;
            return (
              <div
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
                  top: floatBelow
                    ? `calc(${(selectedImg.rect.y + selectedImg.rect.height) * 100}% + 6px)`
                    : `calc(${selectedImg.rect.y * 100}% - 36px)`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '3px 5px',
                  borderRadius: 7,
                  background: '#ffffff',
                  border: '1px solid #bae6fd',
                  boxShadow: '0 6px 18px rgba(15, 23, 42, 0.16)',
                  whiteSpace: 'nowrap',
                  pointerEvents: 'auto',
                  zIndex: 225,
                }}
              >
                <Button
                  size="small"
                  type="primary"
                  icon={<ZoomIn size={11} />}
                  style={{ height: 24, fontSize: 11, paddingInline: 7 }}
                  onClick={() => {
                    onInspectTargetImage(pageIndex, selectedImg);
                    onSelectNativeImg(null);
                  }}
                >
                  放大
                </Button>
                <Button
                  size="small"
                  icon={<Copy size={11} />}
                  style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                  onClick={() => {
                    onCopyTargetImageBase64(pageIndex, selectedImg);
                    onSelectNativeImg(null);
                  }}
                >
                  Base64
                </Button>
                <Button
                  size="small"
                  icon={<ImagePlus size={11} />}
                  style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                  onClick={() => {
                    onExtractTargetImageToShared(pageIndex, selectedImg);
                    onSelectNativeImg(null);
                  }}
                >
                  收入共享
                </Button>
                <Button
                  size="small"
                  danger
                  type="primary"
                  icon={<Trash2 size={11} />}
                  style={{ height: 24, fontSize: 11, paddingInline: 7 }}
                  onClick={() => {
                    onDeleteTargetImage(pageIndex, selectedImg);
                    onSelectNativeImg(null);
                  }}
                >
                  删除
                </Button>
                <Button
                  size="small"
                  type="text"
                  icon={<X size={12} />}
                  style={{ width: 22, height: 22, padding: 0 }}
                  onClick={() => onSelectNativeImg(null)}
                />
              </div>
            );
          })()}
      </>
    );
  },
);

TargetNativeImageLayer.displayName = 'TargetNativeImageLayer';
