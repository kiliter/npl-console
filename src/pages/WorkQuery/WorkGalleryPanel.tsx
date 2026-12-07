import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CloudUpload,
  Download,
  Loader2,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/appStore';
import {
  downloadObsFile,
  extractErrorMessage,
  formatByteSize,
  queryWorkLinked,
  resolvePicObsTarget,
  resolveWorkObsBucket,
  saveBytesWithDialog,
} from '../../lib/ipc';
import type { JsonRecord } from '../../types/ipc';

interface GalleryItemState {
  key: string;
  record: JsonRecord;
  title: string;
  picSeq: string;
  rawPath: string;
  bucketName: string;
  objectName: string;
  ext8: string;
  loading: boolean;
  error: string | null;
  dataUrl: string | null;
  bytesBase64: string | null;
  contentType: string;
  size: number;
}

interface WorkGalleryPanelProps {
  work: JsonRecord;
  category: 'sign' | 'picture';
}

export const WorkGalleryPanel: React.FC<WorkGalleryPanelProps> = ({ work, category }) => {
  const { settings, refreshLogs, sendToReupload, showToast } = useAppStore();

  const caseNo = String(work.caseNo ?? '').trim();
  const opMonth = String(work.opMonth ?? '').trim();
  const regionCode = String(work.regionCode ?? '').trim();
  const defaultExt8 = String(work.ext8 ?? '0').trim() || '0';

  const [items, setItems] = useState<GalleryItemState[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<GalleryItemState | null>(null);

  const fetchSingleImage = useCallback(
    async (item: GalleryItemState) => {
      setItems((prev) =>
        prev.map((it) => (it.key === item.key ? { ...it, loading: true, error: null } : it))
      );
      try {
        if (!item.bucketName || !item.objectName) {
          throw new Error('缺少 OBS 桶名或对象名，无法加载影像');
        }
        const res = await downloadObsFile({
          bucketName: item.bucketName,
          objectName: item.objectName,
          ext8: item.ext8,
          expectedKind: 'image',
        });
        const ct = res.contentType || 'image/jpeg';
        const dataUrl = `data:${ct};base64,${res.bytesBase64}`;
        setItems((prev) =>
          prev.map((it) =>
            it.key === item.key
              ? {
                  ...it,
                  loading: false,
                  error: null,
                  dataUrl,
                  bytesBase64: res.bytesBase64,
                  contentType: ct,
                  size: res.size,
                }
              : it
          )
        );
      } catch (err) {
        setItems((prev) =>
          prev.map((it) =>
            it.key === item.key
              ? {
                  ...it,
                  loading: false,
                  error: extractErrorMessage(err),
                }
              : it
          )
        );
      }
    },
    []
  );

  const loadGallery = useCallback(async () => {
    if (!caseNo) return;
    setLoadingList(true);
    setListError(null);
    setItems([]);

    try {
      const records = await queryWorkLinked(category, caseNo, opMonth || undefined);
      void refreshLogs();

      const prepared: GalleryItemState[] = records.map((rec, idx) => {
        const rawPath = String(
          category === 'sign' ? rec.signPath ?? '' : rec.picPath ?? ''
        ).trim();
        const title = String(
          category === 'sign'
            ? rec.signTypeName ?? rec.signType ?? `签字 #${idx + 1}`
            : rec.picTypeName ?? rec.picType ?? `图片 #${idx + 1}`
        );
        const picSeq = String(rec.picSeq ?? '').trim();

        let bucketName = '';
        let objectName = '';
        let ext8 = defaultExt8;
        let initErr: string | null = null;

        try {
          if (category === 'picture') {
            const target = resolvePicObsTarget(rec, work, settings);
            bucketName = target.bucketName;
            objectName = target.objectName;
            ext8 = target.ext8;
          } else {
            bucketName = resolveWorkObsBucket(work, settings);
            const parts = rawPath.replace(/\\/g, '/').split('/');
            objectName = (parts[parts.length - 1] ?? '').trim();
            if (!objectName) throw new Error('签字记录缺少 signPath 文件名');
          }
        } catch (err) {
          initErr = extractErrorMessage(err);
        }

        return {
          key: `${category}-${idx}-${rawPath || picSeq}`,
          record: rec,
          title,
          picSeq: picSeq || objectName.replace(/\.[^.]+$/, ''),
          rawPath,
          bucketName,
          objectName,
          ext8,
          loading: initErr === null,
          error: initErr,
          dataUrl: null,
          bytesBase64: null,
          contentType: 'image/jpeg',
          size: 0,
        };
      });

      setItems(prepared);
      // 并行拉取所有有效影像
      await Promise.allSettled(
        prepared.filter((it) => !it.error).map((it) => fetchSingleImage(it))
      );
      void refreshLogs();
    } catch (err) {
      setListError(extractErrorMessage(err));
    } finally {
      setLoadingList(false);
    }
  }, [caseNo, category, defaultExt8, fetchSingleImage, opMonth, refreshLogs, settings, work]);

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  const handleDownloadImage = async (item: GalleryItemState) => {
    if (!item.bytesBase64) return;
    try {
      const fileName = item.objectName || `${item.picSeq || caseNo}.jpg`;
      const saved = await saveBytesWithDialog(fileName, item.bytesBase64, item.contentType);
      if (saved) showToast(`已保存影像：${saved}`);
    } catch (err) {
      showToast(`保存图片失败：${extractErrorMessage(err)}`, true);
    }
  };

  const handleSendToReupload = (item: GalleryItemState) => {
    const crmId = String(work.crmId ?? work.sysAccept ?? '').trim();
    sendToReupload({
      region: regionCode || undefined,
      picSeq: item.picSeq || undefined,
      crmId: crmId || undefined,
    });
  };

  return (
    <div className="sec-body">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 14,
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--ink)' }}>
            {category === 'sign' ? '签字影像画廊（WO_SIGN_INFO）' : '工单图片画廊（WO_PIC_INFO）'}
          </span>
          <span className="badge mono">共 {items.length} 份</span>
        </div>

        <button
          type="button"
          className="btn btn-sm"
          disabled={loadingList}
          onClick={() => void loadGallery()}
        >
          <RefreshCw size={13} className={loadingList ? 'animate-spin' : ''} />
          全部刷新
        </button>
      </div>

      {listError && (
        <div className="err-panel" style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 12.5 }}>查询关联记录失败</div>
          <pre className="err-pre">{listError}</pre>
        </div>
      )}

      {loadingList && items.length === 0 ? (
        <div
          className="glass-card"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 36 }}
        >
          <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />
          <span>正在并行加载影像数据…</span>
        </div>
      ) : items.length === 0 ? (
        <div
          className="glass-card"
          style={{ textAlign: 'center', color: 'var(--muted)', padding: 36 }}
        >
          当前工单暂无{category === 'sign' ? '签字' : '图片'}关联记录
        </div>
      ) : (
        <div className="gallery-grid">
          {items.map((item) => (
            <div key={item.key} className="gal-card">
              <div className="gal-stage">
                {item.loading ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, color: 'var(--muted)' }}>
                    <Loader2 size={20} className="animate-spin" style={{ color: 'var(--accent)' }} />
                    <span style={{ fontSize: 11 }}>OBS 加载中…</span>
                  </div>
                ) : item.error ? (
                  <div
                    style={{
                      padding: 12,
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 7,
                    }}
                  >
                    <AlertTriangle size={20} style={{ color: 'var(--danger)' }} />
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--danger)',
                        maxHeight: 54,
                        overflow: 'hidden',
                      }}
                      title={item.error}
                    >
                      {item.error}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void fetchSingleImage(item)}
                    >
                      <RefreshCw size={12} />
                      单图重试
                    </button>
                  </div>
                ) : item.dataUrl ? (
                  <>
                    <img
                      src={item.dataUrl}
                      alt={item.title}
                      onClick={() => setPreviewItem(item)}
                      style={{
                        maxWidth: '100%',
                        maxHeight: '100%',
                        objectFit: 'contain',
                        cursor: 'zoom-in',
                      }}
                    />
                    <span
                      className="badge ok mono"
                      style={{ position: 'absolute', top: 8, right: 8 }}
                    >
                      {formatByteSize(item.size)}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ position: 'absolute', bottom: 8, right: 8, width: 28, height: 28 }}
                      title="放大查看"
                      onClick={() => setPreviewItem(item)}
                    >
                      <Maximize2 size={13} />
                    </button>
                  </>
                ) : null}
              </div>

              <div className="gal-meta">
                <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--ink)' }}>
                  {item.title}
                </div>
                {item.picSeq && (
                  <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
                    picSeq: {item.picSeq}
                  </div>
                )}
                <div
                  className="mono"
                  style={{ fontSize: 10.5, color: 'var(--faint)', wordBreak: 'break-all' }}
                  title={item.rawPath}
                >
                  {item.bucketName}/{item.objectName} (ext8={item.ext8})
                </div>

                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ flex: 1 }}
                    disabled={!item.bytesBase64}
                    onClick={() => void handleDownloadImage(item)}
                  >
                    <Download size={12} />
                    下载
                  </button>
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => handleSendToReupload(item)}
                  >
                    <CloudUpload size={12} />
                    用于补传
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 大图灯箱预览 */}
      {previewItem && previewItem.dataUrl && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewItem(null);
          }}
        >
          <div className="modal-box wide">
            <div className="modal-hd">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: 14.5 }}>{previewItem.title}</div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                  {previewItem.bucketName}/{previewItem.objectName} · {formatByteSize(previewItem.size)}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleDownloadImage(previewItem)}
              >
                <Download size={13} />
                下载原图
              </button>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => {
                  setPreviewItem(null);
                  handleSendToReupload(previewItem);
                }}
              >
                <CloudUpload size={13} />
                用于补传
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPreviewItem(null)}
              >
                <X size={16} />
              </button>
            </div>
            <div
              className="modal-bd"
              style={{
                background: 'var(--bg-well)',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: 360,
              }}
            >
              <img
                src={previewItem.dataUrl}
                alt={previewItem.title}
                style={{
                  maxWidth: '100%',
                  maxHeight: '68vh',
                  objectFit: 'contain',
                  background: '#ffffff',
                  borderRadius: 8,
                  boxShadow: 'var(--shadow-paper)',
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
