import React, { useMemo, useRef, useState } from 'react';
import { Button, Space, Switch, Tag, Tooltip } from 'antd';
import { Crosshair, ImagePlus, Trash2, ZoomIn } from 'lucide-react';
import type { PlacedOverlay } from '../../lib/pdfEngine';
import type { SharedMaterial } from './types';

export interface EditorSharedPaneProps {
  midColRef: React.RefObject<HTMLDivElement | null>;
  assets: SharedMaterial[];
  displayedOverlays: PlacedOverlay[];
  activeAssetId: string | null;
  newPage: number;
  hasTargetDoc: boolean;
  onImportLocalImage: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSelectAsset: (asset: SharedMaterial) => void;
  onLocateAsset: (asset: SharedMaterial) => void;
  onInspectAsset: (asset: SharedMaterial) => void;
  onToggleWhiteBg: (assetId: string, nextFlag: boolean) => void;
  onInsertAssetToTarget: (asset: SharedMaterial) => void;
  onRemoveAsset: (assetId: string) => void;
}

export const EditorSharedPane: React.FC<EditorSharedPaneProps> = React.memo(
  ({
    midColRef,
    assets,
    displayedOverlays,
    activeAssetId,
    newPage,
    hasTargetDoc,
    onImportLocalImage,
    onSelectAsset,
    onLocateAsset,
    onInspectAsset,
    onToggleWhiteBg,
    onInsertAssetToTarget,
    onRemoveAsset,
  }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [hoveredThumbId, setHoveredThumbId] = useState<string | null>(null);

    const overlayCountByAsset = useMemo(() => {
      const map: Record<string, number> = {};
      for (const ov of displayedOverlays) {
        map[ov.assetId] = (map[ov.assetId] ?? 0) + 1;
      }
      return map;
    }, [displayedOverlays]);

    return (
      <div
        className="repair-shared"
        ref={midColRef}
        style={{ padding: 8, gap: 7 }}
      >
        {/* 极简顶部标题 + 导入按钮 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            flexShrink: 0,
          }}
        >
          <Space size={5}>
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
          <Tooltip title="从本地导入签字或证件图片">
            <Button
              size="small"
              icon={<ImagePlus size={12} />}
              style={{ height: 24, fontSize: 11, paddingInline: 7 }}
              onClick={() => fileInputRef.current?.click()}
            >
              导入
            </Button>
          </Tooltip>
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

                {/* 右侧紧凑两行信息与操作 */}
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 5,
                  }}
                >
                  {/* 首行：名称 + 像素尺寸 + 放大/定位/删除 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 3, minWidth: 0 }}>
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
                    <span
                      className="mono"
                      style={{ fontSize: 9.5, color: 'var(--faint)', flexShrink: 0 }}
                    >
                      {asset.width}×{asset.height}
                    </span>
                  </div>

                  {/* 次行：去背 Switch + 插入按钮 + 已注入数 + 极简操作图标 */}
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
                      {insertedCount > 0 && (
                        <Tag
                          color="success"
                          className="mono"
                          style={{
                            margin: 0,
                            fontSize: 9.5,
                            lineHeight: '15px',
                            paddingInline: 4,
                          }}
                        >
                          ×{insertedCount}
                        </Tag>
                      )}
                    </Space>

                    <Space size={2} style={{ flexShrink: 0 }}>
                      <Button
                        size="small"
                        type="primary"
                        disabled={!hasTargetDoc}
                        style={{ height: 21, fontSize: 10.5, paddingInline: 6 }}
                        onClick={() => onInsertAssetToTarget(asset)}
                      >
                        P{newPage}→
                      </Button>
                      <Tooltip title="定位左右关联页">
                        <Button
                          size="small"
                          type="text"
                          style={{ width: 20, height: 20, padding: 0 }}
                          icon={<Crosshair size={11} />}
                          onClick={() => onLocateAsset(asset)}
                        />
                      </Tooltip>
                      <Tooltip title="删除素材">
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
