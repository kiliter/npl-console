import React from 'react';
import { InputNumber, Segmented, Space, Tooltip } from 'antd';
import { Gauge } from 'lucide-react';

export const MIN_BATCH_CONCURRENCY = 1;
export const MAX_BATCH_CONCURRENCY = 12;
export const DEFAULT_BATCH_CONCURRENCY = 3;

const PRESET_CONCURRENCIES = [1, 2, 4, 6] as const;

export function clampBatchConcurrency(raw: unknown, fallback = DEFAULT_BATCH_CONCURRENCY): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(MIN_BATCH_CONCURRENCY, Math.min(MAX_BATCH_CONCURRENCY, Math.round(num)));
}

export function loadSavedBatchConcurrency(
  storageKey = 'npl.batch.concurrency',
  fallback = DEFAULT_BATCH_CONCURRENCY,
): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    return clampBatchConcurrency(Number.parseInt(raw, 10), fallback);
  } catch {
    return fallback;
  }
}

export function saveBatchConcurrency(
  value: number,
  storageKey = 'npl.batch.concurrency',
): number {
  const safe = clampBatchConcurrency(value);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey, String(safe));
    } catch {
      // 忽略隐私模式写入异常
    }
  }
  return safe;
}

export interface BatchConcurrencyControlProps {
  value: number;
  disabled?: boolean;
  label?: string;
  onChange: (next: number) => void;
}

/**
 * 批量流水线并发数量直接配置组件（供「批量修复」「批量修复证件照」等批量工作台统一复用）。
 * 支持 1 / 2 / 4 / 6 一键分段切换与 1~12 任意并发数微调，自动本地持久化。
 */
export const BatchConcurrencyControl: React.FC<BatchConcurrencyControlProps> = React.memo(
  ({ value, disabled = false, label = '识别并发', onChange }) => {
    const safeVal = clampBatchConcurrency(value);
    const matchedPreset = PRESET_CONCURRENCIES.includes(
      safeVal as (typeof PRESET_CONCURRENCIES)[number],
    )
      ? safeVal
      : undefined;

    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '4px 8px',
          borderRadius: 7,
          background: 'var(--bg-subtle)',
          border: '1px solid var(--line)',
        }}
      >
        <Tooltip title="同时并行查询与识别的订单路数（范围 1~12，推荐 3~4 路兼顾吞吐与内网网关稳定性）">
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11.5,
              fontWeight: 600,
              color: 'var(--ink-2)',
              cursor: 'help',
              flexShrink: 0,
            }}
          >
            <Gauge size={12} style={{ color: 'var(--accent)' }} />
            {label}
          </span>
        </Tooltip>

        <Space size={5}>
          <Segmented
            size="small"
            disabled={disabled}
            value={matchedPreset ?? -1}
            onChange={(v) => {
              const num = Number(v);
              if (num > 0) onChange(clampBatchConcurrency(num));
            }}
            options={PRESET_CONCURRENCIES.map((n) => ({
              value: n,
              label: `${n}路`,
            }))}
          />
          <InputNumber
            size="small"
            className="mono"
            min={MIN_BATCH_CONCURRENCY}
            max={MAX_BATCH_CONCURRENCY}
            step={1}
            precision={0}
            disabled={disabled}
            value={safeVal}
            style={{ width: 54 }}
            onChange={(v) => {
              if (typeof v === 'number') {
                onChange(clampBatchConcurrency(v));
              }
            }}
          />
        </Space>
      </div>
    );
  },
);

BatchConcurrencyControl.displayName = 'BatchConcurrencyControl';
