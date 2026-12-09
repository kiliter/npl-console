import type { ThemeConfig } from 'antd';
import type { ThemeId } from '../types/ipc';

export function buildAntdTheme(themeId: ThemeId): ThemeConfig {
  const palette =
    themeId === 'glacier-mint'
      ? {
          primary: '#0d9488',
          info: '#0284c7',
          bgLayout: '#ebf4f4',
          bgElevated: '#ffffff',
          border: 'rgba(15, 36, 40, 0.11)',
          tableHeaderBg: '#f2f8f8',
          tableRowHover: '#eefaf9',
          tableSelected: '#e9f5f4',
          tableSelectedHover: '#dff0ef',
        }
      : themeId === 'swiss-archival'
        ? {
            primary: '#1e40af',
            info: '#1e40af',
            bgLayout: '#f2f1ec',
            bgElevated: '#fdfcfa',
            border: 'rgba(23, 28, 38, 0.12)',
            tableHeaderBg: '#f5f3ed',
            tableRowHover: '#f7f5ef',
            tableSelected: '#ebedf4',
            tableSelectedHover: '#e2e6f0',
          }
        : {
            primary: '#2563eb',
            info: '#06b6d4',
            bgLayout: '#edf2fa',
            bgElevated: '#ffffff',
            border: 'rgba(15, 23, 42, 0.1)',
            tableHeaderBg: '#f4f7fc',
            tableRowHover: '#f2f7ff',
            tableSelected: '#eef3fd',
            tableSelectedHover: '#e4ecfc',
          };

  return {
    token: {
      colorPrimary: palette.primary,
      colorInfo: palette.info,
      colorSuccess: '#059669',
      colorWarning: '#d97706',
      colorError: '#dc2626',
      colorBgLayout: palette.bgLayout,
      colorBgContainer: palette.bgElevated,
      colorBgElevated: palette.bgElevated,
      colorBorderSecondary: palette.border,
      borderRadius: 10,
      borderRadiusLG: 14,
      borderRadiusSM: 7,
      fontSize: 13,
      controlHeight: 34,
      fontFamily:
        '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
      fontFamilyCode: '"JetBrains Mono", "SF Mono", "Menlo", "Consolas", monospace',
    },
    components: {
      Table: {
        headerBg: palette.tableHeaderBg,
        headerColor: '#475569',
        rowHoverBg: palette.tableRowHover,
        rowSelectedBg: palette.tableSelected,
        rowSelectedHoverBg: palette.tableSelectedHover,
        borderColor: palette.border,
        cellPaddingBlockSM: 8,
        cellPaddingInlineSM: 12,
        headerBorderRadius: 10,
      },
      Card: {
        borderRadiusLG: 14,
        headerFontSize: 14,
        bodyPadding: 16,
      },
      Modal: {
        borderRadiusLG: 16,
        titleFontSize: 15,
      },
      Drawer: {
        paddingLG: 18,
      },
      Segmented: {
        borderRadius: 9,
        itemSelectedBg: '#ffffff',
      },
      Tabs: {
        horizontalMargin: '0 0 12px 0',
      },
    },
  };
}
