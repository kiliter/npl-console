import React from 'react';
import { Button } from 'antd';
import { Check, Copy } from 'lucide-react';
import { formatFileSize, type CropRectNormalized } from '../../lib/pdfEngine';

export interface PdfImageMetaSidebarProps {
  displayW: number;
  displayH: number;
  byteSize: number;
  mime: string;
  pageIndex?: number;
  rect?: CropRectNormalized;
  md5: string;
  sha256: string;
  base64: string;
  dataUrl: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string, label: string) => void;
}

const MetaRow: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      padding: '5px 0',
      borderBottom: '1px solid var(--line)',
      fontSize: 12,
    }}
  >
    <span style={{ color: 'var(--muted)', flexShrink: 0 }}>{label}</span>
    <span style={{ color: 'var(--ink)', fontWeight: 600, textAlign: 'right', minWidth: 0 }}>
      {value}
    </span>
  </div>
);

export const PdfImageMetaSidebar: React.FC<PdfImageMetaSidebarProps> = React.memo(
  ({
    displayW,
    displayH,
    byteSize,
    mime,
    pageIndex,
    rect,
    md5,
    sha256,
    base64,
    dataUrl,
    copiedKey,
    onCopy,
  }) => {
    const base64Preview = base64.length > 180 ? `${base64.slice(0, 180)}...` : base64;

    return (
      <div
        style={{
          width: 304,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          border: '1px solid var(--line)',
          borderRadius: 8,
          padding: '10px 12px',
          background: 'var(--bg-subtle)',
          overflowY: 'auto',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--ink)' }}>图像元信息</div>

        <div
          style={{
            background: 'var(--bg-panel-solid)',
            border: '1px solid var(--line)',
            borderRadius: 6,
            padding: '2px 10px',
          }}
        >
          <MetaRow
            label="像素分辨率"
            value={
              <span className="mono">
                {displayW > 0 && displayH > 0 ? `${displayW} × ${displayH} px` : '—'}
              </span>
            }
          />
          <MetaRow
            label="文件体积"
            value={
              <span className="mono">
                {byteSize > 0 ? `${formatFileSize(byteSize)} (${byteSize.toLocaleString()} B)` : '—'}
              </span>
            }
          />
          <MetaRow label="MIME 类型" value={<span className="mono">{mime}</span>} />
          {typeof pageIndex === 'number' && (
            <MetaRow label="所在页码" value={`第 ${pageIndex + 1} 页`} />
          )}
          {rect && (
            <MetaRow
              label="归一化坐标"
              value={
                <span className="mono" style={{ fontSize: 11 }}>
                  X {(rect.x * 100).toFixed(1)}% · Y {(rect.y * 100).toFixed(1)}% /{' '}
                  {(rect.width * 100).toFixed(1)}%×{(rect.height * 100).toFixed(1)}%
                </span>
              }
            />
          )}
        </div>

        {/* 哈希区 */}
        <div
          style={{
            background: 'var(--bg-panel-solid)',
            border: '1px solid var(--line)',
            borderRadius: 6,
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              MD5 (32位小写)
            </span>
            <Button
              size="small"
              type="link"
              style={{ padding: 0, height: 'auto', fontSize: 11 }}
              icon={copiedKey === 'md5' ? <Check size={12} /> : <Copy size={12} />}
              disabled={!md5}
              onClick={() => onCopy('md5', md5, ' MD5')}
            >
              {copiedKey === 'md5' ? '已复制' : '复制 MD5'}
            </Button>
          </div>
          <div
            className="mono"
            style={{
              fontSize: 11,
              color: 'var(--ink)',
              background: 'var(--bg-code)',
              border: '1px solid var(--line)',
              borderRadius: 4,
              padding: '4px 6px',
              wordBreak: 'break-all',
              userSelect: 'all',
            }}
          >
            {md5 || '—'}
          </div>

          {sha256 && (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginTop: 2,
                }}
              >
                <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
                  SHA-256
                </span>
                <Button
                  size="small"
                  type="link"
                  style={{ padding: 0, height: 'auto', fontSize: 11 }}
                  icon={copiedKey === 'sha256' ? <Check size={12} /> : <Copy size={12} />}
                  onClick={() => onCopy('sha256', sha256, ' SHA-256')}
                >
                  {copiedKey === 'sha256' ? '已复制' : '复制'}
                </Button>
              </div>
              <div
                className="mono"
                title={sha256}
                style={{
                  fontSize: 10.5,
                  color: 'var(--ink-2)',
                  background: 'var(--bg-code)',
                  border: '1px solid var(--line)',
                  borderRadius: 4,
                  padding: '3px 6px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {sha256}
              </div>
            </>
          )}
        </div>

        {/* Base64 预览与复制区 */}
        <div
          style={{
            flex: 1,
            minHeight: 120,
            background: 'var(--bg-panel-solid)',
            border: '1px solid var(--line)',
            borderRadius: 6,
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>
              Base64 编码
            </span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
              {base64.length.toLocaleString()} 字符
            </span>
          </div>

          <div
            className="mono"
            style={{
              flex: 1,
              fontSize: 10.5,
              lineHeight: 1.45,
              color: 'var(--ink-2)',
              background: 'var(--bg-code)',
              border: '1px solid var(--line)',
              borderRadius: 4,
              padding: '5px 7px',
              wordBreak: 'break-all',
              overflow: 'hidden',
            }}
          >
            {base64Preview || '—'}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <Button
              size="small"
              type="primary"
              block
              icon={copiedKey === 'base64' ? <Check size={12} /> : <Copy size={12} />}
              disabled={!base64}
              onClick={() => onCopy('base64', base64, ' Base64')}
            >
              {copiedKey === 'base64' ? '已复制' : '复制 Base64'}
            </Button>
            <Button
              size="small"
              block
              icon={copiedKey === 'dataUrl' ? <Check size={12} /> : <Copy size={12} />}
              disabled={!dataUrl}
              onClick={() => onCopy('dataUrl', dataUrl, ' Data URL')}
            >
              {copiedKey === 'dataUrl' ? '已复制' : '复制 Data URL'}
            </Button>
          </div>
        </div>
      </div>
    );
  },
);

PdfImageMetaSidebar.displayName = 'PdfImageMetaSidebar';
