import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Modal,
  Progress,
  Space,
  Steps,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ArrowRight,
  CheckCircle2,
  CloudUpload,
  Loader2,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react';
import type { CertBatchRunItemRecord } from '../../types/ipc';
import {
  backupFileLocally,
  extractErrorMessage,
  formatByteSize,
  isTauriRuntime,
  PDF_UPLOAD_FILE_LIMIT,
  PDF_UPLOAD_LIMIT_BYTES,
  saveCertBatchRun,
  uploadObsFile,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import { bytesToBase64, computeSha256Hex } from '../../lib/pdfEngine';
import type { EnvRiskLevel } from '../../store/appStore';
import { AntiPastePhraseInput, ObsModalTitleBadge } from '../../components/Modals/ObsWriteGuard';
import { PdfOptimizeBadges } from '../../components/Pdf';
import { AppDataTable } from '../../components/Table/AppDataTable';
import {
  ensurePicCandidateBytesLoaded,
  type CertBatchOrderItem,
  type CertPicCandidate,
} from './certBatchHelpers';
import { auditStatusMeta } from './idCardDefectAuditor';

interface CertBatchUploadModalProps {
  open: boolean;
  envName: string;
  envLevel: EnvRiskLevel;
  folderPath: string;
  onlyAbnormal: boolean;
  orders: CertBatchOrderItem[];
  uploadableOrders: CertBatchOrderItem[];
  onClose: () => void;
  onMarkOrderUploaded: (orderNo: string, uploadedAt: string) => void;
  onAfterUpload: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
}

interface DualUploadProgressItem {
  orderNo: string;
  caseNo: string;
  auditStatus: string;
  needPdf: boolean;
  pdfBucket: string;
  pdfObject: string;
  pdfExt8: string;
  pdfSize: number;
  pdfBackupPath: string;
  pdfBackupSha: string;
  pdfDone: boolean;
  needPic: boolean;
  picSourceKind: 'picture' | 'extraPicture' | '';
  picSeq: string;
  picBucket: string;
  picObject: string;
  picExt8: string;
  picSize: number;
  picBackupPath: string;
  picBackupSha: string;
  picDone: boolean;
  status: 'ready' | 'uploading' | 'uploaded' | 'failed' | 'cancelled';
  message: string;
}

const STEP1_COLUMNS: ColumnsType<CertBatchOrderItem> = [
  {
    title: '订单号 / 单据号',
    key: 'order',
    width: 178,
    render: (_, r) => (
      <div>
        <div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
          {r.orderNo}
        </div>
        <div className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>
          {r.target?.caseNo}
        </div>
      </div>
    ),
  },
  {
    title: '异常类型',
    key: 'audit',
    width: 96,
    render: (_, r) => {
      if (!r.onlinePrimaryAuditStatus || r.onlinePrimaryAuditStatus === 'NOT_IDCARD') {
        return <Tag>人工指定</Tag>;
      }
      const m = auditStatusMeta(r.onlinePrimaryAuditStatus);
      return <Tag color={m.color}>{m.short}</Tag>;
    },
  },
  {
    title: '单据 PDF 覆盖目标',
    key: 'pdfTarget',
    ellipsis: true,
    render: (_, r) => {
      if (!r.selectedPdfSlotKey || !r.repairedPdfBytes || !r.target) {
        return <Tag>不修改 PDF</Tag>;
      }
      return (
        <div>
          <div className="mono" style={{ fontSize: 11.5 }}>
            {r.target.bucketName} / {r.target.objectName} (ext8={r.target.ext8})
          </div>
          <Space size={4} wrap>
            <PdfOptimizeBadges
              compactCell
              optimizeInfo={r.optimizeInfo}
              byteSize={r.repairedPdfBytes.length}
            />
          </Space>
        </div>
      );
    },
  },
  {
    title: 'OBS picInfo 图片覆盖目标',
    key: 'picTarget',
    ellipsis: true,
    render: (_, r) => {
      const pic = r.picCandidates.find((p) => p.key === r.selectedPicKey);
      if (!pic) {
        return r.isPdfOnlyReplace ? (
          <Tag color="purple">单侧仅改PDF（wopic无图）</Tag>
        ) : (
          <Tag>不修改 picInfo</Tag>
        );
      }
      return (
        <div>
          <div className="mono" style={{ fontSize: 11.5 }}>
            {pic.bucketName} / {pic.objectName} (ext8={pic.ext8})
          </div>
          <Space size={4}>
            <Tag
              color={pic.sourceKind === 'extraPicture' ? 'purple' : 'cyan'}
              style={{ margin: 0, fontSize: 10 }}
            >
              {pic.sourceKind === 'extraPicture' ? '附加图片' : '图片信息'}
            </Tag>
            <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
              新图 {formatByteSize(r.localJpgBytes?.length ?? r.localFileSize)}
            </span>
          </Space>
        </div>
      );
    },
  },
];

const STEP2_COLUMNS: ColumnsType<DualUploadProgressItem> = [
  {
    title: '单据号',
    dataIndex: 'caseNo',
    key: 'caseNo',
    width: 165,
    render: (v: string) => (
      <span className="mono" style={{ fontWeight: 700 }}>
        {v}
      </span>
    ),
  },
  {
    title: '原件 PDF 本地备份',
    key: 'pdfBackup',
    ellipsis: { showTitle: false },
    render: (_, r) =>
      r.needPdf ? (
        <Tooltip title={`${r.pdfBackupPath} (SHA-256: ${r.pdfBackupSha})`}>
          <div className="mono" style={{ fontSize: 11 }}>
            <div>{r.pdfBackupPath}</div>
            <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>
              SHA256: {r.pdfBackupSha.slice(0, 14)}…
            </Typography.Text>
          </div>
        </Tooltip>
      ) : (
        <span style={{ color: 'var(--muted)', fontSize: 11 }}>未涉及 PDF 覆盖</span>
      ),
  },
  {
    title: '原件 picInfo 本地备份',
    key: 'picBackup',
    ellipsis: { showTitle: false },
    render: (_, r) =>
      r.needPic ? (
        <Tooltip title={`${r.picBackupPath} (SHA-256: ${r.picBackupSha})`}>
          <div className="mono" style={{ fontSize: 11 }}>
            <div>{r.picBackupPath}</div>
            <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>
              SHA256: {r.picBackupSha.slice(0, 14)}…
            </Typography.Text>
          </div>
        </Tooltip>
      ) : (
        <span style={{ color: 'var(--muted)', fontSize: 11 }}>未涉及 picInfo 覆盖</span>
      ),
  },
];

const STEP3_STATUS_MAP: Record<DualUploadProgressItem['status'], { color: string; label: string }> =
  {
    ready: { color: 'warning', label: '待覆盖' },
    uploading: { color: 'processing', label: '覆盖中' },
    uploaded: { color: 'success', label: '已覆盖' },
    failed: { color: 'error', label: '失败' },
    cancelled: { color: 'default', label: '已停止' },
  };

const STEP3_COLUMNS: ColumnsType<DualUploadProgressItem> = [
  {
    title: '状态',
    dataIndex: 'status',
    key: 'status',
    width: 92,
    render: (st: DualUploadProgressItem['status']) => {
      const m = STEP3_STATUS_MAP[st];
      const icon =
        st === 'uploading' ? (
          <Loader2 size={10} className="animate-spin" style={{ marginRight: 3 }} />
        ) : st === 'uploaded' ? (
          <CheckCircle2 size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />
        ) : st === 'failed' ? (
          <XCircle size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />
        ) : undefined;
      return (
        <Tag color={m.color} icon={icon}>
          {m.label}
        </Tag>
      );
    },
  },
  {
    title: '订单号',
    dataIndex: 'orderNo',
    key: 'orderNo',
    width: 158,
    render: (v: string) => <span className="mono">{v}</span>,
  },
  {
    title: '双目标进度',
    key: 'sub',
    width: 156,
    render: (_, r) => (
      <Space size={4}>
        {r.needPic && (
          <Tag color={r.picDone ? 'success' : 'default'} style={{ margin: 0, fontSize: 10.5 }}>
            picInfo {r.picDone ? '✓' : '…'}
          </Tag>
        )}
        {r.needPdf && (
          <Tag color={r.pdfDone ? 'success' : 'default'} style={{ margin: 0, fontSize: 10.5 }}>
            PDF {r.pdfDone ? '✓' : '…'}
          </Tag>
        )}
      </Space>
    ),
  },
  {
    title: '执行结果',
    dataIndex: 'message',
    key: 'message',
    ellipsis: { showTitle: false },
    render: (v: string) => <Tooltip title={v}>{v}</Tooltip>,
  },
];

export const CertBatchUploadModal: React.FC<CertBatchUploadModalProps> = React.memo(
  ({
    open,
    envName,
    envLevel,
    folderPath,
    onlyAbnormal,
    orders,
    uploadableOrders,
    onClose,
    onMarkOrderUploaded,
    onAfterUpload,
    showToast,
  }) => {
    const [uploadStep, setUploadStep] = useState<1 | 2 | 3>(1);
    const [sessionCandidates, setSessionCandidates] = useState<CertBatchOrderItem[]>([]);
    const [pickedUploadOrders, setPickedUploadOrders] = useState<string[]>([]);
    const [targetsChecked, setTargetsChecked] = useState(false);
    const [backupsChecked, setBackupsChecked] = useState(false);
    const [backingUp, setBackingUp] = useState(false);
    const [uploadItems, setUploadItems] = useState<DualUploadProgressItem[]>([]);
    const [confirmPhrase, setConfirmPhrase] = useState('');
    const [uploading, setUploading] = useState(false);
    const [uploadFinished, setUploadFinished] = useState(false);
    const [uploadErr, setUploadErr] = useState<string | null>(null);

    const stopUploadRef = useRef(false);
    const wasOpenRef = useRef(false);
    const mountedRef = useRef(true);
    const uploadableOrdersRef = useRef(uploadableOrders);
    uploadableOrdersRef.current = uploadableOrders;
    const ordersRef = useRef(orders);
    ordersRef.current = orders;

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        stopUploadRef.current = true;
      };
    }, []);

    useEffect(() => {
      const opening = open && !wasOpenRef.current;
      wasOpenRef.current = open;
      if (!opening) return;
      const snapshot = [...uploadableOrdersRef.current];
      setSessionCandidates(snapshot);
      setPickedUploadOrders(snapshot.map((o) => o.orderNo));
      setUploadStep(1);
      setTargetsChecked(false);
      setBackupsChecked(false);
      setBackingUp(false);
      setUploadItems([]);
      setConfirmPhrase('');
      setUploading(false);
      setUploadFinished(false);
      setUploadErr(null);
      stopUploadRef.current = false;
    }, [open]);

    const uploadProgressStats = useMemo(() => {
      const total = uploadItems.length;
      if (total === 0) return { done: 0, failed: 0, percent: 0 };
      const done = uploadItems.filter((it) => it.status === 'uploaded').length;
      const failed = uploadItems.filter(
        (it) => it.status === 'failed' || it.status === 'cancelled',
      ).length;
      return { done, failed, percent: Math.round(((done + failed) / total) * 100) };
    }, [uploadItems]);

    const { oversizePickedCount, localAbnormalPickedCount } = useMemo(() => {
      const pickedSet = new Set(pickedUploadOrders);
      let oversize = 0;
      let localBad = 0;
      for (const o of sessionCandidates) {
        if (!pickedSet.has(o.orderNo)) continue;
        if (o.selectedPdfSlotKey && o.repairedPdfBytes) {
          const exceeds = o.optimizeInfo
            ? !o.optimizeInfo.fits
            : o.repairedPdfBytes.length > PDF_UPLOAD_FILE_LIMIT;
          if (exceeds) oversize += 1;
        }
        if (o.localAudit?.isAbnormal) localBad += 1;
      }
      return { oversizePickedCount: oversize, localAbnormalPickedCount: localBad };
    }, [pickedUploadOrders, sessionCandidates]);

    const handleProceedToBackup = async () => {
      const pickedSet = new Set(pickedUploadOrders);
      const selectedList = sessionCandidates.filter((o) => pickedSet.has(o.orderNo));
      if (selectedList.length === 0) {
        setUploadErr('请至少勾选 1 笔待上传订单');
        return;
      }

      setBackingUp(true);
      setUploadErr(null);
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const subDir = `cert-batch-${stamp}`;
      const prepared: DualUploadProgressItem[] = [];

      try {
        for (const o of selectedList) {
          const target = o.target!;
          const needPdf = Boolean(o.selectedPdfSlotKey && o.repairedPdfBytes);
          let selectedPic: CertPicCandidate | null =
            o.picCandidates.find((p) => p.key === o.selectedPicKey) ?? null;
          const needPic = Boolean(selectedPic);

          if (!needPdf && !needPic) {
            throw new Error(`订单 ${o.orderNo} 未选中任何待覆盖目标`);
          }

          let pdfBackupPath = '';
          let pdfBackupSha = '';
          if (needPdf) {
            if (!target.pdfBytes) {
              throw new Error(`单据 ${target.caseNo} 缺少线上原件 PDF 字节，无法执行本地备份`);
            }
            const pdfName = sanitizeFileName(
              `${target.caseNo}_orig_pdf_${o.orderNo}.pdf`,
              `orig_pdf_${o.orderNo}.pdf`,
            );
            try {
              const bRes = await backupFileLocally(
                pdfName,
                bytesToBase64(target.pdfBytes),
                subDir,
              );
              pdfBackupPath = bRes.path;
              pdfBackupSha = bRes.sha256;
            } catch (backupErr) {
              if (isTauriRuntime()) {
                throw new Error(
                  `单据 ${target.caseNo} 原件 PDF 本地备份失败，已阻断覆盖上传：${extractErrorMessage(backupErr)}`,
                );
              }
              pdfBackupPath = `下载/单据修复备份/${subDir}/${pdfName}`;
              pdfBackupSha = await computeSha256Hex(target.pdfBytes);
            }
          }

          let picBackupPath = '';
          let picBackupSha = '';
          if (needPic && selectedPic) {
            selectedPic = await ensurePicCandidateBytesLoaded(selectedPic);
            if (!selectedPic.origBytes || selectedPic.origBytes.length === 0) {
              throw new Error(
                `单据 ${target.caseNo} 的线上原图 (${selectedPic.objectName}) 无法读取备份，已阻断覆盖上传`,
              );
            }
            const picName = sanitizeFileName(
              `${target.caseNo}_orig_pic_${selectedPic.objectName}`,
              `orig_pic_${o.orderNo}.jpg`,
            );
            try {
              const pRes = await backupFileLocally(
                picName,
                bytesToBase64(selectedPic.origBytes),
                subDir,
              );
              picBackupPath = pRes.path;
              picBackupSha = pRes.sha256;
            } catch (backupErr) {
              if (isTauriRuntime()) {
                throw new Error(
                  `单据 ${target.caseNo} 原件 picInfo 图片本地备份失败，已阻断覆盖上传：${extractErrorMessage(backupErr)}`,
                );
              }
              picBackupPath = `下载/单据修复备份/${subDir}/${picName}`;
              picBackupSha = await computeSha256Hex(selectedPic.origBytes);
            }
          }

          prepared.push({
            orderNo: o.orderNo,
            caseNo: target.caseNo,
            auditStatus: o.onlinePrimaryAuditStatus ?? '',
            needPdf,
            pdfBucket: target.bucketName,
            pdfObject: target.objectName,
            pdfExt8: target.ext8,
            pdfSize: o.repairedPdfBytes?.length ?? 0,
            pdfBackupPath,
            pdfBackupSha,
            pdfDone: !needPdf,
            needPic,
            picSourceKind: selectedPic?.sourceKind ?? '',
            picSeq: selectedPic?.picSeq ?? '',
            picBucket: selectedPic?.bucketName ?? '',
            picObject: selectedPic?.objectName ?? '',
            picExt8: selectedPic?.ext8 ?? '0',
            picSize: o.localJpgBytes?.length ?? o.localFileSize,
            picBackupPath,
            picBackupSha,
            picDone: !needPic,
            status: 'ready',
            message: '线上双原件已落盘备份，等待上传',
          });
        }

        if (!mountedRef.current) return;
        setUploadItems(prepared);
        setUploadStep(2);
        showToast(`已完成 ${prepared.length} 笔订单线上原件本地备份`);
      } catch (err) {
        if (!mountedRef.current) return;
        setUploadErr(extractErrorMessage(err));
      } finally {
        if (mountedRef.current) setBackingUp(false);
      }
    };

    const handleRunBatchUpload = async () => {
      if (uploading) return;
      if (confirmPhrase.trim() !== '上传生产') {
        setUploadErr('请手动输入确认口令「上传生产」');
        return;
      }
      setUploading(true);
      setUploadErr(null);
      setUploadFinished(false);
      stopUploadRef.current = false;

      const working = [...uploadItems];
      let uploadedCount = 0;

      for (let i = 0; i < working.length; i += 1) {
        const item = working[i];
        if (item.status === 'uploaded') {
          uploadedCount += 1;
          continue;
        }
        if (stopUploadRef.current) {
          working[i] = { ...item, status: 'cancelled', message: '已手动停止后续上传' };
          setUploadItems([...working]);
          continue;
        }

        const orderObj =
          sessionCandidates.find((o) => o.orderNo === item.orderNo) ??
          ordersRef.current.find((o) => o.orderNo === item.orderNo);
        if (!orderObj) {
          working[i] = { ...item, status: 'failed', message: '未找到订单上下文' };
          if (mountedRef.current) setUploadItems([...working]);
          continue;
        }

        let picDone = item.picDone;
        let pdfDone = item.pdfDone;
        const stepNotes: string[] = [];
        let errNote = '';

        working[i] = { ...item, status: 'uploading', message: '正在覆盖上传至 OBS /test/look…' };
        if (mountedRef.current) setUploadItems([...working]);

        // 1. 覆盖上传 OBS WO_PIC_INFO 证件照
        if (item.needPic && !picDone) {
          if (!orderObj.localJpgBytes) {
            errNote = '缺少本地新身份证 JPG 字节';
          } else {
            try {
              const resPic = await uploadObsFile({
                bucketName: item.picBucket,
                objectName: item.picObject,
                ext8: item.picExt8,
                fileName: item.picObject,
                bytesBase64: bytesToBase64(orderObj.localJpgBytes),
              });
              if (resPic.success) {
                picDone = true;
                stepNotes.push(`picInfo 成功 (${resPic.durationMs}ms)`);
              } else {
                errNote = `picInfo 上传失败 (HTTP ${resPic.status}: ${resPic.body || '<空>'})`;
              }
            } catch (err) {
              errNote = `picInfo 上传异常：${extractErrorMessage(err)}`;
            }
          }
        } else if (item.needPic && picDone) {
          stepNotes.push('picInfo 已完成');
        }

        // 2. 覆盖上传修复后单据 PDF（仅当 picInfo 未出错或无需传 picInfo 时继续，防止状态不一致）
        if (!errNote && item.needPdf && !pdfDone) {
          if (!orderObj.repairedPdfBytes) {
            errNote = '缺少合成修复后 PDF 字节';
          } else {
            try {
              const resPdf = await uploadObsFile({
                bucketName: item.pdfBucket,
                objectName: item.pdfObject,
                ext8: item.pdfExt8,
                fileName: item.pdfObject,
                bytesBase64: bytesToBase64(orderObj.repairedPdfBytes),
              });
              if (resPdf.success) {
                pdfDone = true;
                stepNotes.push(`PDF 成功 (${resPdf.durationMs}ms)`);
              } else {
                errNote = `PDF 上传失败 (HTTP ${resPdf.status}: ${resPdf.body || '<空>'})`;
              }
            } catch (err) {
              errNote = `PDF 上传异常：${extractErrorMessage(err)}`;
            }
          }
        } else if (item.needPdf && pdfDone) {
          stepNotes.push('PDF 已完成');
        }

        if (!errNote && picDone && pdfDone) {
          uploadedCount += 1;
          working[i] = {
            ...item,
            picDone: true,
            pdfDone: true,
            status: 'uploaded',
            message: `覆盖完成：${stepNotes.join(' · ')}`,
          };
          onMarkOrderUploaded(item.orderNo, new Date().toLocaleTimeString());
        } else {
          const partialPrefix = stepNotes.length > 0 ? `${stepNotes.join(' · ')}；` : '';
          working[i] = {
            ...item,
            picDone,
            pdfDone,
            status: 'failed',
            message: `${partialPrefix}${errNote || '未完成全部目标上传'}`,
          };
        }

        if (mountedRef.current) setUploadItems([...working]);
      }

      try {
        const latestOrders = ordersRef.current;
        const records: CertBatchRunItemRecord[] = latestOrders.map((o) => {
          const up = working.find((w) => w.orderNo === o.orderNo);
          const pic = o.picCandidates.find((p) => p.key === o.selectedPicKey);
          return {
            orderNo: o.orderNo,
            status: up ? up.status : o.status,
            caseNo: o.target?.caseNo ?? '',
            pdfObject:
              o.target && o.selectedPdfSlotKey
                ? `${o.target.bucketName}/${o.target.objectName}`
                : '',
            picSeq: pic?.picSeq ?? '',
            picObject: pic ? `${pic.bucketName}/${pic.objectName}` : '',
            auditStatus: o.onlinePrimaryAuditStatus ?? '',
            summary: up ? up.message : o.summary,
          };
        });
        await saveCertBatchRun({
          envName,
          folderPath,
          onlyAbnormal,
          totalOrders: latestOrders.length,
          repairedCount: working.length,
          uploadedCount,
          items: records,
        });
        await onAfterUpload();
      } catch (err) {
        if (mountedRef.current) {
          setUploadErr(`上传执行完毕，但保存 SQLite 审计记录失败：${extractErrorMessage(err)}`);
        }
      }

      if (!mountedRef.current) return;
      setUploading(false);
      setUploadFinished(true);
      showToast(`批量证件照覆盖结束：成功 ${uploadedCount} / ${working.length} 笔`);
    };

    const hasFailedOrCancelled = useMemo(
      () => uploadItems.some((it) => it.status === 'failed' || it.status === 'cancelled'),
      [uploadItems],
    );

    const locked = backingUp || uploading;

    return (
      <Modal
        open={open}
        width={900}
        centered
        destroyOnHidden
        mask={{ closable: !locked }}
        closable={!locked}
        keyboard={!locked}
        onCancel={() => !locked && onClose()}
        title={
          <ObsModalTitleBadge
            title="批量覆盖单据与 OBS picInfo 证件照 · 3 阶段安全确认"
            envName={envName}
            envLevel={envLevel}
          />
        }
        footer={
          uploadStep === 1 ? (
            <Space>
              <Button disabled={backingUp} onClick={onClose}>
                取消
              </Button>
              <Button
                type="primary"
                danger
                loading={backingUp}
                disabled={!targetsChecked || pickedUploadOrders.length === 0}
                icon={<ArrowRight size={14} />}
                onClick={() => void handleProceedToBackup()}
              >
                {backingUp
                  ? '正在备份线上 PDF 与 picInfo 原件…'
                  : `下一步：备份 ${pickedUploadOrders.length} 笔线上双原件`}
              </Button>
            </Space>
          ) : uploadStep === 2 ? (
            <Space>
              <Button onClick={() => setUploadStep(1)}>上一步</Button>
              <Button
                type="primary"
                danger
                disabled={!backupsChecked}
                icon={<ArrowRight size={14} />}
                onClick={() => setUploadStep(3)}
              >
                下一步：输入口令确认
              </Button>
            </Space>
          ) : (
            <Space>
              {!uploading && !uploadFinished && (
                <Button onClick={() => setUploadStep(2)}>上一步</Button>
              )}
              {uploading ? (
                <Button
                  type="primary"
                  danger
                  icon={<Square size={12} />}
                  onClick={() => {
                    stopUploadRef.current = true;
                  }}
                >
                  停止后续上传
                </Button>
              ) : uploadFinished ? (
                <Space>
                  {hasFailedOrCancelled && (
                    <Button
                      danger
                      icon={<RotateCcw size={13} />}
                      onClick={() => void handleRunBatchUpload()}
                    >
                      重试未成功的子项
                    </Button>
                  )}
                  <Button type="primary" onClick={onClose}>
                    完成并关闭
                  </Button>
                </Space>
              ) : (
                <Button
                  type="primary"
                  danger
                  disabled={confirmPhrase.trim() !== '上传生产'}
                  icon={<CloudUpload size={14} />}
                  onClick={() => void handleRunBatchUpload()}
                >
                  确认逐笔覆盖 {uploadItems.length} 笔订单
                </Button>
              )}
            </Space>
          )
        }
        styles={{ body: { maxHeight: '74vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Steps
            size="small"
            current={uploadStep - 1}
            items={[
              { title: '双目标核对', content: '核对单据 PDF 与 picInfo 对象' },
              { title: '双原件备份', content: '线上 PDF 与旧图同时落盘本机' },
              { title: '口令与双写', content: '输入「上传生产」逐单覆盖' },
            ]}
          />

          {uploadStep === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert
                type="info"
                showIcon
                title="阶段 1 / 3：核对待覆盖的单据 PDF 对象与 OBS WO_PIC_INFO 图片对象（本步只读）"
              />
              {localAbnormalPickedCount > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title={`已勾选订单中有 ${localAbnormalPickedCount} 笔的本地替换新图自检疑似仍含方框/问号异常，建议先在三图对比中确认无误后再上传！`}
                />
              )}
              {oversizePickedCount > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title={`已勾选订单中有 ${oversizePickedCount} 笔 PDF 压缩后仍超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)}，上传时可能触发网关 413`}
                />
              )}
              <AppDataTable<CertBatchOrderItem>
                rowKey="orderNo"
                columns={STEP1_COLUMNS}
                dataSource={sessionCandidates}
                pagination={false}
                scroll={{ y: 250 }}
                emptyText="暂无可上传订单"
                rowSelection={{
                  selectedRowKeys: pickedUploadOrders,
                  onChange: (keys) => setPickedUploadOrders(keys.map(String)),
                }}
              />
              <Alert
                type="warning"
                showIcon
                title={
                  <Checkbox
                    checked={targetsChecked}
                    onChange={(e) => setTargetsChecked(e.target.checked)}
                  >
                    我已逐行核对每笔订单的单据 PDF 目标与 WO_PIC_INFO 图片目标位置，确认无误
                  </Checkbox>
                }
              />
            </div>
          )}

          {uploadStep === 2 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert
                type="success"
                showIcon
                title={`阶段 2 / 3：已完成 ${uploadItems.length} 笔订单线上原件（原始 PDF 与原始 picInfo 图片）本地备份`}
                description="所有即将被覆盖的线上原文件均已落盘保存至本机备份目录并计算 SHA-256 校验值。"
              />
              <AppDataTable<DualUploadProgressItem>
                rowKey="orderNo"
                columns={STEP2_COLUMNS}
                dataSource={uploadItems}
                pagination={false}
                scroll={{ y: 240 }}
              />
              <Alert
                type="info"
                showIcon
                title={
                  <Checkbox
                    checked={backupsChecked}
                    onChange={(e) => setBackupsChecked(e.target.checked)}
                  >
                    我确认以上 {uploadItems.length} 笔订单的双原件备份文件均已落盘本机，可用于随时回滚
                  </Checkbox>
                }
              />
            </div>
          )}

          {uploadStep === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert
                type="error"
                showIcon
                title={`即将覆盖「${envName}」OBS 中的 ${uploadItems.length} 笔单据与关联证件照，覆盖后不可直接撤销`}
                description="将逐笔调用 POST /test/look 依次覆盖 picInfo 图片与单据 PDF，完成后自动写入本地 SQLite 审计表。"
              />
              {!uploading && !uploadFinished && (
                <Card size="small" className="v4-card">
                  <AntiPastePhraseInput
                    expectedPhrase="上传生产"
                    value={confirmPhrase}
                    onChange={setConfirmPhrase}
                    onPasteBlocked={() =>
                      showToast('安全策略禁止粘贴口令，请手动键入「上传生产」', true)
                    }
                  />
                </Card>
              )}
              {(uploading || uploadFinished) && (
                <Card size="small" className="v4-card">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 6,
                    }}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {uploading ? '正在逐笔覆盖 OBS picInfo 与单据 PDF…' : '本批次覆盖上传执行完毕'}
                    </span>
                    <Space size={6}>
                      <Tag color="success" className="mono">
                        成功 {uploadProgressStats.done}
                      </Tag>
                      {uploadProgressStats.failed > 0 && (
                        <Tag color="error" className="mono">
                          异常/停止 {uploadProgressStats.failed}
                        </Tag>
                      )}
                      <Tag className="mono">总计 {uploadItems.length}</Tag>
                    </Space>
                  </div>
                  <Progress
                    percent={uploadProgressStats.percent}
                    status={
                      uploading
                        ? 'active'
                        : uploadProgressStats.failed > 0
                          ? 'exception'
                          : 'success'
                    }
                  />
                </Card>
              )}
              <AppDataTable<DualUploadProgressItem>
                rowKey="orderNo"
                columns={STEP3_COLUMNS}
                dataSource={uploadItems}
                pagination={false}
                scroll={{ y: 230 }}
              />
            </div>
          )}

          {uploadErr && <Alert type="error" showIcon title={uploadErr} />}
        </div>
      </Modal>
    );
  },
);

CertBatchUploadModal.displayName = 'CertBatchUploadModal';
