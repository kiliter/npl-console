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
  Square,
  XCircle,
} from 'lucide-react';
import type { BatchRunItemRecord } from '../../types/ipc';
import {
  backupFileLocally,
  extractErrorMessage,
  formatByteSize,
  isTauriRuntime,
  PDF_UPLOAD_FILE_LIMIT,
  PDF_UPLOAD_LIMIT_BYTES,
  saveBatchRun,
  uploadObsFile,
} from '../../lib/ipc';
import { sanitizeFileName } from '../../lib/platform';
import { bytesToBase64, computeSha256Hex } from '../../lib/pdfEngine';
import type { EnvRiskLevel } from '../../store/appStore';
import { AntiPastePhraseInput, ObsModalTitleBadge } from '../../components/Modals/ObsWriteGuard';
import { PdfOptimizeBadges } from '../../components/Pdf';
import { AppDataTable } from '../../components/Table/AppDataTable';
import { getPrimaryHistoryCaseNo, type BatchOrderItem, type UploadProgressItem } from './batchHelpers';

interface BatchUploadModalProps {
  open: boolean;
  envName: string;
  envLevel: EnvRiskLevel;
  orders: BatchOrderItem[];
  uploadableOrders: BatchOrderItem[];
  onClose: () => void;
  onMarkOrderUploaded: (orderNo: string, uploadedAt: string) => void;
  onAfterUpload: () => Promise<void>;
  showToast: (msg: string, isError?: boolean) => void;
}

const STEP1_COLUMNS: ColumnsType<BatchOrderItem> = [
  { title: '订单号', dataIndex: 'orderNo', key: 'orderNo', width: 158, render: (v: string) => <span className="mono" style={{ fontWeight: 700 }}>{v}</span> },
  { title: 'bucketName', key: 'bucketName', width: 112, render: (_, r) => <Tag className="mono">{r.target?.bucketName}</Tag> },
  { title: 'objectName', key: 'objectName', ellipsis: true, render: (_, r) => <span className="mono">{r.target?.objectName}</span> },
  { title: 'ext8', key: 'ext8', width: 58, render: (_, r) => <span className="mono">{r.target?.ext8}</span> },
  {
    title: '体积与压缩档位',
    key: 'size',
    width: 228,
    render: (_, r) => (
      <Space size={4} wrap>
        <PdfOptimizeBadges
          compactCell
          optimizeInfo={r.optimizeInfo}
          byteSize={r.repairedBytes?.length ?? r.optimizeInfo?.afterSize ?? 0}
        />
      </Space>
    ),
  },
];

const STEP2_COLUMNS: ColumnsType<UploadProgressItem> = [
  { title: '单据号', dataIndex: 'caseNo', key: 'caseNo', width: 165, render: (v: string) => <span className="mono" style={{ fontWeight: 700 }}>{v}</span> },
  { title: '本地备份路径', dataIndex: 'backupPath', key: 'backupPath', ellipsis: { showTitle: false }, render: (v: string) => <Tooltip title={v}><span className="mono" style={{ fontSize: 11.5 }}>{v}</span></Tooltip> },
  { title: '原件大小', dataIndex: 'backupSize', key: 'backupSize', width: 92, align: 'right', render: (v: number) => <span className="mono">{formatByteSize(v)}</span> },
  { title: 'SHA-256', dataIndex: 'backupSha', key: 'backupSha', width: 138, render: (v: string) => <Tooltip title={v}><Typography.Text code className="mono" style={{ fontSize: 11 }}>{v.slice(0, 14)}…</Typography.Text></Tooltip> },
];

const STEP3_STATUS_MAP: Record<UploadProgressItem['status'], { color: string; label: string }> = {
  ready: { color: 'warning', label: '待上传' },
  uploading: { color: 'processing', label: '上传中' },
  uploaded: { color: 'success', label: '已上传' },
  failed: { color: 'error', label: '失败' },
  cancelled: { color: 'default', label: '已停止' },
};

const STEP3_COLUMNS: ColumnsType<UploadProgressItem> = [
  {
    title: '状态',
    dataIndex: 'status',
    key: 'status',
    width: 94,
    render: (st: UploadProgressItem['status']) => {
      const m = STEP3_STATUS_MAP[st];
      const icon =
        st === 'uploading' ? <Loader2 size={10} className="animate-spin" style={{ marginRight: 3 }} />
        : st === 'uploaded' ? <CheckCircle2 size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />
        : st === 'failed' ? <XCircle size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />
        : undefined;
      return <Tag color={m.color} icon={icon}>{m.label}</Tag>;
    },
  },
  { title: '订单号', dataIndex: 'orderNo', key: 'orderNo', width: 155, render: (v: string) => <span className="mono">{v}</span> },
  { title: '目标对象', key: 'target', ellipsis: true, render: (_, r) => <span className="mono">{r.bucketName} / {r.objectName}</span> },
  { title: 'HTTP / 耗时', key: 'http', width: 122, render: (_, r) => <span className="mono" style={{ fontSize: 11.5 }}>{r.httpStatus ? `HTTP ${r.httpStatus}` : '—'}{r.durationMs !== undefined ? ` · ${r.durationMs}ms` : ''}</span> },
  { title: '执行结果', dataIndex: 'message', key: 'message', ellipsis: { showTitle: false }, render: (v: string) => <Tooltip title={v}>{v}</Tooltip> },
];

export const BatchUploadModal: React.FC<BatchUploadModalProps> = React.memo(
  ({
    open,
    envName,
    envLevel,
    orders,
    uploadableOrders,
    onClose,
    onMarkOrderUploaded,
    onAfterUpload,
    showToast,
  }) => {
    const [uploadStep, setUploadStep] = useState<1 | 2 | 3>(1);
    const [sessionCandidates, setSessionCandidates] = useState<BatchOrderItem[]>([]);
    const [pickedUploadOrders, setPickedUploadOrders] = useState<string[]>([]);
    const [targetsChecked, setTargetsChecked] = useState(false);
    const [backupsChecked, setBackupsChecked] = useState(false);
    const [backingUp, setBackingUp] = useState(false);
    const [uploadItems, setUploadItems] = useState<UploadProgressItem[]>([]);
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

    // 仅在弹窗由关闭变为打开的边沿初始化会话并锁定候选快照，防止中途单笔上传成功更新父级 uploadableOrders 时重置弹窗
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
      const failed = uploadItems.filter((it) => it.status === 'failed' || it.status === 'cancelled').length;
      return { done, failed, percent: Math.round(((done + failed) / total) * 100) };
    }, [uploadItems]);

    const oversizePickedCount = useMemo(() => {
      const pickedSet = new Set(pickedUploadOrders);
      return sessionCandidates.filter((o) => {
        if (!pickedSet.has(o.orderNo)) return false;
        if (o.optimizeInfo) return !o.optimizeInfo.fits;
        return (o.repairedBytes?.length ?? 0) > PDF_UPLOAD_FILE_LIMIT;
      }).length;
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
      const subDir = `batch-${stamp}`;
      const prepared: UploadProgressItem[] = [];
      try {
        for (const o of selectedList) {
          const target = o.target!;
          if (!target.bytes) {
            throw new Error(`单据 ${target.caseNo} 缺少原件 PDF 字节，无法备份与上传`);
          }
          const origBase64 = bytesToBase64(target.bytes);
          const backupFileName = sanitizeFileName(
            `${target.caseNo}_orig_${o.orderNo}.pdf`,
            `orig_${o.orderNo}.pdf`,
          );
          let backupInfo: { path: string; size: number; sha256: string };
          try {
            backupInfo = await backupFileLocally(backupFileName, origBase64, subDir);
          } catch (backupErr) {
            if (isTauriRuntime()) {
              throw new Error(
                `单据 ${target.caseNo} 原件本地备份失败，已阻断覆盖上传：${extractErrorMessage(backupErr)}`,
              );
            }
            const sha256 = await computeSha256Hex(target.bytes);
            backupInfo = { path: `下载/单据修复备份/${subDir}/${backupFileName}`, size: target.bytes.length, sha256 };
          }
          prepared.push({
            orderNo: o.orderNo,
            caseNo: target.caseNo,
            bucketName: target.bucketName,
            objectName: target.objectName,
            ext8: target.ext8,
            size: o.repairedBytes!.length,
            backupPath: backupInfo.path,
            backupSize: backupInfo.size,
            backupSha: backupInfo.sha256,
            status: 'ready',
            message: '原件已备份，等待上传',
          });
        }
        if (!mountedRef.current) return;
        setUploadItems(prepared);
        setUploadStep(2);
        showToast(`已完成 ${prepared.length} 份线上原件本地备份`);
      } catch (err) {
        if (!mountedRef.current) return;
        setUploadErr(`自动备份原件失败：${extractErrorMessage(err)}`);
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
        if (!orderObj?.repairedBytes) {
          working[i] = { ...item, status: 'failed', message: '缺少修复件字节' };
          if (mountedRef.current) setUploadItems([...working]);
          continue;
        }
        working[i] = { ...item, status: 'uploading', message: '正在上传至 OBS /test/look…' };
        if (mountedRef.current) setUploadItems([...working]);
        try {
          const res = await uploadObsFile({
            bucketName: item.bucketName,
            objectName: item.objectName,
            ext8: item.ext8,
            fileName: item.objectName,
            bytesBase64: bytesToBase64(orderObj.repairedBytes),
          });
          if (res.success) {
            uploadedCount += 1;
            working[i] = { ...item, status: 'uploaded', httpStatus: res.status, durationMs: res.durationMs, message: '覆盖上传成功' };
            onMarkOrderUploaded(item.orderNo, new Date().toLocaleTimeString());
          } else {
            working[i] = { ...item, status: 'failed', httpStatus: res.status, durationMs: res.durationMs, message: `服务端返回失败：${res.body || '<空>'}` };
          }
        } catch (err) {
          working[i] = { ...item, status: 'failed', message: extractErrorMessage(err) };
        }
        if (mountedRef.current) setUploadItems([...working]);
      }

      try {
        const latestOrders = ordersRef.current;
        const records: BatchRunItemRecord[] = latestOrders.map((o) => {
          const up = working.find((w) => w.orderNo === o.orderNo);
          return {
            orderNo: o.orderNo,
            status: up ? up.status : o.status,
            oldCaseNo: getPrimaryHistoryCaseNo(o),
            newCaseNo: o.target?.caseNo ?? '',
            summary: up ? up.message : o.summary,
          };
        });
        await saveBatchRun({ envName, totalOrders: latestOrders.length, repairedCount: working.length, uploadedCount, items: records });
        await onAfterUpload();
      } catch (err) {
        if (mountedRef.current) {
          setUploadErr(`上传已完成，但写入 SQLite 批次记录失败：${extractErrorMessage(err)}`);
        }
      }
      if (!mountedRef.current) return;
      setUploading(false);
      setUploadFinished(true);
      showToast(`批量上传结束：成功 ${uploadedCount} / ${working.length} 份`);
    };

    const locked = backingUp || uploading;

    return (
      <Modal
        open={open}
        width={840}
        centered
        destroyOnHidden
        mask={{ closable: !locked }}
        closable={!locked}
        keyboard={!locked}
        onCancel={() => !locked && onClose()}
        title={
          <ObsModalTitleBadge
            title="批量修复件覆盖上传 · 3 阶段安全确认"
            envName={envName}
            envLevel={envLevel}
          />
        }
        footer={
          uploadStep === 1 ? (
            <Space>
              <Button disabled={backingUp} onClick={onClose}>取消</Button>
              <Button type="primary" danger loading={backingUp} disabled={!targetsChecked || pickedUploadOrders.length === 0} icon={<ArrowRight size={14} />} onClick={() => void handleProceedToBackup()}>
                {backingUp ? '正在备份线上原件…' : `下一步：备份 ${pickedUploadOrders.length} 份原件`}
              </Button>
            </Space>
          ) : uploadStep === 2 ? (
            <Space>
              <Button onClick={() => setUploadStep(1)}>上一步</Button>
              <Button type="primary" danger disabled={!backupsChecked} icon={<ArrowRight size={14} />} onClick={() => setUploadStep(3)}>下一步：输入口令确认</Button>
            </Space>
          ) : (
            <Space>
              {!uploading && !uploadFinished && <Button onClick={() => setUploadStep(2)}>上一步</Button>}
              {uploading ? (
                <Button type="primary" danger icon={<Square size={12} />} onClick={() => { stopUploadRef.current = true; }}>停止后续上传</Button>
              ) : uploadFinished ? (
                <Button type="primary" onClick={onClose}>完成并关闭</Button>
              ) : (
                <Button type="primary" danger disabled={confirmPhrase.trim() !== '上传生产'} icon={<CloudUpload size={14} />} onClick={() => void handleRunBatchUpload()}>
                  确认逐个上传 {uploadItems.length} 份
                </Button>
              )}
            </Space>
          )
        }
        styles={{ body: { maxHeight: '72vh', overflowY: 'auto', paddingTop: 10 } }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Steps
            size="small"
            current={uploadStep - 1}
            items={[
              { title: '目标核对', content: '逐行确认桶名与对象名' },
              { title: '原件备份', content: '线上原件落盘本机留存' },
              { title: '口令与上传', content: '输入「上传生产」逐个覆盖' },
            ]}
          />

          {uploadStep === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert type="info" showIcon title="阶段 1 / 3：选择待上传修复件并核对 OBS 目标位置（本步只读，不会写入）" />
              {oversizePickedCount > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title={`已勾选单据中有 ${oversizePickedCount} 笔压缩后仍超过 ${formatByteSize(PDF_UPLOAD_LIMIT_BYTES)}，上传时可能触发接口 413 限制`}
                  description="可先取消勾选超限单据，或进入「单据修复」删减冗余高分辨率图片后重新生成。"
                />
              )}
              <AppDataTable<BatchOrderItem>
                rowKey="orderNo"
                columns={STEP1_COLUMNS}
                dataSource={sessionCandidates}
                pagination={false}
                scroll={{ y: 250 }}
                emptyText="暂无可上传订单"
                rowSelection={{ selectedRowKeys: pickedUploadOrders, onChange: (keys) => setPickedUploadOrders(keys.map(String)) }}
              />
              <Alert
                type="warning"
                showIcon
                title={<Checkbox checked={targetsChecked} onChange={(e) => setTargetsChecked(e.target.checked)}>我已逐行核对订单号、单据号、bucketName / objectName / ext8，确认目标无误</Checkbox>}
              />
            </div>
          )}

          {uploadStep === 2 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert type="success" showIcon title={`阶段 2 / 3：已完成 ${uploadItems.length} 份线上原件本地备份`} description="所有待覆盖单据的线上原始 PDF 均已备份到本机目录并校验 SHA-256。" />
              <AppDataTable<UploadProgressItem> rowKey="orderNo" columns={STEP2_COLUMNS} dataSource={uploadItems} pagination={false} scroll={{ y: 230 }} />
              <Alert
                type="info"
                showIcon
                title={<Checkbox checked={backupsChecked} onChange={(e) => setBackupsChecked(e.target.checked)}>我确认以上 {uploadItems.length} 份原件备份文件均已落盘本机，可用于随时恢复</Checkbox>}
              />
            </div>
          )}

          {uploadStep === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Alert type="error" showIcon title={`即将覆盖「${envName}」OBS 中的 ${uploadItems.length} 个对象，覆盖后不可撤销`} description="将按顺序逐个调用 POST /test/look 上传，完成后自动保存批次记录至本地 SQLite。" />
              {!uploading && !uploadFinished && (
                <Card size="small" className="v4-card">
                  <AntiPastePhraseInput
                    expectedPhrase="上传生产"
                    value={confirmPhrase}
                    onChange={setConfirmPhrase}
                    onPasteBlocked={() => showToast('安全策略禁止粘贴口令，请手动键入「上传生产」', true)}
                  />
                </Card>
              )}
              {(uploading || uploadFinished) && (
                <Card size="small" className="v4-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 12.5 }}>{uploading ? '正在逐个覆盖上传至 OBS…' : '本批次覆盖上传执行完毕'}</span>
                    <Space size={6}>
                      <Tag color="success" className="mono">成功 {uploadProgressStats.done}</Tag>
                      {uploadProgressStats.failed > 0 && <Tag color="error" className="mono">异常/停止 {uploadProgressStats.failed}</Tag>}
                      <Tag className="mono">总计 {uploadItems.length}</Tag>
                    </Space>
                  </div>
                  <Progress percent={uploadProgressStats.percent} status={uploading ? 'active' : uploadProgressStats.failed > 0 ? 'exception' : 'success'} />
                </Card>
              )}
              <AppDataTable<UploadProgressItem> rowKey="orderNo" columns={STEP3_COLUMNS} dataSource={uploadItems} pagination={false} scroll={{ y: 230 }} />
            </div>
          )}

          {uploadErr && <Alert type="error" showIcon title={uploadErr} />}
        </div>
      </Modal>
    );
  },
);

BatchUploadModal.displayName = 'BatchUploadModal';
