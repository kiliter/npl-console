import React from 'react';
import { Tag, Tooltip } from 'antd';
import {
  formatByteSize,
  PDF_UPLOAD_FILE_LIMIT,
  PDF_UPLOAD_LIMIT_BYTES,
  type PdfOptimizeSummary,
} from '../../lib/ipc';

export interface PdfOptimizeBadgesProps {
  optimizeInfo?: PdfOptimizeSummary | null;
  byteSize: number;
  /** 标签前缀文案，例如 'PDF ' 或 '压缩 ' */
  prefix?: string;
  /** 表格单元格紧凑样式：仅输出「大小文字 + 档位小标签 + 超限标签」 */
  compactCell?: boolean;
}

/**
 * 全应用统一的 Rust 5 级 PDF 压缩档位与 2 MiB 网关限额徽标组件
 * （供批量修复、批量修复证件照顶栏以及所有 OBS 上传核对表格统一复用）。
 */
export const PdfOptimizeBadges: React.FC<PdfOptimizeBadgesProps> = React.memo(
  ({ optimizeInfo, byteSize, prefix = '', compactCell = false }) => {
    const finalSize = byteSize || optimizeInfo?.afterSize || 0;
    if (finalSize <= 0 && !optimizeInfo) return null;

    const exceeds = optimizeInfo ? !optimizeInfo.fits : finalSize > PDF_UPLOAD_FILE_LIMIT;
    const levelText = optimizeInfo
      ? optimizeInfo.optimized
        ? optimizeInfo.lossy
          ? `L${optimizeInfo.level}`
          : '无损'
        : '原件'
      : null;
    const tagColor = optimizeInfo?.optimized
      ? optimizeInfo.lossy
        ? 'orange'
        : 'blue'
      : 'default';

    const detailTooltip = optimizeInfo ? (
      <div>
        <div>档位：{optimizeInfo.label}</div>
        <div>
          体积：{formatByteSize(optimizeInfo.beforeSize)} → {formatByteSize(optimizeInfo.afterSize)}
        </div>
        {(optimizeInfo.objectsMerged > 0 || optimizeInfo.fontsSubset > 0) && (
          <div>
            去重对象：{optimizeInfo.objectsMerged} · 精简字体：{optimizeInfo.fontsSubset}
          </div>
        )}
      </div>
    ) : (
      formatByteSize(finalSize)
    );

    const sizeTransitionText =
      optimizeInfo && optimizeInfo.optimized && optimizeInfo.afterSize < optimizeInfo.beforeSize
        ? `${formatByteSize(optimizeInfo.beforeSize)} → ${formatByteSize(optimizeInfo.afterSize)}`
        : formatByteSize(finalSize);

    if (compactCell) {
      return (
        <>
          <Tooltip title={detailTooltip}>
            <span className="mono" style={{ fontSize: 11 }}>
              {prefix}
              {sizeTransitionText}
            </span>
          </Tooltip>
          {optimizeInfo && levelText && (
            <Tag color={tagColor} style={{ margin: 0, fontSize: 10.5 }}>
              {levelText}
            </Tag>
          )}
          {exceeds && (
            <Tooltip
              title={`当前 PDF ${formatByteSize(finalSize)} 超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)} 限制，覆盖上传可能触发网关 413`}
            >
              <Tag color="warning" className="mono" style={{ margin: 0, fontSize: 10.5 }}>
                超 2MiB
              </Tag>
            </Tooltip>
          )}
        </>
      );
    }

    return (
      <>
        {optimizeInfo ? (
          <Tooltip title={detailTooltip}>
            <Tag color={tagColor} className="mono" style={{ margin: 0 }}>
              {prefix}
              {sizeTransitionText}
              {levelText ? ` · ${levelText}` : ''}
            </Tag>
          </Tooltip>
        ) : (
          <Tag className="mono" style={{ margin: 0 }}>
            {prefix}
            {formatByteSize(finalSize)}
          </Tag>
        )}
        {exceeds && (
          <Tooltip
            title={`当前 PDF ${formatByteSize(finalSize)} 超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)} 限制，覆盖上传可能触发网关 413`}
          >
            <Tag color="warning" className="mono" style={{ margin: 0 }}>
              超 2 MiB
            </Tag>
          </Tooltip>
        )}
      </>
    );
  },
);

PdfOptimizeBadges.displayName = 'PdfOptimizeBadges';
