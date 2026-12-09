import React from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { DatePicker, Segmented } from 'antd';

export const QUICK_MONTH_RANGES: ReadonlyArray<{ key: string; label: string; months: number }> = [
  { key: '3m', label: '近 3 个月', months: 3 },
  { key: '6m', label: '近 6 个月', months: 6 },
  { key: '1y', label: '近 1 年', months: 12 },
];

export function currentYearMonth(): string {
  return dayjs().format('YYYY-MM');
}

export function getRecentMonthsRange(months: number): { startMonth: string; endMonth: string } {
  const now = dayjs();
  return {
    startMonth: now.subtract(months - 1, 'month').format('YYYY-MM'),
    endMonth: now.format('YYYY-MM'),
  };
}

/**
 * 统一校验单月 / 跨月查询范围合法性（与后端 12 个月硬限制对齐）：
 * 合法返回 `null`，不合法返回可读中文错误提示。
 */
export function validateMonthRange(
  startMonth: string,
  endMonth: string,
  rangeMode: boolean,
): string | null {
  const ymRegex = /^(\d{4})-(0[1-9]|1[0-2])$/;
  const startMatch = ymRegex.exec(startMonth.trim());
  if (!startMatch) {
    return '请选择有效的起始月份（格式 YYYY-MM）';
  }
  if (!rangeMode) return null;

  const endMatch = ymRegex.exec(endMonth.trim());
  if (!endMatch) {
    return '请选择有效的结束月份（格式 YYYY-MM）';
  }
  const sy = Number(startMatch[1]);
  const sm = Number(startMatch[2]);
  const ey = Number(endMatch[1]);
  const em = Number(endMatch[2]);
  const diff = ey * 12 + em - (sy * 12 + sm);
  if (diff < 0) {
    return '结束月份不能早于起始月份';
  }
  if (diff >= 12) {
    return '跨月范围最多支持 12 个月（含起止月份）';
  }
  return null;
}

export interface MonthRangePickerProps {
  startMonth: string;
  endMonth?: string;
  rangeMode?: boolean;
  /** 仅单月选择模式（供五表数据查等单月分表查询场景统一复用） */
  singleOnly?: boolean;
  size?: 'small' | 'middle' | 'large';
  style?: React.CSSProperties;
  allowClear?: boolean;
  placeholder?: string;
  disabled?: boolean;
  onStartMonthChange: (ym: string) => void;
  onEndMonthChange?: (ym: string) => void;
  onRangeModeChange?: (range: boolean) => void;
  onQuickRange?: (months: number) => void;
}

/**
 * 全局复用业务月份单月 / 跨月范围选择器（供「工单核查」「批量修复证件照」等跨月检索场景统一复用）。
 * - 支持「单月」（任意 YYYY-MM 单月）与「跨月」（任意起止月份范围，后端上限 12 个月）；
 * - 内置「近 3 个月」「近 6 个月」「近 1 年」一键快捷填充胶囊。
 */
export const MonthRangePicker: React.FC<MonthRangePickerProps> = React.memo(
  ({
    startMonth,
    endMonth = startMonth,
    rangeMode = false,
    singleOnly = false,
    size = 'small',
    style,
    allowClear = false,
    placeholder,
    disabled = false,
    onStartMonthChange,
    onEndMonthChange,
    onRangeModeChange,
    onQuickRange,
  }) => {
    if (singleOnly) {
      const parsedVal = startMonth && dayjs(startMonth, 'YYYY-MM').isValid()
        ? dayjs(startMonth, 'YYYY-MM')
        : null;
      return (
        <DatePicker
          size={size}
          picker="month"
          allowClear={allowClear}
          placeholder={placeholder}
          disabled={disabled}
          style={style ?? { width: '100%' }}
          value={parsedVal}
          onChange={(d: Dayjs | null) => {
            const ym = d ? d.format('YYYY-MM') : '';
            onStartMonthChange(ym);
            onEndMonthChange?.(ym);
          }}
        />
      );
    }

    const handlePresetClick = (months: number) => {
      if (disabled) return;
      if (onQuickRange) {
        onQuickRange(months);
        return;
      }
      const range = getRecentMonthsRange(months);
      onRangeModeChange?.(true);
      onStartMonthChange(range.startMonth);
      onEndMonthChange?.(range.endMonth);
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="pill-row">
          <Segmented
            size="small"
            disabled={disabled}
            value={rangeMode ? 'range' : 'single'}
            onChange={(val) => {
              const isRange = val === 'range';
              onRangeModeChange?.(isRange);
              if (!isRange) {
                // 从跨月切回单月时默认落在结束月份（例如从「近 3 个月」切到「单月」即默认落在本月）
                const singleTarget = endMonth || startMonth;
                onStartMonthChange(singleTarget);
                onEndMonthChange?.(singleTarget);
              }
            }}
            options={[
              { label: '单月', value: 'single' },
              { label: '跨月', value: 'range' },
            ]}
          />
          {QUICK_MONTH_RANGES.map((preset) => {
            const target = getRecentMonthsRange(preset.months);
            const isActive =
              rangeMode && startMonth === target.startMonth && endMonth === target.endMonth;
            return (
              <button
                key={preset.key}
                type="button"
                disabled={disabled}
                className={`mini-pill ${isActive ? 'active' : ''}`}
                style={disabled ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
                onClick={() => handlePresetClick(preset.months)}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {rangeMode ? (
          <DatePicker.RangePicker
            size="small"
            picker="month"
            allowClear={false}
            disabled={disabled}
            style={{ width: '100%' }}
            value={[dayjs(startMonth, 'YYYY-MM'), dayjs(endMonth, 'YYYY-MM')]}
            onChange={(dates: [Dayjs | null, Dayjs | null] | null) => {
              if (dates && dates[0] && dates[1]) {
                onStartMonthChange(dates[0].format('YYYY-MM'));
                onEndMonthChange?.(dates[1].format('YYYY-MM'));
              }
            }}
          />
        ) : (
          <DatePicker
            size="small"
            picker="month"
            allowClear={false}
            disabled={disabled}
            style={{ width: '100%' }}
            value={dayjs(startMonth, 'YYYY-MM')}
            onChange={(d: Dayjs | null) => {
              if (d) {
                const ym = d.format('YYYY-MM');
                onStartMonthChange(ym);
                onEndMonthChange?.(ym);
              }
            }}
          />
        )}
      </div>
    );
  },
);

MonthRangePicker.displayName = 'MonthRangePicker';
