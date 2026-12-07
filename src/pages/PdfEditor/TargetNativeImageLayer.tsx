import React, { useMemo, useState } from 'react';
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
 * 目标新单据原有 PDF 内嵌图片的热区、纯白擦除遮罩层与操作浮层：
 * - 未删除的原生图按面积降序分层（zIndex: 4 + rank），支持单击菜单、右键菜单及 Delete/Backspace 删除；
 * - 已删除区域渲染纯白遮罩层（zIndex: 80，高于原 Canvas 且低于新补入叠层 120+），不再显示原虚线框，悬停可点击「恢复原图」；
 * - 浮层位于热区外同级兄弟层（zIndex: 215/225），自动避让四边。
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
    const [hoveredImgId, setHoveredImgId] = useState<string | null>(null);
    const [hoveredErasedId, setHoveredErasedId] = useState<string | null>(null);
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

    const hoveredImg = useMemo(
      () => (hoveredImgId ? visibleImages.find((img) => img.id === hoveredImgId) ?? null : null),
      [hoveredImgId, visibleImages],
    );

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
        {/* 1. 未删除的目标原生图热区（支持单击菜单 + 统一全局右键菜单） */}
        {visibleImages.map((img, rank) => {
          const isSelected = selectedNativeImgId === img.id;
          const isHovered = hoveredImgId === img.id;
          return (
            <div
              key={`target-native-${img.id}`}
              onMouseEnter={() => setHoveredImgId(img.id)}
              onMouseLeave={() => setHoveredImgId((prev) => (prev === img.id ? null : prev))}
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
                border: isSelected
                  ? '1.5px solid #0284c7'
                  : isHovered
                    ? '1.5px dashed #0284c7'
                    : '1px dashed rgba(2, 132, 199, 0.22)',
                background: isSelected
                  ? 'rgba(2, 132, 199, 0.08)'
                  : isHovered
                    ? 'rgba(2, 132, 199, 0.05)'
                    : 'transparent',
                transition: 'border-color 0.1s, background-color 0.1s',
                zIndex: 4 + rank,
              }}
            />
          );
        })}

        {/* 2. 已删除区域的纯白遮罩层（zIndex: 80，所见即所得，高于原 Canvas，低于新补入叠层 120+） */}
        {pageErasedRegions.map((region) => {
          const isHovered = hoveredErasedId === region.id;
          return (
            <div
              key={region.id}
              onMouseEnter={() => setHoveredErasedId(region.id)}
              onMouseLeave={() =>
                setHoveredErasedId((prev) => (prev === region.id ? null : prev))
              }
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
                background: '#ffffff',
                border: isHovered ? '1px dashed rgba(225, 29, 72, 0.45)' : 'none',
                boxSizing: 'border-box',
                zIndex: 80,
              }}
            >
              {isHovered && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRestoreErasedRegion(region.id);
                  }}
                  style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    display: 'inline-flex',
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
              )}
            </div>
          );
        })}

        {/* 3. 未删除原生图的 Hover 提示浮层（zIndex: 215） */}
        {hoveredImg &&
          selectedNativeImgId !== hoveredImg.id &&
          (() => {
            const floatBelow = hoveredImg.rect.y < 0.12;
            return (
              <div
                style={{
                  position: 'absolute',
                  left: `${Math.min(hoveredImg.rect.x, 0.56) * 100}%`,
                  top: floatBelow
                    ? `calc(${(hoveredImg.rect.y + hoveredImg.rect.height) * 100}% + 4px)`
                    : `calc(${hoveredImg.rect.y * 100}% - 24px)`,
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
                {hoveredImg.label} · {hoveredImg.pixelWidth}×{hoveredImg.pixelHeight}（点击菜单 · Delete 删除）
              </div>
            );
          })()}

        {/* 4. 未删除原生图的点击菜单（zIndex: 225，含放大、复制 Base64、收入共享区、删除） */}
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
