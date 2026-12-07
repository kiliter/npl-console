import React, { useMemo, useRef, useState } from 'react';
import { Button, Space, Switch, Tag, Tooltip } from 'antd';
import {
  ArrowRight,
  Copy,
  Crosshair,
  ImagePlus,
  Layers,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { copyTextToClipboard } from '../../lib/platform';
import { useToastActions } from '../../store/appStore';
import type { PlacedOverlay } from '../../lib/pdfEngine';
import type { SharedMaterial } from './types';

export interface EditorSharedPaneProps {
  midColRef: React.RefObject<HTMLDivElement | null>;
  assets: SharedMaterial[];
  displayedOverlays: PlacedOverlay[];
  activeAssetId: string | null;
  newPage: number;
  hasTargetDoc: boolean;
  selectedSourceCount: number;
  extracting: boolean;
  onBatchExtractSelected: (removeWhiteBg: boolean) => void;
  onClearSourceSelection: () => void;
  onImportLocalImage: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSelectAsset: (asset: SharedMaterial) => void;
  onLocateAsset: (asset: SharedMaterial) => void;
  onInspectAsset: (asset: SharedMaterial) => void;
  onToggleWhiteBg: (assetId: string, nextFlag: boolean) => void;
  onInsertAssetToTarget: (asset: SharedMaterial) => void;
  onRemoveAsset: (assetId: string) => void;
  onClearAssets: () => void;
}

export const EditorSharedPane: React.FC<EditorSharedPaneProps> = React.memo(
  ({
    midColRef,
    assets,
    displayedOverlays,
    activeAssetId,
    newPage,
    hasTargetDoc,
    selectedSourceCount,
    extracting,
    onBatchExtractSelected,
    onClearSourceSelection,
    onImportLocalImage,
    onSelectAsset,
    onLocateAsset,
    onInspectAsset,
    onToggleWhiteBg,
    onInsertAssetToTarget,
    onRemoveAsset,
    onClearAssets,
  }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [hoveredThumbId, setHoveredThumbId] = useState<string | null>(null);
    const { showContextMenu } = useContextMenu();
    const { showToast } = useToastActions();

    const copyAssetBase64 = (asset: SharedMaterial) => {
      const pure = asset.dataUrl.replace(/^data:[^;]+;base64,/, '');
      void copyTextToClipboard(pure)
        .then(() => showToast(`已复制素材「${asset.label}」Base64`))
        .catch(() => showToast('复制 Base64 失败', true));
    };

    const overlayCountByAsset = useMemo(() => {
      const map: Record<string, number> = {};
      for (const ov of displayedOverlays) {
        map[ov.assetId] = (map[ov.assetId] ?? 0) + 1;
      }
      return map;
    }, [displayedOverlays]);

    const hasSourceSelection = selectedSourceCount > 0;
    const hasAssets = assets.length > 0;

    return (
      <div
        className="repair-shared"
        ref={midColRef}
        style={{ padding: 8, gap: 7 }}
        onContextMenu={(e) =>
          showContextMenu(e, [
            { type: 'header', label: `共享素材区 (${assets.length} 张)` },
            {
              key: 'import-img',
              label: '从本地导入签字或证件图片…',
              icon: <ImagePlus size={13} />,
              onClick: () => fileInputRef.current?.click(),
            },
            hasSourceSelection
              ? {
                  key: 'batch-extract',
                  label: `批量提取已选 ${selectedSourceCount} 张老图`,
                  icon: <Layers size={13} />,
                  disabled: extracting,
                  onClick: () => onBatchExtractSelected(false),
                }
              : null,
            hasSourceSelection
              ? {
                  key: 'clear-src-sel',
                  label: '清空左侧多选区',
                  icon: <X size={13} />,
                  onClick: onClearSourceSelection,
                }
              : null,
            { type: 'divider' },
            {
              key: 'clear-assets',
              label: '清空全部共享素材',
              icon: <Trash2 size={13} />,
              danger: true,
              disabled: !hasAssets,
              onClick: onClearAssets,
            },
          ])
        }
      >
        {/* 顶部标题 + 导入 / 清空按钮（常驻不显隐，无素材时清空置灰） */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            flexShrink: 0,
          }}
        >
          <Space size={4} style={{ flexShrink: 0 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--ink)' }}>共享素材</span>
            <Tag color="blue" className="mono" style={{ margin: 0, fontSize: 10.5, lineHeight: '16px' }}>
              {assets.length}
            </Tag>
          </Space>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp"
            style={{ display: 'none' }}
            onChange={onImportLocalImage}
          />
          <Space size={4} style={{ flexShrink: 0 }}>
            <Tooltip title="从本地导入签字或证件图片">
              <Button
                size="small"
                icon={<ImagePlus size={12} />}
                style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                onClick={() => fileInputRef.current?.click()}
              >
                导入
              </Button>
            </Tooltip>
            <Tooltip
              title={
                hasAssets
                  ? '清空全部共享素材（不影响右侧已补入图）'
                  : '暂无可删除的共享素材'
              }
            >
              <Button
                size="small"
                danger
                disabled={!hasAssets}
                icon={<Trash2 size={12} />}
                style={{ height: 24, fontSize: 11, paddingInline: 6 }}
                onClick={onClearAssets}
              >
                清空
              </Button>
            </Tooltip>
          </Space>
        </div>

        {/* 左侧老图批量提取常驻操作区（固定占位，无选区置灰、有选区高亮，不引发页面元素跳动） */}
        <div
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 4,
            flexShrink: 0,
            padding: '8px 9px',
            borderRadius: 8,
            background: hasSourceSelection
              ? 'linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg-panel-solid)'
              : 'var(--bg-subtle)',
            border: `1px solid ${hasSourceSelection ? 'var(--accent-border)' : 'var(--line)'}`,
            boxShadow: hasSourceSelection ? '0 2px 8px rgba(15, 23, 42, 0.08)' : 'none',
            transition: 'background 0.15s, border-color 0.15s, box-shadow 0.15s',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 4,
            }}
          >
            <Space size={5}>
              <Layers
                size={12}
                style={{
                  color: hasSourceSelection ? 'var(--accent)' : 'var(--muted)',
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: hasSourceSelection ? 'var(--ink)' : 'var(--muted)',
                }}
              >
                已选老图 <span className="mono">{selectedSourceCount}</span> 张
              </span>
            </Space>
            <Tooltip title="清空左侧选区 (Esc)">
              <Button
                size="small"
                type="text"
                disabled={!hasSourceSelection}
                icon={<X size={12} />}
                style={{ height: 20, fontSize: 11, paddingInline: 4 }}
                onClick={onClearSourceSelection}
              >
                清空
              </Button>
            </Tooltip>
          </div>
          <div
            style={{
              fontSize: 10.5,
              color: 'var(--muted)',
              lineHeight: 1.35,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            Ctrl/⌘ 多选左侧老图 · Esc 清空
          </div>
          <Button
            size="small"
            type="primary"
            block
            disabled={!hasSourceSelection}
            loading={extracting}
            style={{ height: 26, fontSize: 11, paddingInline: 6 }}
            onClick={() => onBatchExtractSelected(false)}
          >
            {hasSourceSelection
              ? `批量提取已选 ${selectedSourceCount} 张（自动插入）`
              : '批量提取已选（自动插入）'}
          </Button>
        </div>

        {assets.length === 0 ? (
          <div
            style={{
              padding: '14px 10px',
              borderRadius: 8,
              border: '1px dashed var(--line-strong)',
              background: 'var(--bg-subtle)',
              textAlign: 'center',
              fontSize: 11,
              color: 'var(--muted)',
              lineHeight: 1.55,
            }}
          >
            点击或按住 Ctrl/⌘ 多选左侧老图提取，自动落入右侧对应页（点击缩略图可放大查看 Base64）
          </div>
        ) : (
          assets.map((asset) => {
            const insertedCount = overlayCountByAsset[asset.id] ?? 0;
            const isActive = activeAssetId === asset.id;
            const thumbHovered = hoveredThumbId === asset.id;

            return (
              <div
                key={asset.id}
                data-mid-anchor={asset.id}
                className="shared-asset"
                style={{
                  padding: 7,
                  borderRadius: 8,
                  borderColor: isActive ? 'var(--accent)' : 'var(--line-strong)',
                  boxShadow: isActive ? '0 0 0 2px var(--accent-soft)' : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
                onClick={() => onSelectAsset(asset)}
                onContextMenu={(e) => {
                  onSelectAsset(asset);
                  showContextMenu(e, [
                    {
                      type: 'header',
                      label: `${asset.label} (${asset.width}×${asset.height})`,
                    },
                    {
                      key: 'insert-target',
                      label: `插入到右侧新单第 ${newPage} 页`,
                      icon: <ArrowRight size={13} />,
                      disabled: !hasTargetDoc,
                      onClick: () => onInsertAssetToTarget(asset),
                    },
                    {
                      key: 'locate',
                      label: '定位左右关联页与连线',
                      icon: <Crosshair size={13} />,
                      onClick: () => onLocateAsset(asset),
                    },
                    { type: 'divider' },
                    {
                      key: 'inspect',
                      label: '放大查看 / 大小与 Base64',
                      icon: <ZoomIn size={13} />,
                      onClick: () => onInspectAsset(asset),
                    },
                    {
                      key: 'copy-b64',
                      label: '复制图片 Base64',
                      icon: <Copy size={13} />,
                      onClick: () => copyAssetBase64(asset),
                    },
                    {
                      key: 'toggle-bg',
                      label: asset.removeWhiteBg
                        ? '关闭透明去背（恢复原底色）'
                        : '开启透明去背',
                      icon: <Sparkles size={13} />,
                      onClick: () => onToggleWhiteBg(asset.id, !asset.removeWhiteBg),
                    },
                    { type: 'divider' },
                    {
                      key: 'remove',
                      label: '删除此共享素材',
                      icon: <Trash2 size={13} />,
                      danger: true,
                      onClick: () => onRemoveAsset(asset.id),
                    },
                  ]);
                }}
              >
                {/* 左侧 54x54 紧凑棋盘格缩略图：点击直接放大预览 + 查看大小/Base64/MD5 */}
                <Tooltip title="点击放大预览 / 查看大小与 Base64">
                  <div
                    onMouseEnter={() => setHoveredThumbId(asset.id)}
                    onMouseLeave={() =>
                      setHoveredThumbId((prev) => (prev === asset.id ? null : prev))
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      onInspectAsset(asset);
                    }}
                    style={{
                      position: 'relative',
                      width: 54,
                      height: 54,
                      flexShrink: 0,
                      borderRadius: 6,
                      border: '1px solid var(--line)',
                      backgroundImage:
                        'linear-gradient(45deg, #f1f5f9 25%, transparent 25%), linear-gradient(-45deg, #f1f5f9 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #f1f5f9 75%), linear-gradient(-45deg, transparent 75%, #f1f5f9 75%)',
                      backgroundSize: '8px 8px',
                      backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0px',
                      backgroundColor: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                      padding: 2,
                      cursor: 'zoom-in',
                    }}
                  >
                    <img
                      src={asset.dataUrl}
                      alt={asset.label}
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                    />
                    {thumbHovered && (
                      <div
                        style={{
                          position: 'absolute',
                          inset: 0,
                          background: 'rgba(15, 23, 42, 0.42)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#ffffff',
                        }}
                      >
                        <ZoomIn size={16} />
                      </div>
                    )}
                  </div>
                </Tooltip>

                {/* 右侧紧凑三行信息与操作（确保定位/删除图标始终完整可见、不被窄栏裁切） */}
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 3,
                  }}
                >
                  {/* 首行：名称 + 定位/删除按钮 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                    <Tooltip title={`${asset.label} (${asset.width}×${asset.height})`}>
                      <span
                        style={{
                          fontWeight: 700,
                          fontSize: 11,
                          color: 'var(--ink)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          flex: 1,
                          minWidth: 0,
                        }}
                      >
                        {asset.label}
                      </span>
                    </Tooltip>
                    <Space
                      size={1}
                      style={{ flexShrink: 0 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Tooltip title="定位左右关联页">
                        <Button
                          size="small"
                          type="text"
                          style={{ width: 20, height: 20, padding: 0 }}
                          icon={<Crosshair size={11} />}
                          onClick={() => onLocateAsset(asset)}
                        />
                      </Tooltip>
                      <Tooltip title="删除此共享素材">
                        <Button
                          size="small"
                          type="text"
                          danger
                          style={{ width: 20, height: 20, padding: 0 }}
                          icon={<Trash2 size={11} />}
                          onClick={() => onRemoveAsset(asset.id)}
                        />
                      </Tooltip>
                    </Space>
                  </div>

                  {/* 中行：像素尺寸 + 已补入计数 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 4,
                      minHeight: 16,
                    }}
                  >
                    <span
                      className="mono"
                      style={{ fontSize: 9.5, color: 'var(--faint)', flexShrink: 0 }}
                    >
                      {asset.width}×{asset.height}
                    </span>
                    {insertedCount > 0 && (
                      <Tag
                        color="success"
                        className="mono"
                        style={{
                          margin: 0,
                          fontSize: 9.5,
                          lineHeight: '14px',
                          paddingInline: 4,
                        }}
                      >
                        ×{insertedCount}
                      </Tag>
                    )}
                  </div>

                  {/* 底行：去背 Switch + 插入按钮 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 4,
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Space size={3} style={{ flexShrink: 0 }}>
                      <Tooltip title="开启透明去背并即时同步右侧补入图">
                        <Switch
                          size="small"
                          checked={asset.removeWhiteBg}
                          onChange={(checked) => onToggleWhiteBg(asset.id, checked)}
                        />
                      </Tooltip>
                      <span style={{ fontSize: 10.5, color: 'var(--ink-2)' }}>去背</span>
                    </Space>

                    <Button
                      size="small"
                      type="primary"
                      disabled={!hasTargetDoc}
                      style={{ height: 21, fontSize: 10.5, paddingInline: 6, flexShrink: 0 }}
                      onClick={() => onInsertAssetToTarget(asset)}
                    >
                      P{newPage}→
                    </Button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    );
  },
);

EditorSharedPane.displayName = 'EditorSharedPane';
