import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import {
  AlertTriangle,
  CloudUpload,
  Copy,
  Download,
  Loader2,
  Maximize2,
  RefreshCw,
} from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { PdfImageInspectModal } from '../../components/Pdf';
import { useAppConfig } from '../../store/appStore';
import { mapWithConcurrency } from '../../lib/async';
import {
  downloadObsFileBytes,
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
  bytes: Uint8Array | null;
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
  const { settings, refreshLogs, sendToReupload, showToast } = useAppConfig();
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

  const fetchSingleImage = useCallback(async (item: GalleryItemState, batchSeq?: number) => {
    const expectedSeq = batchSeq ?? reqSeqRef.current;
    if (!mountedRef.current || expectedSeq !== reqSeqRef.current) return;
    setItems((prev) =>
      prev.map((it) => (it.key === item.key ? { ...it, loading: true, error: null } : it)),
    );
    try {
      if (!item.bucketName || !item.objectName) {
        throw new Error('缺少 OBS 桶名或对象名，无法加载影像');
      }
      const res = await downloadObsFileBytes({
        bucketName: item.bucketName,
        objectName: item.objectName,
        ext8: item.ext8,
        expectedKind: 'image',
      });
      if (!mountedRef.current || expectedSeq !== reqSeqRef.current) return;
      const ct = res.contentType || 'image/jpeg';
      const cleanBytes = new Uint8Array(res.bytes.byteLength);
      cleanBytes.set(res.bytes);
      const blob = new Blob([cleanBytes as BlobPart], { type: ct });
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
            bytes: cleanBytes,
            contentType: ct,
            size: res.size,
          };
        }),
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
            : it,
        ),
      );
    }
  }, []);

  const loadGallery = useCallback(
    async (forceRefresh = false) => {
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
          const cachedCasePics =
            !forceRefresh && caseNo ? getCachedCasePictures?.(caseNo) : undefined;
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
            category === 'sign' ? (rec.signPath ?? '') : (rec.picPath ?? ''),
          ).trim();
          const title = String(
            category === 'sign'
              ? (rec.signTypeName ?? rec.signType ?? `签字 #${idx + 1}`)
              : (rec.picTypeName ??
                  rec.picType ??
                  `${category === 'extraPicture' ? '附加图片' : '图片'} #${idx + 1}`),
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
            bytes: null,
            contentType: 'image/jpeg',
            size: 0,
          };
        });

        setItems(prepared);
        const queue = prepared.filter((it) => !it.error);
        await mapWithConcurrency(queue, GALLERY_CONCURRENCY, async (current) => {
          if (!mountedRef.current || seq !== reqSeqRef.current) return;
          await fetchSingleImage(current, seq);
        });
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
    },
    [
      caseNo,
      category,
      defaultExt8,
      fetchSingleImage,
      getCachedCasePictures,
      onCacheCasePictures,
      opMonth,
      refreshLogs,
      revokeAllObjectUrls,
      settings,
      work,
    ],
  );

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  const handleDownloadImage = async (item: GalleryItemState) => {
    if (!item.bytes) return;
    try {
      const fileName = sanitizeFileName(
        item.objectName || `${item.picSeq || caseNo}.jpg`,
        'image.jpg',
      );
      const saved = await saveBytesWithDialog(
        fileName,
        uint8ArrayToBase64(item.bytes),
        item.contentType,
      );
      if (saved) showToast(`已保存影像：${saved}`);
    } catch (err) {
      showToast(`保存图片失败：${extractErrorMessage(err)}`, true);
    }
  };

  const handleCopyImageBase64 = (item: GalleryItemState) => {
    if (!item.bytes) return;
    void copyTextToClipboard(uint8ArrayToBase64(item.bytes))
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

  const handleClosePreview = useCallback(() => setPreviewItem(null), []);

  const openGalleryContextMenu = (e: React.MouseEvent, item: GalleryItemState) => {
    showContextMenu(e, [
      { type: 'header', label: item.title },
      {
        key: 'preview',
        label: '放大检视（尺寸 / MD5 / Base64）',
        icon: <Maximize2 size={13} />,
        disabled: !item.bytes,
        onClick: () => setPreviewItem(item),
      },
      {
        key: 'download',
        label: '下载原图到本地…',
        icon: <Download size={13} />,
        disabled: !item.bytes,
        onClick: () => void handleDownloadImage(item),
      },
      {
        key: 'copy-b64',
        label: '复制图片 Base64',
        icon: <Copy size={13} />,
        disabled: !item.bytes,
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
        onClick: () => handleSendToReupload(item),
      },
      {
        key: 'retry',
        label: '重新从 OBS 加载此图',
        icon: <RefreshCw size={13} />,
        onClick: () => void fetchSingleImage(item),
      },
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

        <Button
          size="small"
          loading={loadingList}
          icon={<RefreshCw size={12} />}
          onClick={() => void loadGallery(true)}
        >
          全部刷新
        </Button>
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
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            padding: 36,
          }}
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
              onContextMenu={(e) => openGalleryContextMenu(e, item)}
            >
              <div className="gal-stage">
                {item.loading ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 6,
                      color: 'var(--muted)',
                    }}
                  >
                    <Loader2
                      size={20}
                      className="animate-spin"
                      style={{ color: 'var(--accent)' }}
                    />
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
                    <Button
                      size="small"
                      icon={<RefreshCw size={12} />}
                      onClick={() => void fetchSingleImage(item)}
                    >
                      单图重试
                    </Button>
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
                    <Button
                      size="small"
                      icon={<Maximize2 size={13} />}
                      style={{ position: 'absolute', bottom: 8, right: 8, width: 28, height: 28 }}
                      title="放大检视"
                      onClick={() => setPreviewItem(item)}
                    />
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
                  <Button
                    size="small"
                    style={{ flex: 1 }}
                    disabled={!item.bytes}
                    icon={<Download size={12} />}
                    onClick={() => void handleDownloadImage(item)}
                  >
                    下载
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    style={{ flex: 1 }}
                    icon={<CloudUpload size={12} />}
                    onClick={() => handleSendToReupload(item)}
                  >
                    用于补传
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 统一复用全功能 PdfImageInspectModal 图像检视器（支持无级缩放平移、像素尺寸、MD5/SHA256 与 Base64 复制） */}
      <PdfImageInspectModal
        open={Boolean(previewItem && previewItem.bytes)}
        onClose={handleClosePreview}
        title={previewItem?.title}
        subtitle={
          previewItem
            ? `${previewItem.bucketName}/${previewItem.objectName} · ext8=${previewItem.ext8}`
            : undefined
        }
        bytes={previewItem?.bytes ?? undefined}
        mimeType={previewItem?.contentType}
        byteSize={previewItem?.size}
        downloadFileName={
          previewItem
            ? sanitizeFileName(
                previewItem.objectName || `${previewItem.picSeq || caseNo}.jpg`,
                'image.jpg',
              )
            : undefined
        }
      />
    </div>
  );
};
