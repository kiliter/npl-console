import type { ThemeId } from '../types/ipc';

export type EnvRiskLevel = 'prod' | 'gray' | 'test';

export interface ThemeMetaItem {
  id: ThemeId;
  name: string;
  desc: string;
  swatch: string;
  colors?: readonly [string, string, string];
}

/** 全应用统一收口的 3 套亮色主题元数据（消除散落多处的重复定义） */
export const APP_THEMES: readonly ThemeMetaItem[] = [
  {
    id: 'crystal-aurora',
    name: 'Crystal Aurora · 冰晶极光',
    desc: '澄澈天青主色，清爽通透的现代维护台默认配色',
    swatch: '#2563eb',
    colors: ['#f4f7fb', '#ffffff', '#2563eb'],
  },
  {
    id: 'glacier-mint',
    name: 'Glacier Mint · 冰川薄荷',
    desc: '低饱和翡翠青绿，适合长时间盯屏核查报文与日志',
    swatch: '#0d9488',
    colors: ['#f2f8f7', '#ffffff', '#0d9488'],
  },
  {
    id: 'swiss-archival',
    name: 'Swiss Archival · 瑞士档案纸',
    desc: '暖白纸感搭配高对比靛青墨色，突出单据 PDF 与表格阅读',
    swatch: '#1d4ed8',
    colors: ['#faf8f5', '#ffffff', '#1d4ed8'],
  },
] as const;

export function inferEnvRiskLevel(name: string): EnvRiskLevel {
  const lower = name.toLowerCase();
  if (
    name.includes('灰') ||
    name.includes('预发') ||
    lower.includes('gray') ||
    lower.includes('grey') ||
    lower.includes('stage')
  ) {
    return 'gray';
  }
  if (
    name.includes('测') ||
    name.includes('联调') ||
    name.includes('开发') ||
    lower.includes('test') ||
    lower.includes('dev') ||
    lower.includes('uat') ||
    lower.includes('sit')
  ) {
    return 'test';
  }
  return 'prod';
}

export function getEnvRiskTagColor(level: EnvRiskLevel): 'error' | 'warning' | 'success' {
  if (level === 'prod') return 'error';
  if (level === 'gray') return 'warning';
  return 'success';
}
