import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Space, Steps, Tag } from 'antd';
import { ArrowLeft, ArrowRight, Code2, Copy, PenTool, Send } from 'lucide-react';
import { getEnvRiskTagColor } from '../../constants/theme';
import type { SignPicSaveResponse } from '../../types/ipc';
import {
  downloadObsFileBytes,
  extractErrorMessage,
  formatByteSize,
  formatJsonHtml,
  saveSignPicture,
} from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';
import {
  bytesToBase64,
  computeMd5Hex,
  detectImageMime,
} from '../../lib/pdfEngine';
import { useAppConfig } from '../../store/appStore';
import { SignPicStep1Form } from './SignPicStep1Form';
import { SignPicStep2Review } from './SignPicStep2Review';

export interface SignPicModalInitialValues {
  crmId?: string;
  region?: string;
  picSeq?: string;
  custType?: string;
  signType?: string;
  ext8?: string;
}

interface SignPicReuploadModalProps {
  open: boolean;
  initialValues?: SignPicModalInitialValues | null;
  onClose: () => void;
  onSuccess?: (res: SignPicSaveResponse) => void;
}

interface ErrorInfo {
  summary: string;
  detail: string;
}

export const SignPicReuploadModal: React.FC<SignPicReuploadModalProps> = ({
  open,
  initialValues,
  onClose,
  onSuccess,
}) => {
  const {
    settings,
    currentEnv,
    envLevel,
    showToast,
    refreshLogs,
    refreshReuploadHistory,
  } = useAppConfig();

  const [form] = Form.useForm();
  const [step, setStep] = useState<1 | 2>(1);
  const [crmId, setCrmId] = useState('');
  const [region, setRegion] = useState('');
  const [picSeq, setPicSeq] = useState('');
  const [custType, setCustType] = useState('3');
  const [signType, setSignType] = useState('1');
  const [ext8, setExt8] = useState('0');

  const [sourceMode, setSourceMode] = useState<'obs' | 'local'>('obs');
  const [picContent, setPicContent] = useState('');
  const [picMD5, setPicMD5] = useState('');
  const [previewBlobSource, setPreviewBlobSource] = useState<{
    bytes: Uint8Array;
    mime: string;
  } | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [imageSize, setImageSize] = useState(0);

  const [showFullBase64, setShowFullBase64] = useState(false);
  const [loadingImage, setLoadingImage] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ErrorInfo | null>(null);
  const sessionSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      sessionSeqRef.current += 1;
      return;
    }
    sessionSeqRef.current += 1;
    const initCrmId = initialValues?.crmId ?? '';
    const initRegion = initialValues?.region ?? '';
    const initPicSeq = initialValues?.picSeq ?? '';
    const initCustType = initialValues?.custType || '3';
    const initSignType = initialValues?.signType || '1';
    const initExt8 = initialValues?.ext8 || '0';

    setStep(1);
    setCrmId(initCrmId);
    setRegion(initRegion);
    setPicSeq(initPicSeq);
    setCustType(initCustType);
    setSignType(initSignType);
    setExt8(initExt8);
    form.setFieldsValue({
      crmId: initCrmId,
      region: initRegion,
      picSeq: initPicSeq,
      custType: initCustType,
      signType: initSignType,
    });
    setSourceMode(initPicSeq ? 'obs' : 'local');
    setPicContent('');
    setPicMD5('');
    setPreviewBlobSource(null);
    setSourceLabel('');
    setImageSize(0);
    setShowFullBase64(false);
    setErrorInfo(null);
  }, [open, initialValues, form]);

  // 统一使用 Blob ObjectURL 驱动预览，避免在 React state 中同时持有 picContent 与 dataUrl 双份大字符串（AGENTS.md §3.4）
  useEffect(() => {
    if (!open || !previewBlobSource || previewBlobSource.bytes.length === 0) {
      setPreviewUrl('');
      return;
    }
    const url = URL.createObjectURL(
      new Blob([previewBlobSource.bytes as BlobPart], { type: previewBlobSource.mime }),
    );
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [open, previewBlobSource]);

  const bucketOverridden = settings.bucket.trim().length > 0;
  const resolvedBucket = bucketOverridden
    ? settings.bucket.trim()
    : `receipt${region.trim() || '<地市>'}`;
  const resolvedObject = useMemo(() => {
    const seq = picSeq.trim();
    if (!seq) return '<picSeq>.jpg';
    return seq.toLowerCase().endsWith('.jpg') ? seq : `${seq}.jpg`;
  }, [picSeq]);

  const fullRequestUrl = useMemo(() => {
    const base = (currentEnv.baseUrl || '').replace(/\/+$/, '');
    return `${base || '<未配置服务地址>'}/cmdjs00301/agapi/pic/save`;
  }, [currentEnv.baseUrl]);

  const buildPayload = useCallback(
    (content: string) => ({
      crmId: crmId.trim(),
      picSeq: picSeq.trim(),
      woSignList: [{ picMD5, custType: custType.trim(), picContent: content, signType: signType.trim() }],
      region: region.trim(),
    }),
    [crmId, picSeq, picMD5, custType, signType, region]
  );

  // 仅在弹窗打开且进入第 2 步「JSON 预览确认」时计算大字符串序列化与语法高亮，Step 1 输入表单时 0 开销
  const previewHtml = useMemo(() => {
    if (!open || step !== 2) return '';
    const previewContent =
      !showFullBase64 && picContent.length > 120
        ? `${picContent.slice(0, 120)}...（共 ${picContent.length} 字符，可切换上方“展开完整 Base64”开关查看）`
        : picContent;
    return formatJsonHtml(buildPayload(previewContent));
  }, [buildPayload, open, picContent, showFullBase64, step]);

  const fullPayloadJson = useMemo(() => {
    if (!open || step !== 2) return '';
    return JSON.stringify(buildPayload(picContent), null, 2);
  }, [buildPayload, open, picContent, step]);
  const busy = loadingImage || submitting;

  const copyToClipboard = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      void copyTextToClipboard(text)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast(`复制${label}失败，请手动选取复制`, true));
    },
    [showToast]
  );

  const handleFormValuesChange = useCallback((allValues: Record<string, string>) => {
    setCrmId(allValues.crmId ?? '');
    setRegion(allValues.region ?? '');
    setPicSeq(allValues.picSeq ?? '');
    setCustType(allValues.custType ?? '');
    setSignType(allValues.signType ?? '');
  }, []);

  const handleLoadFromObs = useCallback(async () => {
    if (busy) return;
    const trimmedRegion = region.trim();
    const trimmedSeq = picSeq.trim();
    if (!bucketOverridden && !trimmedRegion) {
      setErrorInfo({
        summary: '请先填写地市编码（region）',
        detail: '未配置全局 OBS 桶覆盖时，需要根据 region 拼接默认桶名 receipt{region}。',
      });
      return;
    }
    if (!trimmedSeq) {
      setErrorInfo({
        summary: '请先填写图片流水（picSeq）',
        detail: 'OBS 对象名按 {picSeq}.jpg 规则拼接，picSeq 不能为空。',
      });
      return;
    }

    const bucketName = bucketOverridden ? settings.bucket.trim() : `receipt${trimmedRegion}`;
    const objectName = trimmedSeq.toLowerCase().endsWith('.jpg')
      ? trimmedSeq
      : `${trimmedSeq}.jpg`;
    const effectiveExt8 = ext8.trim() || '0';

    const seq = ++sessionSeqRef.current;
    setLoadingImage(true);
    setErrorInfo(null);
    try {
      const resp = await downloadObsFileBytes({
        bucketName,
        objectName,
        ext8: effectiveExt8,
        expectedKind: 'image',
      });
      if (!mountedRef.current || seq !== sessionSeqRef.current) return;
      if (resp.bytes.length === 0) throw new Error('OBS 返回图片内容为空');
      const base64Str = bytesToBase64(resp.bytes);
      const md5 = computeMd5Hex(base64Str);
      const mime =
        resp.contentType && resp.contentType.startsWith('image/')
          ? resp.contentType
          : detectImageMime(resp.bytes);
      setPicContent(base64Str);
      setPicMD5(md5);
      setPreviewBlobSource({ bytes: resp.bytes, mime });
      setSourceLabel(`OBS · ${bucketName} / ${objectName}`);
      setImageSize(resp.size || resp.bytes.length);
      showToast(`已从 OBS 加载图片（${formatByteSize(resp.size || resp.bytes.length)}）并计算 picMD5`);
      void refreshLogs();
    } catch (err) {
      if (!mountedRef.current || seq !== sessionSeqRef.current) return;
      setErrorInfo({
        summary: `从 OBS 加载图片失败（${bucketName} / ${objectName}）`,
        detail: extractErrorMessage(err),
      });
      void refreshLogs();
    } finally {
      if (mountedRef.current && seq === sessionSeqRef.current) {
        setLoadingImage(false);
      }
    }
  }, [bucketOverridden, busy, ext8, picSeq, refreshLogs, region, settings.bucket, showToast]);

  const handlePickLocalFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || busy) return;

      const seq = ++sessionSeqRef.current;
      setLoadingImage(true);
      setErrorInfo(null);
      try {
        const buf = await file.arrayBuffer();
        if (!mountedRef.current || seq !== sessionSeqRef.current) return;
        const bytes = new Uint8Array(buf);
        if (bytes.length === 0) throw new Error('所选图片文件为空');
        const mime = detectImageMime(bytes);
        const base64Str = bytesToBase64(bytes);
        const md5 = computeMd5Hex(base64Str);

        setPicContent(base64Str);
        setPicMD5(md5);
        setPreviewBlobSource({ bytes, mime });
        setSourceLabel(`本地 · ${file.name}`);
        setImageSize(bytes.length);
        showToast(`已读取本地图片 ${file.name} 并计算 picMD5`);
      } catch (err) {
        if (!mountedRef.current || seq !== sessionSeqRef.current) return;
        setErrorInfo({
          summary: '读取本地图片失败',
          detail: extractErrorMessage(err),
        });
      } finally {
        if (mountedRef.current && seq === sessionSeqRef.current) {
          setLoadingImage(false);
        }
      }
    },
    [busy, showToast]
  );

  const handleLoadFromObsClick = useCallback(() => {
    void handleLoadFromObs();
  }, [handleLoadFromObs]);

  const handlePickLocalFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      void handlePickLocalFile(e);
    },
    [handlePickLocalFile],
  );

  const handleClearImage = useCallback(() => {
    if (busy) return;
    setPicContent('');
    setPicMD5('');
    setPreviewBlobSource(null);
    setSourceLabel('');
    setImageSize(0);
    setErrorInfo(null);
  }, [busy]);

  const handleEnterPreview = async () => {
    if (busy) return;
    try {
      await form.validateFields();
    } catch {
      setErrorInfo({
        summary: '请先完善必填业务参数',
        detail: 'crmId、region、picSeq、custType、signType 均不可留空。',
      });
      return;
    }
    if (!picContent.trim()) {
      setErrorInfo({
        summary: '请先选择本地图片或从 OBS 加载图片',
        detail: 'picContent 不能为空，无法计算 32 位小写 picMD5。',
      });
      return;
    }
    setErrorInfo(null);
    setShowFullBase64(false);
    setStep(2);
  };

  const handleSubmit = async () => {
    if (busy) return;
    setSubmitting(true);
    setErrorInfo(null);
    try {
      const res = await saveSignPicture({
        crmId: crmId.trim(),
        picSeq: picSeq.trim(),
        region: region.trim(),
        picContent: picContent.trim(),
        custType: custType.trim(),
        signType: signType.trim(),
        sourceLabel: sourceLabel || '未知来源',
        imageSize,
      });
      void refreshLogs();
      void refreshReuploadHistory();

      if (!res.success) {
        const detailLines = [
          `HTTP ${res.statusCode} · ${res.durationMs}ms`,
          `URL: ${res.requestUrl || fullRequestUrl}`,
          ...(res.location ? [`Location: ${res.location}`] : []),
          '',
          res.detail || res.rawBody || '<空响应体>',
        ].join('\n');
        setErrorInfo({
          summary: res.message || `HTTP ${res.statusCode} 补传失败`,
          detail: detailLines,
        });
        showToast(res.message || '甩单签字图片补传失败', true);
        return;
      }

      showToast(`${res.message || '补传成功'} · crmId=${crmId.trim()}`);
      onSuccess?.(res);
      onClose();
    } catch (err) {
      setErrorInfo({
        summary: '调用补传接口失败（网络或运行时异常）',
        detail: `目标 URL：POST ${fullRequestUrl}\n\n${extractErrorMessage(err)}`,
      });
      showToast('补传请求异常，请查看错误详情', true);
      void refreshLogs();
      void refreshReuploadHistory();
    } finally {
      setSubmitting(false);
    }
  };

  const envTagColor = getEnvRiskTagColor(envLevel);

  return (
    <Modal
      open={open}
      width={800}
      centered
      destroyOnHidden
      mask={{ closable: !busy }}
      closable={!busy}
      keyboard={!busy}
      onCancel={() => {
        if (!busy) onClose();
      }}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div className="tc-ico" style={{ width: 32, height: 32, borderRadius: 8 }}><PenTool size={15} /></div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <Space size={8} wrap>
              <span style={{ fontWeight: 800, fontSize: 15 }}>甩单签字图片补传</span>
              <Tag color={envTagColor}>{currentEnv.name}</Tag>
            </Space>
            <div className="mono" style={{ fontSize: 11, fontWeight: 500, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={fullRequestUrl}>
              POST {fullRequestUrl}
            </div>
          </div>
        </div>
      }
      footer={
        step === 1 ? (
          <Space>
            <Button disabled={busy} onClick={onClose}>取消</Button>
            <Button type="primary" disabled={busy} icon={<Code2 size={14} />} onClick={() => void handleEnterPreview()}>
              <Space size={4}><span>下一步：预览请求体 JSON</span><ArrowRight size={14} /></Space>
            </Button>
          </Space>
        ) : (
          <Space>
            <Button disabled={submitting} icon={<ArrowLeft size={14} />} onClick={() => { setStep(1); setErrorInfo(null); }}>返回修改</Button>
            <Button type="primary" danger loading={submitting} icon={<Send size={14} />} onClick={() => void handleSubmit()}>
              {submitting ? '正在推送…' : `确认推送至「${currentEnv.name.split(' · ')[0]}」`}
            </Button>
          </Space>
        )
      }
      styles={{ body: { maxHeight: '72vh', overflowY: 'auto', paddingTop: 12 } }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Steps
          size="small"
          current={step - 1}
          items={[
            { title: '填写参数与加载图片', content: '配置业务字段并生成 32 位 picMD5' },
            { title: '请求体 JSON 预览确认', content: '核对完整 URL 与请求体后正式推送' },
          ]}
        />

        {step === 1 ? (
          <SignPicStep1Form
            form={form}
            busy={busy}
            loadingImage={loadingImage}
            sourceMode={sourceMode}
            resolvedBucket={resolvedBucket}
            bucketOverridden={bucketOverridden}
            resolvedObject={resolvedObject}
            ext8={ext8}
            picContent={picContent}
            picMD5={picMD5}
            previewUrl={previewUrl}
            sourceLabel={sourceLabel}
            imageSize={imageSize}
            onValuesChange={handleFormValuesChange}
            onSourceModeChange={setSourceMode}
            onExt8Change={setExt8}
            onLoadFromObs={handleLoadFromObsClick}
            onPickLocalFile={handlePickLocalFileChange}
            onClearImage={handleClearImage}
          />
        ) : (
          <SignPicStep2Review
            envName={currentEnv.name}
            envLevel={envLevel}
            envTagColor={envTagColor}
            fullRequestUrl={fullRequestUrl}
            imageSize={imageSize}
            picMD5={picMD5}
            sourceLabel={sourceLabel}
            showFullBase64={showFullBase64}
            previewHtml={previewHtml}
            fullPayloadJson={fullPayloadJson}
            onToggleFullBase64={setShowFullBase64}
            onCopy={copyToClipboard}
          />
        )}

        {errorInfo ? (
          <Alert
            type="error"
            showIcon
            title={<span style={{ fontWeight: 700 }}>{errorInfo.summary}</span>}
            action={
              <Button
                size="small"
                danger
                icon={<Copy size={12} />}
                onClick={() =>
                  copyToClipboard(`${errorInfo.summary}\n${errorInfo.detail}`, '完整错误详情')
                }
              >
                复制错误
              </Button>
            }
            description={
              <pre className="err-pre" style={{ maxHeight: 200, overflow: 'auto', marginTop: 6 }}>
                {errorInfo.detail}
              </pre>
            }
          />
        ) : null}
      </div>
    </Modal>
  );
};
