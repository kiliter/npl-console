import React from 'react';
import { Badge, Button, Space, Switch, Tag, Tooltip } from 'antd';
import {
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Crop,
  Download,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { PdfZoomControl } from '../../components/Pdf';
import { formatByteSize } from '../../lib/ipc';

interface WorkPdfToolbarProps {
  thumbRailOpen: boolean;
  resolvedBucket: string;
  objectName: string;
  pdfSize: number;
  activePage: number;
  pageCount: number;
  loadingPdf: boolean;
  zoom: number;
  manualCropMode: boolean;
  totalDetectedImages: number;
  hasActiveSelection: boolean;
  hasPdfBase64: boolean;
  onToggleThumbRail: () => void;
  onScrollToPage: (page: number) => void;
  onZoomChange: (zoom: number) => void;
  onToggleManualCrop: (checked: boolean) => void;
  onOpenCropUpload: () => void;
  onDownloadPdf: () => void;
  onOpenUploadModal: () => void;
  onReloadPdf: () => void;
}

export const WorkPdfToolbar: React.FC<WorkPdfToolbarProps> = React.memo(
  ({
    thumbRailOpen,
    resolvedBucket,
    objectName,
    pdfSize,
    activePage,
    pageCount,
    loadingPdf,
    zoom,
    manualCropMode,
    totalDetectedImages,
    hasActiveSelection,
    hasPdfBase64,
    onToggleThumbRail,
    onScrollToPage,
    onZoomChange,
    onToggleManualCrop,
    onOpenCropUpload,
    onDownloadPdf,
    onOpenUploadModal,
    onReloadPdf,
  }) => (
    <div className="pdf-bar">
      <Space size={6} wrap>
        <Tooltip title={thumbRailOpen ? '折叠页面缩略图导航' : '展开页面缩略图导航'}>
          <Button
            size="small"
            icon={thumbRailOpen ? <PanelLeftClose size={13} /> : <PanelLeftOpen size={13} />}
            onClick={onToggleThumbRail}
          />
        </Tooltip>
        <Tag color="blue" className="mono" style={{ margin: 0, fontWeight: 700 }}>
          {resolvedBucket} / {objectName}
        </Tag>
        {pdfSize > 0 && <Tag className="mono" style={{ margin: 0 }}>{formatByteSize(pdfSize)}</Tag>}

        <Space.Compact size="small">
          <Button
            disabled={activePage <= 1 || loadingPdf || pageCount === 0}
            icon={<ChevronLeft size={13} />}
            onClick={() => onScrollToPage(activePage - 1)}
          />
          <Button className="mono" style={{ cursor: 'default', minWidth: 84 }}>
            {pageCount > 0 ? `第 ${activePage}/${pageCount} 页` : '0/0'}
          </Button>
          <Button
            disabled={activePage >= pageCount || loadingPdf || pageCount === 0}
            icon={<ChevronRight size={13} />}
            onClick={() => onScrollToPage(activePage + 1)}
          />
        </Space.Compact>

        <PdfZoomControl
          zoom={zoom}
          min={50}
          max={200}
          step={15}
          showSlider
          sliderWidth={76}
          sliderStep={10}
          resetTooltip="100%（完整一页）"
          onChange={onZoomChange}
        />
      </Space>

      <Space size={6} wrap>
        <Tooltip
          title={
            manualCropMode
              ? '手动框选模式：在页面拖拽裁剪'
              : `点选模式：已识别 ${totalDetectedImages} 个内嵌图片对象`
          }
        >
          <Space
            size={5}
            style={{
              padding: '2px 7px',
              borderRadius: 6,
              background: manualCropMode ? 'var(--warn-soft)' : 'var(--bg-subtle)',
              border: `1px solid ${manualCropMode ? 'var(--warn-border)' : 'var(--line-strong)'}`,
            }}
          >
            {manualCropMode ? (
              <Crop size={12} style={{ color: 'var(--warn)' }} />
            ) : (
              <MousePointerClick size={12} style={{ color: 'var(--accent)' }} />
            )}
            <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink-2)' }}>手动框选</span>
            <Switch size="small" checked={manualCropMode} onChange={onToggleManualCrop} />
          </Space>
        </Tooltip>
        <Badge dot={hasActiveSelection} offset={[-2, 2]}>
          <Button
            size="small"
            type="primary"
            disabled={!hasActiveSelection}
            icon={<CloudUpload size={13} />}
            onClick={onOpenCropUpload}
          >
            补传选中图
          </Button>
        </Badge>
        <Button size="small" disabled={!hasPdfBase64} icon={<Download size={13} />} onClick={onDownloadPdf}>
          下载
        </Button>
        <Button size="small" icon={<Upload size={13} />} onClick={onOpenUploadModal}>
          上传修复件
        </Button>
        <Button size="small" loading={loadingPdf} icon={<RefreshCw size={13} />} onClick={onReloadPdf} />
      </Space>
    </div>
  )
);

WorkPdfToolbar.displayName = 'WorkPdfToolbar';
