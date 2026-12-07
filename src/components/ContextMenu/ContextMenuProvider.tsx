import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  CheckSquare,
  ClipboardPaste,
  Command,
  Copy,
  Eraser,
  Globe,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Scissors,
  Search,
  Settings,
  Terminal,
} from 'lucide-react';
import type { ThemeId } from '../../types/ipc';
import {
  useAppStore,
  useInspectorActions,
  useInspectorOpen,
} from '../../store/appStore';
import {
  copyTextToClipboard,
  extractErrorMessage,
  modShortcut,
} from '../../lib/ipc';
import { ContextMenuPanel, normalizeMenuItems } from './ContextMenuPanel';
import type {
  ContextMenuController,
  ContextMenuInput,
  ContextMenuItem,
} from './types';

interface MenuState {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuItem[];
}

const ContextMenuContext = createContext<ContextMenuController | null>(null);

const THEME_OPTIONS: Array<{ id: ThemeId; label: string }> = [
  { id: 'crystal-aurora', label: '晶透极光白' },
  { id: 'glacier-mint', label: '冰川青釉' },
  { id: 'swiss-archival', label: '瑞士朱印' },
];

function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function isEditableInput(
  el: EventTarget | null,
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const t = (el.type || 'text').toLowerCase();
    return [
      'text',
      'search',
      'url',
      'tel',
      'email',
      'number',
      'password',
    ].includes(t);
  }
  return false;
}

function supportsTextSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  const t = (el.type || 'text').toLowerCase();
  return ['text', 'search', 'url', 'tel', 'password'].includes(t);
}

function trySetSelectionRange(
  el: HTMLInputElement | HTMLTextAreaElement,
  start: number,
  end: number,
) {
  if (!supportsTextSelection(el)) return;
  try {
    el.setSelectionRange(start, end);
  } catch {
    // 部分输入类型或浏览器环境下不支持选区定位
  }
}

export const ContextMenuProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const {
    theme,
    settings,
    railCollapsed,
    setTheme,
    toggleRail,
    openSettings,
    openCmdPalette,
    switchEnvironment,
    reloadBootstrap,
    sendToWorkQuery,
    showToast,
  } = useAppStore();
  const inspectorOpen = useInspectorOpen();
  const { toggleInspector } = useInspectorActions();

  const [menu, setMenu] = useState<MenuState>({
    open: false,
    x: 0,
    y: 0,
    items: [],
  });

  const inspectorOpenRef = useRef(inspectorOpen);
  inspectorOpenRef.current = inspectorOpen;

  const closeContextMenu = useCallback(() => {
    setMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  const showContextMenu = useCallback(
    (event: React.MouseEvent | MouseEvent, rawItems: ContextMenuInput[]) => {
      event.preventDefault();
      event.stopPropagation();
      const items = normalizeMenuItems(rawItems);
      if (items.length === 0) {
        setMenu((prev) => (prev.open ? { ...prev, open: false } : prev));
        return;
      }
      setMenu({
        open: true,
        x: event.clientX,
        y: event.clientY,
        items,
      });
    },
    [],
  );

  // 点击菜单外部、滚动页面、窗口缩放或失焦时自动关闭菜单
  useEffect(() => {
    if (!menu.open) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-ctx-menu="true"]')) return;
      closeContextMenu();
    };

    const handleScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLElement && target.closest('[data-ctx-menu="true"]')) {
        return;
      }
      closeContextMenu();
    };

    const handleResizeOrBlur = () => closeContextMenu();

    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResizeOrBlur);
    window.addEventListener('blur', handleResizeOrBlur);

    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResizeOrBlur);
      window.removeEventListener('blur', handleResizeOrBlur);
    };
  }, [menu.open, closeContextMenu]);

  // 全局兜底右键拦截：输入框编辑菜单 / 选中文本快捷菜单 / 空白区工作台菜单
  useEffect(() => {
    const handleGlobalContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-ctx-menu="true"]')) {
        e.preventDefault();
        return;
      }

      // 1) 输入框 / 文本域编辑右键菜单
      if (isEditableInput(target)) {
        const isPassword =
          target instanceof HTMLInputElement && target.type === 'password';
        const isReadOnly = target.readOnly || target.disabled;
        const pasteBlocked =
          target.dataset.disablePaste === 'true' ||
          Boolean(target.closest('[data-disable-paste="true"]'));

        const canSelectRange = supportsTextSelection(target);
        const start = canSelectRange ? (target.selectionStart ?? 0) : 0;
        const end = canSelectRange ? (target.selectionEnd ?? 0) : 0;
        const hasSelection = canSelectRange && end > start;
        const selectedVal = hasSelection ? target.value.slice(start, end) : '';
        const hasValue = target.value.length > 0;

        const inputItems: ContextMenuInput[] = [
          {
            key: 'cut',
            label: '剪切',
            icon: <Scissors size={13} />,
            shortcut: modShortcut('X'),
            disabled: !hasSelection || isReadOnly || isPassword,
            onClick: () => {
              void copyTextToClipboard(selectedVal)
                .then(() => {
                  if (!target.isConnected) return;
                  const next =
                    target.value.slice(0, start) + target.value.slice(end);
                  setNativeInputValue(target, next);
                  target.focus();
                  trySetSelectionRange(target, start, start);
                })
                .catch(() => showToast('剪切失败', true));
            },
          },
          {
            key: 'copy',
            label: '复制',
            icon: <Copy size={13} />,
            shortcut: modShortcut('C'),
            disabled: !hasSelection || isPassword,
            onClick: () => {
              void copyTextToClipboard(selectedVal)
                .then(() => showToast('已复制选中内容'))
                .catch(() => showToast('复制失败', true));
            },
          },
          {
            key: 'paste',
            label: pasteBlocked ? '粘贴（安全口令禁止粘贴）' : '粘贴',
            icon: <ClipboardPaste size={13} />,
            shortcut: modShortcut('V'),
            disabled: isReadOnly || pasteBlocked,
            onClick: () => {
              const readPromise = navigator.clipboard?.readText
                ? navigator.clipboard.readText()
                : Promise.reject(new Error('clipboard readText unavailable'));
              void readPromise
                .then((clip) => {
                  if (!clip || !target.isConnected) return;
                  if (canSelectRange) {
                    const next =
                      target.value.slice(0, start) + clip + target.value.slice(end);
                    setNativeInputValue(target, next);
                    target.focus();
                    const caret = start + clip.length;
                    trySetSelectionRange(target, caret, caret);
                  } else {
                    setNativeInputValue(target, clip);
                    target.focus();
                  }
                })
                .catch(() =>
                  showToast(`读取剪贴板失败，请直接使用 ${modShortcut('V')}`, true),
                );
            },
          },
          { type: 'divider' },
          {
            key: 'select-all',
            label: '全选',
            icon: <CheckSquare size={13} />,
            shortcut: modShortcut('A'),
            disabled: !hasValue,
            onClick: () => {
              target.focus();
              target.select();
            },
          },
          {
            key: 'clear',
            label: '清空内容',
            icon: <Eraser size={13} />,
            danger: true,
            disabled: !hasValue || isReadOnly,
            onClick: () => {
              setNativeInputValue(target, '');
              target.focus();
            },
          },
        ];
        showContextMenu(e, inputItems);
        return;
      }

      // 2) 页面选中文字快捷菜单
      const selectedText = window.getSelection()?.toString().trim() ?? '';
      const compactText = selectedText.replace(/\s+/g, '');
      const looksLikePhone = /^1\d{10}$/.test(compactText);
      const looksLikeOrder = /^[A-Za-z0-9_-]{8,40}$/.test(compactText);

      const globalItems: ContextMenuInput[] = [];

      if (selectedText) {
        globalItems.push(
          {
            key: 'copy-selection',
            label: `复制选中文本${selectedText.length > 18 ? `（${selectedText.slice(0, 16)}…）` : ''}`,
            icon: <Copy size={13} />,
            shortcut: modShortcut('C'),
            onClick: () => {
              void copyTextToClipboard(selectedText)
                .then(() => showToast('已复制选中文本'))
                .catch(() => showToast('复制失败', true));
            },
          },
          looksLikePhone
            ? {
                key: 'search-phone',
                label: `在工单核查按手机号查 ${compactText}`,
                icon: <Search size={13} />,
                onClick: () => sendToWorkQuery('phoneNo', compactText, true),
              }
            : looksLikeOrder
              ? {
                  key: 'search-case',
                  label: `在工单核查按单据号查 ${compactText.slice(0, 18)}${compactText.length > 18 ? '…' : ''}`,
                  icon: <Search size={13} />,
                  onClick: () => sendToWorkQuery('caseNo', compactText, true),
                }
              : null,
          { type: 'divider' },
        );
      }

      globalItems.push(
        {
          key: 'cmd-palette',
          label: '打开命令面板',
          icon: <Command size={13} />,
          shortcut: modShortcut('K'),
          onClick: openCmdPalette,
        },
        {
          key: 'toggle-inspector',
          label: inspectorOpenRef.current ? '收起实时接口监视器' : '展开实时接口监视器',
          icon: <Terminal size={13} />,
          onClick: toggleInspector,
        },
        {
          key: 'toggle-rail',
          label: railCollapsed ? '展开左侧导航轨' : '折叠左侧导航轨',
          icon: railCollapsed ? (
            <PanelLeftOpen size={13} />
          ) : (
            <PanelLeftClose size={13} />
          ),
          onClick: toggleRail,
        },
        { type: 'divider' },
        {
          key: 'theme-sub',
          label: '切换视觉主题',
          icon: <Palette size={13} />,
          children: THEME_OPTIONS.map((t) => ({
            key: `theme-${t.id}`,
            label: t.label,
            checked: theme === t.id,
            onClick: () => void setTheme(t.id),
          })),
        },
        settings.environments.length > 0
          ? {
              key: 'env-sub',
              label: '切换后台环境',
              icon: <Globe size={13} />,
              children: settings.environments.map((env, idx) => ({
                key: `env-${idx}`,
                label: env.name,
                checked: idx === settings.active,
                onClick: () =>
                  void switchEnvironment(idx).catch((err) => {
                    showToast(`切换环境失败：${extractErrorMessage(err)}`, true);
                  }),
              })),
            }
          : null,
        { type: 'divider' },
        {
          key: 'open-settings',
          label: '连接与密钥设置…',
          icon: <Settings size={13} />,
          onClick: openSettings,
        },
        {
          key: 'reload-bootstrap',
          label: '重新加载本地配置与历史',
          icon: <RefreshCw size={13} />,
          onClick: () => void reloadBootstrap(),
        },
      );

      showContextMenu(e, globalItems);
    };

    window.addEventListener('contextmenu', handleGlobalContextMenu);
    return () => {
      window.removeEventListener('contextmenu', handleGlobalContextMenu);
    };
  }, [
    theme,
    settings,
    railCollapsed,
    setTheme,
    toggleRail,
    toggleInspector,
    openSettings,
    openCmdPalette,
    switchEnvironment,
    reloadBootstrap,
    sendToWorkQuery,
    showContextMenu,
    showToast,
  ]);

  const controller = useMemo<ContextMenuController>(
    () => ({ showContextMenu, closeContextMenu }),
    [showContextMenu, closeContextMenu],
  );

  return (
    <ContextMenuContext.Provider value={controller}>
      {children}
      {menu.open &&
        createPortal(
          <ContextMenuPanel
            items={menu.items}
            x={menu.x}
            y={menu.y}
            onClose={closeContextMenu}
          />,
          document.body,
        )}
    </ContextMenuContext.Provider>
  );
};

export function useContextMenu(): ContextMenuController {
  const ctx = useContext(ContextMenuContext);
  if (!ctx) {
    throw new Error('useContextMenu 必须在 ContextMenuProvider 内部使用');
  }
  return ctx;
}
