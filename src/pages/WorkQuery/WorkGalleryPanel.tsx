import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CloudUpload,
  Copy,
  Download,
  Loader2,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useAppStore } from '../../store/appStore';
import {
  base64ToUint8Array,
  downloadObsFile,
  extractErrorMessage,
  formatByteSize,
  queryWorkExtraPictures,
  queryWorkLinked,
  resolvePicObsTarget,
  resolveWorkObsBucket,
  saveBytesWithDialog,
  uint8ArrayToBase64,
} from '../../lib/ipc';
import { copyTextToClipboard, sanitizeFileName } from '../../lib/platform';
import type { JsonRecord } from '../../types/ipc';

const GALLERY_CONCURRENCY = 4;

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return uint8ArrayToBase64(new Uint8Array(buf));
}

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
  objectUrl: string | null;
  blob: Blob | null;
  contentType: string;
  size: number;
}

interface WorkGalleryPanelProps {
  work: JsonRecord;
  category: 'sign' | 'picture' | 'extraPicture';
  getCachedCasePictures?: (caseNo: string) => JsonRecord[] | undefined;
  onCacheCasePictures?: (caseNo: string, rows: JsonRecord[]) => void;
}

export const WorkGalleryPanel: React.FC<WorkGalleryPanelProps> = ({
  work,
  category,
  getCachedCasePictures,
  onCacheCasePictures,
}) => {
  const { settings, refreshLogs, sendToReupload, showToast } = useAppStore();
  const { showContextMenu } = useContextMenu();

  const caseNo = String(work.caseNo ?? '').trim();
  const opMonth = String(work.opMonth ?? '').trim();
  const regionCode = String(work.regionCode ?? '').trim();
  const defaultExt8 = String(work.ext8 ?? '0').trim() || '0';

  const [items, setItems] = useState<GalleryItemState[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [resolvedPicSeqs, setResolvedPicSeqs] = useState<string[]>([]);
  const [previewItem, setPreviewItem] = useState<GalleryItemState | null>(null);

  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const objectUrlsRef = useRef<Set<string>>(new Set());

  const revokeAllObjectUrls = useCallback(() => {
    objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    objectUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
      revokeAllObjectUrls();
    };
  }, [revokeAllObjectUrls]);

  // 灯箱支持 Esc 关闭
  useEffect(() => {
    if (!previewItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewItem]);

  const fetchSingleImage = useCallback(
    async (item: GalleryItemState, batchSeq?: number) => {
      const expectedSeq = batchSeq ?? reqSeqRef.current;
      if (!mountedRef.current || expectedSeq !== reqSeqRef.current) return;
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
        if (!mountedRef.current || expectedSeq !== reqSeqRef.current) return;
        const ct = res.contentType || 'image/jpeg';
        const bytes = base64ToUint8Array(res.bytesBase64);
        const blob = new Blob([bytes as BlobPart], { type: ct });
        const objectUrl = URL.createObjectURL(blob);
        objectUrlsRef.current.add(objectUrl);
        setItems((prev) =>
          prev.map((it) => {
            if (it.key !== item.key) return it;
            if (it.objectUrl && it.objectUrl !== objectUrl) {
              URL.revokeObjectURL(it.objectUrl);
              objectUrlsRef.current.delete(it.objectUrl);
            }
            return {
              ...it,
              loading: false,
              error: null,
              objectUrl,
              blob,
              contentType: ct,
              size: res.size,
            };
          })
        );
      } catch (err) {
        if (!mountedRef.current || expectedSeq !== reqSeqRef.current) return;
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

  const loadGallery = useCallback(async (forceRefresh = false) => {
    if (!caseNo && category !== 'extraPicture') return;
    const seq = ++reqSeqRef.current;
    revokeAllObjectUrls();
    setPreviewItem(null);
    setLoadingList(true);
    setListError(null);
    setResolvedPicSeqs([]);
    setItems([]);

    try {
      let records: JsonRecord[];
      if (category === 'extraPicture') {
        const cachedCasePics = !forceRefresh && caseNo ? getCachedCasePictures?.(caseNo) : undefined;
        const extraRes = await queryWorkExtraPictures(work, cachedCasePics);
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        records = extraRes.records;
        setResolvedPicSeqs(extraRes.picSeqs);
        if (caseNo && !cachedCasePics && extraRes.casePictures.length > 0) {
          onCacheCasePictures?.(caseNo, extraRes.casePictures);
        }
      } else {
        records = await queryWorkLinked(category, caseNo, opMonth || undefined);
        if (!mountedRef.current || seq !== reqSeqRef.current) return;
        if (category === 'picture' && caseNo) {
          onCacheCasePictures?.(caseNo, records);
        }
      }
      void refreshLogs();

      const isPicKind = category === 'picture' || category === 'extraPicture';
      const prepared: GalleryItemState[] = records.map((rec, idx) => {
        const rawPath = String(
          category === 'sign' ? rec.signPath ?? '' : rec.picPath ?? ''
        ).trim();
        const title = String(
          category === 'sign'
            ? rec.signTypeName ?? rec.signType ?? `签字 #${idx + 1}`
            : rec.picTypeName ?? rec.picType ?? `${category === 'extraPicture' ? '附加图片' : '图片'} #${idx + 1}`
        );
        const picSeq = String(rec.picSeq ?? '').trim();

        let bucketName = '';
        let objectName = '';
        let ext8 = defaultExt8;
        let initErr: string | null = null;

        try {
          if (isPicKind) {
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
          key: `${category}-${idx}-${String(rec.id ?? '')}-${rawPath || picSeq}`,
          record: rec,
          title,
          picSeq: picSeq || objectName.replace(/\.[^.]+$/, ''),
          rawPath,
          bucketName,
          objectName,
          ext8,
          loading: initErr === null,
          error: initErr,
          objectUrl: null,
          blob: null,
          contentType: 'image/jpeg',
          size: 0,
        };
      });

      setItems(prepared);
      // 有界并发池拉取（最多 4 并发），防止多图工单瞬间打满连接与内存
      const queue = prepared.filter((it) => !it.error);
      let cursor = 0;
      const workerCount = Math.min(GALLERY_CONCURRENCY, queue.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < queue.length) {
            if (!mountedRef.current || seq !== reqSeqRef.current) return;
            const current = queue[cursor++];
            if (current) {
              await fetchSingleImage(current, seq);
            }
          }
        })
      );
      if (mountedRef.current && seq === reqSeqRef.current) {
        void refreshLogs();
      }
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setListError(extractErrorMessage(err));
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setLoadingList(false);
      }
    }
  }, [caseNo, category, defaultExt8, fetchSingleImage, getCachedCasePictures, onCacheCasePictures, opMonth, refreshLogs, revokeAllObjectUrls, settings, work]);

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  const handleDownloadImage = async (item: GalleryItemState) => {
    if (!item.blob) return;
    try {
      const fileName = sanitizeFileName(
        item.objectName || `${item.picSeq || caseNo}.jpg`,
        'image.jpg',
      );
      const base64 = await blobToBase64(item.blob);
      const saved = await saveBytesWithDialog(fileName, base64, item.contentType);
      if (saved) showToast(`已保存影像：${saved}`);
    } catch (err) {
      showToast(`保存图片失败：${extractErrorMessage(err)}`, true);
    }
  };

  const handleCopyImageBase64 = (item: GalleryItemState) => {
    if (!item.blob) return;
    void blobToBase64(item.blob)
      .then((b64) => copyTextToClipboard(b64))
      .then(() => showToast('已复制图片 Base64'))
      .catch(() => showToast('复制图片 Base64 失败', true));
  };

  const handleSendToReupload = (item: GalleryItemState) => {
    const crmId = String(work.crmId ?? work.sysAccept ?? '').trim();
    sendToReupload({
      region: regionCode || undefined,
      picSeq: item.picSeq || undefined,
      crmId: crmId || undefined,
    });
  };

  const copyText = (text: string, label: string) => {
    if (!text) return;
    void copyTextToClipboard(text)
      .then(() => showToast(`已复制${label}`))
      .catch(() => showToast(`复制${label}失败`, true));
  };

  const openGalleryContextMenu = (e: React.MouseEvent, item: GalleryItemState, inLightbox = false) => {
    showContextMenu(e, [
      { type: 'header', label: item.title },
      !inLightbox
        ? {
            key: 'preview',
            label: '放大灯箱预览',
            icon: <Maximize2 size={13} />,
            disabled: !item.objectUrl,
            onClick: () => setPreviewItem(item),
          }
        : {
            key: 'close-preview',
            label: '关闭灯箱预览',
            icon: <X size={13} />,
            onClick: () => setPreviewItem(null),
          },
      {
        key: 'download',
        label: '下载原图到本地…',
        icon: <Download size={13} />,
        disabled: !item.blob,
        onClick: () => void handleDownloadImage(item),
      },
      {
        key: 'copy-b64',
        label: '复制图片 Base64',
        icon: <Copy size={13} />,
        disabled: !item.blob,
        onClick: () => handleCopyImageBase64(item),
      },
      { type: 'divider' },
      item.picSeq
        ? {
            key: 'copy-seq',
            label: `复制 picSeq (${item.picSeq})`,
            icon: <Copy size={13} />,
            onClick: () => copyText(item.picSeq, 'picSeq'),
          }
        : null,
      item.bucketName && item.objectName
        ? {
            key: 'copy-obs',
            label: '复制 OBS 路径 (桶/对象)',
            icon: <Copy size={13} />,
            onClick: () => copyText(`${item.bucketName}/${item.objectName}`, 'OBS 路径'),
          }
        : null,
      { type: 'divider' },
      {
        key: 'reupload',
        label: '携带参数用于业务补传',
        icon: <CloudUpload size={13} />,
        onClick: () => {
          if (inLightbox) setPreviewItem(null);
          handleSendToReupload(item);
        },
      },
      !inLightbox
        ? {
            key: 'retry',
            label: '重新从 OBS 加载此图',
            icon: <RefreshCw size={13} />,
            onClick: () => void fetchSingleImage(item),
          }
        : null,
    ]);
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 800, fontSize: 13.5, color: 'var(--ink)' }}>
            {category === 'sign'
              ? '签字影像画廊（WO_SIGN_INFO）'
              : category === 'extraPicture'
                ? '附加图片画廊（WO_PIC_INFO · 按 picSeq 排除本单图片）'
                : '工单图片画廊（WO_PIC_INFO）'}
          </span>
          {category === 'extraPicture' && resolvedPicSeqs.length > 0 && (
            <span className="badge mono">picSeq: {resolvedPicSeqs.join(', ')}</span>
          )}
          <span className="badge mono">共 {items.length} 份</span>
        </div>

        <button
          type="button"
          className="btn btn-sm"
          disabled={loadingList}
          onClick={() => void loadGallery(true)}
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
          {category === 'extraPicture'
            ? resolvedPicSeqs.length === 0
              ? '当前工单缺少受理流水（sysAccept），暂无附加图片记录'
              : `按 picSeq (${resolvedPicSeqs.join(', ')}) 未查到「图片信息」之外的附加图片记录`
            : `当前工单暂无${category === 'sign' ? '签字' : '图片'}关联记录`}
        </div>
      ) : (
        <div className="gallery-grid">
          {items.map((item) => (
            <div
              key={item.key}
              className="gal-card"
              onContextMenu={(e) => openGalleryContextMenu(e, item, false)}
            >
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
                ) : item.objectUrl ? (
                  <>
                    <img
                      src={item.objectUrl}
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
                    disabled={!item.blob}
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
      {previewItem && previewItem.objectUrl && (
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
                src={previewItem.objectUrl}
                alt={previewItem.title}
                onContextMenu={(e) => openGalleryContextMenu(e, previewItem, true)}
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
