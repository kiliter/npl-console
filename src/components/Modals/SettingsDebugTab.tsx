import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Descriptions, Popconfirm, Space, Switch, Tag } from 'antd';
import { Copy, FileText, HardDriveDownload, RefreshCw, Trash2 } from 'lucide-react';
import {
  clearDebugLogs,
  copyTextToClipboard,
  extractErrorMessage,
  formatByteSize,
  getDebugLogStatus,
  isTauriRuntime,
  readDebugLogs,
} from '../../lib/ipc';
import {
  flushPerfLogs,
  isPerfLogEnabled,
  setPerfLogEnabled,
  subscribePerfLogEnabled,
} from '../../lib/perfLogger';
import type { DebugLogStatus } from '../../types/ipc';

const PREVIEW_TAIL_LINES = 150;

interface SettingsDebugTabProps {
  active: boolean;
  showToast: (msg: string, isError?: boolean) => void;
}

export const SettingsDebugTab: React.FC<SettingsDebugTabProps> = React.memo(
  ({ active, showToast }) => {
    const [enabled, setEnabled] = useState<boolean>(() => isPerfLogEnabled());
    const [status, setStatus] = useState<DebugLogStatus | null>(null);
    const [preview, setPreview] = useState<string>('');
    const [loading, setLoading] = useState(false);
    const [flushing, setFlushing] = useState(false);
    const [clearing, setClearing] = useState(false);

    useEffect(() => {
      return subscribePerfLogEnabled((next) => {
        setEnabled(next);
      });
    }, []);

    const loadLogData = useCallback(async () => {
      setLoading(true);
      try {
        const [nextStatus, tailText] = await Promise.all([
          getDebugLogStatus(),
          readDebugLogs(PREVIEW_TAIL_LINES),
        ]);
        setStatus(nextStatus);
        setPreview(tailText);
      } catch (err) {
        showToast(`读取调试日志状态失败：${extractErrorMessage(err)}`, true);
      } finally {
        setLoading(false);
      }
    }, [showToast]);

    useEffect(() => {
      if (active) {
        void loadLogData();
      }
    }, [active, loadLogData]);

    const handleToggleEnabled = async (checked: boolean) => {
      setPerfLogEnabled(checked);
      setEnabled(checked);
      setFlushing(true);
      try {
        await flushPerfLogs();
        await loadLogData();
        showToast(
          checked
            ? '已开启前端性能与 PDF 滚动调试日志录制'
            : '已关闭调试日志录制并完成落盘'
        );
      } catch (err) {
        showToast(`切换调试日志状态失败：${extractErrorMessage(err)}`, true);
      } finally {
        setFlushing(false);
      }
    };

    const handleFlushNow = async () => {
      setFlushing(true);
      try {
        await flushPerfLogs();
        await loadLogData();
        showToast('内存缓冲日志已立即刷盘');
      } catch (err) {
        showToast(`立即刷盘失败：${extractErrorMessage(err)}`, true);
      } finally {
        setFlushing(false);
      }
    };

    const handleCopyPath = () => {
      const targetPath = status?.logPath || '';
      if (!targetPath) {
        showToast('尚未获取到日志文件路径', true);
        return;
      }
      void copyTextToClipboard(targetPath)
        .then(() => showToast('已复制调试日志文件路径'))
        .catch(() => showToast('复制路径失败', true));
    };

    const handleCopyRecentLogs = async () => {
      try {
        let text = preview;
        if (!text && status?.exists) {
          text = await readDebugLogs(PREVIEW_TAIL_LINES);
          setPreview(text);
        }
        if (!text.trim()) {
          showToast('当前暂无可复制的调试日志', true);
          return;
        }
        await copyTextToClipboard(text);
        const lineCount = text.split('\n').filter((line) => line.trim().length > 0).length;
        showToast(`已复制最近 ${lineCount} 行调试日志`);
      } catch (err) {
        showToast(`复制最近日志失败：${extractErrorMessage(err)}`, true);
      }
    };

    const handleClearLogs = async () => {
      setClearing(true);
      try {
        await flushPerfLogs();
        const nextStatus = await clearDebugLogs();
        setStatus(nextStatus);
        setPreview('');
        showToast('本地调试日志与轮转备份已清空');
      } catch (err) {
        showToast(`清空调试日志失败：${extractErrorMessage(err)}`, true);
      } finally {
        setClearing(false);
      }
    };

    const previewLineCount = preview
      ? preview.split('\n').filter((line) => line.trim().length > 0).length
      : 0;

    return (
      <Space orientation="vertical" size={14} style={{ width: '100%' }}>
        <Card
          size="small"
          className="v4-card"
          style={{
            borderColor: enabled ? 'rgba(16, 185, 129, 0.45)' : undefined,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 16,
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <Space size={8} align="center" style={{ marginBottom: 4 }}>
                <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--ink)' }}>
                  启用前端性能与 PDF 滚动调试日志
                </span>
                <Tag color={enabled ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
                  {enabled ? '录制中 · 即时生效' : '已关闭 · 零开销'}
                </Tag>
              </Space>
              <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.6 }}>
                开关状态即时生效并自动记住，无需点击底部保存。开启后会记录滚动帧率与掉帧峰值、PDF
                渲染耗时/取消/显存回收、React 组件重渲染频次与浏览器长任务（longtask），并每
                1.5 秒异步批量追加写入本地 JSONL 日志文件（超过 10 MiB 自动轮转至
                <span className="mono"> perf-debug.prev.jsonl</span>
                ）；关闭时完全不采样、不创建定时器、不触发任何磁盘 IPC。
              </div>
            </div>
            <Switch
              checked={enabled}
              loading={flushing}
              onChange={(checked) => void handleToggleEnabled(checked)}
              checkedChildren="开启"
              unCheckedChildren="关闭"
              style={{ flexShrink: 0, marginTop: 2 }}
            />
          </div>
        </Card>

        {!isTauriRuntime() && (
          <Alert
            type="warning"
            showIcon
            title="当前处于浏览器预览模式，仅支持切换开关与内存采样；本地 JSONL 落盘与文件查看需在 Tauri 桌面端运行。"
          />
        )}

        <Card
          size="small"
          className="v4-card"
          title="本地调试日志文件状态"
          extra={
            <Space size={6} wrap>
              <Button
                size="small"
                type="primary"
                ghost
                loading={flushing}
                icon={<HardDriveDownload size={12} />}
                onClick={() => void handleFlushNow()}
              >
                立即刷盘
              </Button>
              <Button
                size="small"
                icon={<Copy size={12} />}
                disabled={!status?.logPath}
                onClick={handleCopyPath}
              >
                复制路径
              </Button>
              <Button
                size="small"
                icon={<FileText size={12} />}
                disabled={!preview && !status?.exists}
                onClick={() => void handleCopyRecentLogs()}
              >
                复制最近日志
              </Button>
              <Button
                size="small"
                loading={loading}
                icon={<RefreshCw size={12} />}
                onClick={() => void loadLogData()}
              >
                刷新预览
              </Button>
              <Popconfirm
                title="确认清空本地调试日志？"
                description="将删除 perf-debug.jsonl 及轮转文件 perf-debug.prev.jsonl。"
                okText="确认清空"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleClearLogs()}
              >
                <Button
                  size="small"
                  danger
                  loading={clearing}
                  icon={<Trash2 size={12} />}
                >
                  清空日志
                </Button>
              </Popconfirm>
            </Space>
          }
        >
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label="完整路径" span={2}>
              <span className="mono" style={{ wordBreak: 'break-all' }}>
                {status?.logPath || '加载中...'}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="当前大小">
              <Space size={6}>
                <span className="mono">{formatByteSize(status?.sizeBytes ?? 0)}</span>
                <Tag
                  color={status?.exists ? 'processing' : 'default'}
                  style={{ marginInlineEnd: 0, fontSize: 11 }}
                >
                  {status?.exists ? '已落盘' : '未创建'}
                </Tag>
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label="已写入行数">
              <span className="mono">{(status?.lineCount ?? 0).toLocaleString()} 行</span>
            </Descriptions.Item>
            <Descriptions.Item label="最后更新时间" span={2}>
              <span className="mono">{status?.updatedAt || '尚未写入'}</span>
            </Descriptions.Item>
          </Descriptions>
        </Card>

        <Card
          size="small"
          className="v4-card"
          title={
            <Space size={8}>
              <span>最近 {PREVIEW_TAIL_LINES} 行日志预览</span>
              <Tag color="default" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                当前显示 {previewLineCount} 行
              </Tag>
            </Space>
          }
        >
          <pre
            className="mono"
            style={{
              margin: 0,
              padding: '10px 12px',
              maxHeight: 240,
              overflow: 'auto',
              fontSize: 11.5,
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              borderRadius: 6,
              background: 'rgba(15, 23, 42, 0.04)',
              border: '1px solid rgba(148, 163, 184, 0.22)',
              color: 'var(--ink)',
            }}
          >
            {preview
              ? preview
              : '暂无本地调试日志内容。开启上方开关并在 PDF 预览/编辑器中滚动后，点击「立即刷盘」或「刷新预览」即可查看实时 JSONL 记录。'}
          </pre>
        </Card>
      </Space>
    );
  }
);

SettingsDebugTab.displayName = 'SettingsDebugTab';
