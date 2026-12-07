import React, { useMemo } from 'react';
import { Badge, Button, Input, Slider, Space, Switch, Tag, Tooltip } from 'antd';
import {
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Download,
  Link2,
  Redo2,
  Undo2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { AutoFillSuggestion } from '../../lib/pdfEngine';
import { clamp, formatSignatureAlignTagText } from './editorHelpers';
import type { SignatureAlignInfo } from './types';

export interface EditorToolbarProps {
  oldCaseInput: string;
  newCaseInput: string;
  loadingOld: boolean;
  loadingNew: boolean;
  hasOldDoc: boolean;
  hasNewDoc: boolean;
  alignResult: SignatureAlignInfo | null;
  autoFillSuggestions: AutoFillSuggestion[];
  autoFilling: boolean;
  syncScroll: boolean;
  zoomPercent: number;
  canUndo: boolean;
  canRedo: boolean;
  exporting: boolean;
  onChangeOldCase: (v: string) => void;
  onChangeNewCase: (v: string) => void;
  onLoadOld: () => void;
  onLoadNew: () => void;
  onAutoFill: () => void;
  onToggleSyncScroll: (checked: boolean) => void;
  onChangeZoom: (nextZoom: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onExportLocal: () => void;
  onOpenUploadModal: () => void;
}

export const EditorToolbar: React.FC<EditorToolbarProps> = React.memo(
  ({
    oldCaseInput,
    newCaseInput,
    loadingOld,
    loadingNew,
    hasOldDoc,
    hasNewDoc,
    alignResult,
    autoFillSuggestions,
    autoFilling,
    syncScroll,
    zoomPercent,
    canUndo,
    canRedo,
    exporting,
    onChangeOldCase,
    onChangeNewCase,
    onLoadOld,
    onLoadNew,
    onAutoFill,
    onToggleSyncScroll,
    onChangeZoom,
    onUndo,
    onRedo,
    onExportLocal,
    onOpenUploadModal,
  }) => {
    const autoFillTooltip = useMemo(() => {
      if (!hasOldDoc || !hasNewDoc) return '请先载入左右双单据以检测可自动补齐项';
      if (autoFillSuggestions.length === 0) {
        return '已比对双单据模板区域，未发现可自动补齐的缺失签字/证件';
      }
      const preview = autoFillSuggestions
        .slice(0, 5)
        .map((s) => `${s.label} (P${s.sourcePageIndex + 1}→P${s.targetPageIndex + 1})`)
        .join('、');
      return `检测到 ${autoFillSuggestions.length} 处可补齐项：${preview}${autoFillSuggestions.length > 5 ? '…' : ''}`;
    }, [hasOldDoc, hasNewDoc, autoFillSuggestions]);

    const alignFullText = useMemo(
      () => (alignResult ? formatSignatureAlignTagText(alignResult) : null),
      [alignResult],
    );

    return (
      <div
        className="repair-toolbar"
        style={{
          gap: 6,
          rowGap: 5,
          padding: '5px 12px',
          minHeight: 40,
        }}
      >
        {/* 来源老单据号 */}
        <Space.Compact size="small" style={{ flexShrink: 0 }}>
          <Input
            className="mono"
            style={{ width: 138 }}
            placeholder="老单据号"
            value={oldCaseInput}
            onChange={(e) => onChangeOldCase(e.target.value)}
            onPressEnter={onLoadOld}
            allowClear
          />
          <Button loading={loadingOld} icon={<CloudDownload size={12} />} onClick={onLoadOld}>
            老单
          </Button>
        </Space.Compact>

        <span style={{ color: 'var(--faint)', fontWeight: 700, flexShrink: 0 }}>→</span>

        {/* 目标新单据号 */}
        <Space.Compact size="small" style={{ flexShrink: 0 }}>
          <Input
            className="mono"
            style={{ width: 138 }}
            placeholder="新单据号"
            value={newCaseInput}
            onChange={(e) => onChangeNewCase(e.target.value)}
            onPressEnter={onLoadNew}
            allowClear
          />
          <Button loading={loadingNew} icon={<CloudDownload size={12} />} onClick={onLoadNew}>
            新单
          </Button>
        </Space.Compact>

        {/* 一键自动补齐缺失图片 */}
        <Tooltip title={autoFillTooltip}>
          <Badge count={autoFillSuggestions.length} size="small" color="#2563eb" offset={[-2, 2]}>
            <Button
              size="small"
              type="primary"
              loading={autoFilling}
              disabled={!hasOldDoc || !hasNewDoc || autoFillSuggestions.length === 0}
              icon={<Wand2 size={12} />}
              onClick={onAutoFill}
            >
              自动补齐
            </Button>
          </Badge>
        </Tooltip>

        {/* 极简签字对齐胶囊（完整详情悬停可见，绝不截断/遮挡） */}
        {alignFullText && alignResult && (
          <Tooltip title={alignFullText}>
            <Tag
              color={alignResult.paddedOld ? 'processing' : 'warning'}
              icon={<CheckCircle2 size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />}
              style={{
                margin: 0,
                fontWeight: 700,
                fontSize: 11,
                flexShrink: 0,
                whiteSpace: 'nowrap',
                cursor: 'help',
              }}
            >
              签字对齐 +{alignResult.addedPages}
            </Tag>
          </Tooltip>
        )}

        {/* 右侧控制区 */}
        <Space size={5} style={{ marginLeft: 'auto', flexShrink: 0 }} align="center">
          <Tooltip title="开启后双栏主画布与左右缩略图条全同步，支持 Ctrl/⌘ + 滚轮缩放">
            <Space
              size={4}
              style={{
                padding: '1px 6px',
                borderRadius: 6,
                background: syncScroll ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                border: `1px solid ${syncScroll ? 'var(--accent-border)' : 'var(--line)'}`,
                whiteSpace: 'nowrap',
              }}
            >
              <Link2 size={11} style={{ color: syncScroll ? 'var(--accent)' : 'var(--muted)' }} />
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink-2)' }}>同步</span>
              <Switch size="small" checked={syncScroll} onChange={onToggleSyncScroll} />
            </Space>
          </Tooltip>

          {/* 紧凑缩放控件（100% = 自适应列宽完整显示） */}
          <Space size={2} align="center">
            <Tooltip title="双栏同步缩小 (Ctrl/⌘ + 滚轮)">
              <Button
                size="small"
                disabled={zoomPercent <= 60}
                icon={<ZoomOut size={12} />}
                onClick={() => onChangeZoom(clamp(zoomPercent - 15, 60, 200))}
              />
            </Tooltip>
            <div style={{ width: 58, display: 'flex', alignItems: 'center' }}>
              <Slider
                min={60}
                max={200}
                step={5}
                value={zoomPercent}
                onChange={onChangeZoom}
                tooltip={{ formatter: (v) => (v === 100 ? '100%（适应列宽）' : `${v}%`) }}
                style={{ width: '100%', margin: '0 3px' }}
              />
            </div>
            <Tooltip title="一键适应列宽 (100%)">
              <Button
                size="small"
                className="mono"
                style={{ minWidth: 42, paddingInline: 4, fontSize: 11 }}
                onClick={() => onChangeZoom(100)}
              >
                {zoomPercent}%
              </Button>
            </Tooltip>
            <Tooltip title="双栏同步放大 (Ctrl/⌘ + 滚轮)">
              <Button
                size="small"
                disabled={zoomPercent >= 200}
                icon={<ZoomIn size={12} />}
                onClick={() => onChangeZoom(clamp(zoomPercent + 15, 60, 200))}
              />
            </Tooltip>
          </Space>

          <Tooltip title="撤销 (Ctrl/⌘+Z)">
            <Button size="small" disabled={!canUndo} icon={<Undo2 size={12} />} onClick={onUndo} />
          </Tooltip>
          <Tooltip title="重做 (Ctrl/⌘+Shift+Z 或 Ctrl+Y)">
            <Button size="small" disabled={!canRedo} icon={<Redo2 size={12} />} onClick={onRedo} />
          </Tooltip>

          <Button
            size="small"
            loading={exporting}
            disabled={!hasNewDoc}
            icon={<Download size={12} />}
            onClick={onExportLocal}
          >
            导出
          </Button>
          <Button
            size="small"
            type="primary"
            danger
            disabled={!hasNewDoc}
            icon={<CloudUpload size={12} />}
            onClick={onOpenUploadModal}
          >
            覆盖上传
          </Button>
        </Space>
      </div>
    );
  },
);

EditorToolbar.displayName = 'EditorToolbar';
