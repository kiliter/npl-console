import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Input, List, Modal, Tag, type InputRef } from 'antd';
import {
  CloudUpload,
  FileText,
  IdCard,
  Palette,
  PenTool,
  Search,
  Settings,
  Table2,
  Terminal,
  Zap,
} from 'lucide-react';
import { useAppStore } from '../../store/appStore';
import type { ThemeId } from '../../types/ipc';

interface PaletteCommand {
  id: string;
  label: string;
  hint: string;
  tagColor: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CmdPaletteModal: React.FC = () => {
  const {
    cmdPaletteOpen,
    closeCmdPalette,
    setNav,
    setTheme,
    toggleInspector,
    openSettings,
    showToast,
    theme,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<InputRef | null>(null);
  const itemElsRef = useRef<Array<HTMLDivElement | null>>([]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const switchTheme = (target: ThemeId, label: string) => {
      void setTheme(target);
      showToast(`已切换至亮色主题：${label}`);
    };

    return [
      {
        id: 'nav-work',
        label: '前往：工单核查（单据详情 / PDF / 报文 / 签字与图片）',
        hint: '核查诊断',
        tagColor: 'blue',
        keywords: 'work gongdan chaxun pdf baowen qianzi tupian',
        icon: <Search size={14} />,
        run: () => setNav('work'),
      },
      {
        id: 'nav-tables',
        label: '前往：五表数据查（WO_INFO / BIZ / SIGN / PIC / INTER_RESULT · SM4）',
        hint: '核查诊断',
        tagColor: 'blue',
        keywords: 'tables wubiao sm4 inter result woinfo wobiz wosign wopic',
        icon: <Table2 size={14} />,
        run: () => setNav('tables'),
      },
      {
        id: 'nav-logs',
        label: '前往：双中心服务日志（npl-service / npl-web · 分片下载）',
        hint: '核查诊断',
        tagColor: 'blue',
        keywords: 'logs rizhi pod service web center download',
        icon: <FileText size={14} />,
        run: () => setNav('logs'),
      },
      {
        id: 'nav-editor',
        label: '前往：单据图片修复（新老单据双栏比对与流光连线）',
        hint: '修复与补传',
        tagColor: 'cyan',
        keywords: 'editor pdf xiufu repair',
        icon: <PenTool size={14} />,
        run: () => setNav('editor'),
      },
      {
        id: 'nav-batch',
        label: '前往：批量修复工作台（多单自动诊断与三级安全上传）',
        hint: '修复与补传',
        tagColor: 'cyan',
        keywords: 'batch piliang xiufu repair',
        icon: <Zap size={14} />,
        run: () => setNav('batch'),
      },
      {
        id: 'nav-reupload',
        label: '前往：业务补传中心（甩单签字图片补传 /cmdjs00301/agapi/pic/save）',
        hint: '修复与补传',
        tagColor: 'cyan',
        keywords: 'reupload buchuan shuaidan sign pic save',
        icon: <CloudUpload size={14} />,
        run: () => setNav('reupload'),
      },
      {
        id: 'nav-cert-batch',
        label: '前往：批量修复证件照（本地目录 JPG 自动匹配 · 方框异常稽核与双目标覆盖）',
        hint: '修复与补传',
        tagColor: 'cyan',
        keywords: 'certBatch cert idcard shenfenzheng zhengjianzhao fangkuang tofu piliang xiufu',
        icon: <IdCard size={14} />,
        run: () => setNav('certBatch'),
      },
      {
        id: 'tool-inspector',
        label: '切换：底部实时接口监视器（请求/响应 SQLite 审计）',
        hint: '工具',
        tagColor: 'geekblue',
        keywords: 'inspector devtools api log jianshi',
        icon: <Terminal size={14} />,
        run: () => toggleInspector(),
      },
      {
        id: 'tool-settings',
        label: '打开：连接环境、JWT 私钥与 SQLite 设置',
        hint: '设置',
        tagColor: 'geekblue',
        keywords: 'settings config env jks key jwt sqlite',
        icon: <Settings size={14} />,
        run: () => openSettings(),
      },
      {
        id: 'theme-crystal',
        label: `切换亮色主题：晶透极光白${theme === 'crystal-aurora' ? '（当前）' : ''}`,
        hint: '亮色主题',
        tagColor: 'processing',
        keywords: 'theme crystal aurora jingtou jiguang',
        icon: <Palette size={14} />,
        run: () => switchTheme('crystal-aurora', '晶透极光白'),
      },
      {
        id: 'theme-mint',
        label: `切换亮色主题：冰川青釉${theme === 'glacier-mint' ? '（当前）' : ''}`,
        hint: '亮色主题',
        tagColor: 'cyan',
        keywords: 'theme glacier mint bingchuan qingyou',
        icon: <Palette size={14} />,
        run: () => switchTheme('glacier-mint', '冰川青釉'),
      },
      {
        id: 'theme-swiss',
        label: `切换亮色主题：瑞士朱印${theme === 'swiss-archival' ? '（当前）' : ''}`,
        hint: '亮色主题',
        tagColor: 'volcano',
        keywords: 'theme swiss archival ruishi zhuyin',
        icon: <Palette size={14} />,
        run: () => switchTheme('swiss-archival', '瑞士朱印'),
      },
    ];
  }, [openSettings, setNav, setTheme, showToast, theme, toggleInspector]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) =>
      `${c.label} ${c.hint} ${c.keywords}`.toLowerCase().includes(q)
    );
  }, [commands, query]);

  useEffect(() => {
    if (!cmdPaletteOpen) return;
    setQuery('');
    setSelectedIdx(0);
    const timerId = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timerId);
  }, [cmdPaletteOpen]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    if (!cmdPaletteOpen) return;
    const el = itemElsRef.current[selectedIdx];
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [cmdPaletteOpen, selectedIdx]);

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    closeCmdPalette();
    cmd.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // 兼容 Windows / macOS 中文输入法：候选组词期间按回车仅用于上屏，不误执行命令
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx((prev) =>
        filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(filtered[selectedIdx]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeCmdPalette();
    }
  };

  return (
    <Modal
      open={cmdPaletteOpen}
      onCancel={closeCmdPalette}
      footer={null}
      closable={false}
      width={600}
      style={{ top: 88 }}
      styles={{ body: { padding: 0 } }}
    >
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--line)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Input
          ref={inputRef}
          variant="borderless"
          size="large"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          prefix={<Search size={16} style={{ color: 'var(--accent)', marginRight: 4 }} />}
          suffix={
            <Tag className="mono" style={{ marginInlineEnd: 0, fontSize: 11 }}>
              ESC
            </Tag>
          }
          placeholder="输入模块名、动作或主题名快速直达（↑↓ 选择，Enter 执行）…"
        />
      </div>

      <div style={{ maxHeight: 380, overflowY: 'auto', padding: '6px 8px' }}>
        <List<PaletteCommand>
          size="small"
          split={false}
          dataSource={filtered}
          locale={{
            emptyText: (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到匹配的快捷指令" />
            ),
          }}
          renderItem={(cmd, idx) => {
            const active = idx === selectedIdx;
            return (
              <div
                key={cmd.id}
                ref={(el) => {
                  itemElsRef.current[idx] = el;
                }}
              >
                <List.Item
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => execute(cmd)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 9,
                    cursor: 'pointer',
                    background: active ? 'var(--accent-soft)' : 'transparent',
                    border: `1px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                    transition: 'all 0.12s',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 9,
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <span style={{ color: 'var(--accent)', display: 'inline-flex', flexShrink: 0 }}>
                      {cmd.icon}
                    </span>
                    <span
                      style={{
                        fontWeight: 600,
                        fontSize: 12.5,
                        color: 'var(--ink)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {cmd.label}
                    </span>
                  </div>
                  <Tag color={cmd.tagColor} style={{ marginInlineEnd: 0, flexShrink: 0 }}>
                    {cmd.hint}
                  </Tag>
                </List.Item>
              </div>
            );
          }}
        />
      </div>
    </Modal>
  );
};
