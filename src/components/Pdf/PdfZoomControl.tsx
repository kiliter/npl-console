import React from 'react';
import { Button, Slider, Space, Tooltip } from 'antd';
import { ZoomIn, ZoomOut } from 'lucide-react';

export function clampPdfZoom(val: number, min = 60, max = 180): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * 兼容 macOS 触控板双指捏合高频微小 deltaY 与鼠标离散滚轮刻度的统一缩放步进算法。
 */
export function computeWheelZoomNext(
  currentZoom: number,
  deltaY: number,
  min = 60,
  max = 180,
  discreteStep = 10,
): number {
  const step =
    Math.abs(deltaY) < 40
      ? Math.round(Math.max(-8, Math.min(8, -deltaY * 0.6)))
      : deltaY < 0
        ? discreteStep
        : -discreteStep;
  if (step === 0) return currentZoom;
  return clampPdfZoom(currentZoom + step, min, max);
}

export interface PdfZoomControlProps {
  zoom: number;
  min?: number;
  max?: number;
  step?: number;
  showSlider?: boolean;
  sliderWidth?: number;
  sliderStep?: number;
  resetTooltip?: string;
  zoomInTooltip?: string;
  zoomOutTooltip?: string;
  onChange: (nextZoom: number) => void;
}

/**
 * 全应用统一 PDF 缩放与「100%（完整一页）」复位控件（供工单 PDF、双栏编辑器、批量修复、批量修复证件照统一复用）。
 */
export const PdfZoomControl: React.FC<PdfZoomControlProps> = React.memo(
  ({
    zoom,
    min = 60,
    max = 180,
    step = 15,
    showSlider = false,
    sliderWidth = 64,
    sliderStep = 5,
    resetTooltip = '100%（完整一页）',
    zoomInTooltip,
    zoomOutTooltip,
    onChange,
  }) => {
    const outBtn = (
      <Button
        size="small"
        disabled={zoom <= min}
        icon={<ZoomOut size={12} />}
        onClick={() => onChange(clampPdfZoom(zoom - step, min, max))}
      />
    );
    const inBtn = (
      <Button
        size="small"
        disabled={zoom >= max}
        icon={<ZoomIn size={12} />}
        onClick={() => onChange(clampPdfZoom(zoom + step, min, max))}
      />
    );
    const resetBtn = (
      <Tooltip title={resetTooltip}>
        <Button
          size="small"
          className="mono"
          style={{ minWidth: 44, paddingInline: 4, fontSize: 11.5 }}
          onClick={() => onChange(100)}
        >
          {zoom}%
        </Button>
      </Tooltip>
    );

    if (!showSlider) {
      return (
        <Space.Compact size="small">
          {zoomOutTooltip ? <Tooltip title={zoomOutTooltip}>{outBtn}</Tooltip> : outBtn}
          {resetBtn}
          {zoomInTooltip ? <Tooltip title={zoomInTooltip}>{inBtn}</Tooltip> : inBtn}
        </Space.Compact>
      );
    }

    return (
      <Space size={3} align="center">
        {zoomOutTooltip ? <Tooltip title={zoomOutTooltip}>{outBtn}</Tooltip> : outBtn}
        <div style={{ width: sliderWidth, display: 'flex', alignItems: 'center' }}>
          <Slider
            min={min}
            max={max}
            step={sliderStep}
            value={zoom}
            onChange={(v) => onChange(clampPdfZoom(v, min, max))}
            tooltip={{ formatter: (v) => (v === 100 ? resetTooltip : `${v}%`) }}
            style={{ width: '100%', margin: '0 3px' }}
          />
        </div>
        {resetBtn}
        {zoomInTooltip ? <Tooltip title={zoomInTooltip}>{inBtn}</Tooltip> : inBtn}
      </Space>
    );
  },
);

PdfZoomControl.displayName = 'PdfZoomControl';
