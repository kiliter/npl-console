import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';
import type { ContextMenuInput, ContextMenuItem, ContextMenuItemOption } from './types';

export function normalizeMenuItems(inputs: ContextMenuInput[]): ContextMenuItem[] {
  const result: ContextMenuItem[] = [];
  for (const raw of inputs) {
    if (!raw) continue;
    if (raw.type === 'divider') {
      if (result.length === 0) continue;
      const prev = result[result.length - 1];
      if (prev.type === 'divider' || prev.type === 'header') continue;
      result.push(raw);
      continue;
    }
    if (raw.type === 'header') {
      result.push(raw);
      continue;
    }
    if (raw.children) {
      const normalizedChildren = normalizeMenuItems(raw.children);
      if (normalizedChildren.length === 0) continue;
      result.push({ ...raw, children: normalizedChildren });
    } else {
      result.push(raw);
    }
  }
  while (
    result.length > 0 &&
    (result[result.length - 1].type === 'divider' ||
      result[result.length - 1].type === 'header')
  ) {
    result.pop();
  }
  return result;
}

interface SubmenuState {
  key: string;
  items: ContextMenuItem[];
  anchorRect: DOMRect;
  openedByKeyboard?: boolean;
}

interface ContextMenuPanelProps {
  items: ContextMenuItem[];
  x: number;
  y: number;
  isSubmenu?: boolean;
  isKeyboardActive?: boolean;
  initialActiveFirst?: boolean;
  anchorRect?: DOMRect;
  zIndex?: number;
  onPanelMouseEnter?: () => void;
  onPanelMouseLeave?: () => void;
  onRequestCloseSelf?: () => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

export const ContextMenuPanel: React.FC<ContextMenuPanelProps> = ({
  items,
  x,
  y,
  isSubmenu = false,
  isKeyboardActive = true,
  initialActiveFirst = false,
  anchorRect,
  zIndex = 2600,
  onPanelMouseEnter,
  onPanelMouseLeave,
  onRequestCloseSelf,
  onClose,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: x,
    top: y,
    ready: false,
  });
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [openSub, setOpenSub] = useState<SubmenuState | null>(null);
  const closeSubTimerRef = useRef<number | null>(null);

  const actionableIndices = useMemo(() => {
    const indices: number[] = [];
    items.forEach((item, idx) => {
      if (item.type !== 'divider' && item.type !== 'header' && !item.disabled) {
        indices.push(idx);
      }
    });
    return indices;
  }, [items]);

  // 每次菜单重新打开或内容切换时重置子菜单与高亮项
  useEffect(() => {
    setOpenSub(null);
    setActiveIndex(initialActiveFirst && actionableIndices.length > 0 ? actionableIndices[0] : -1);
  }, [items, x, y, initialActiveFirst, actionableIndices]);

  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    // 使用 offsetWidth / offsetHeight 避免首次渲染 transform: scale(0.97) 引起 3% 尺寸误差
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = x;
    let top = y;

    if (isSubmenu && anchorRect) {
      left = anchorRect.right - 2;
      if (left + width + VIEWPORT_MARGIN > vw) {
        left = anchorRect.left - width + 2;
      }
      top = anchorRect.top - 5;
      if (top + height + VIEWPORT_MARGIN > vh) {
        top = vh - height - VIEWPORT_MARGIN;
      }
    } else {
      if (left + width + VIEWPORT_MARGIN > vw) {
        left = x - width;
      }
      if (top + height + VIEWPORT_MARGIN > vh) {
        top = y - height;
      }
    }

    left = Math.max(VIEWPORT_MARGIN, Math.min(left, Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN)));
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN)));

    setPos({ left, top, ready: true });
  }, [x, y, isSubmenu, anchorRect, items]);

  useEffect(() => {
    return () => {
      if (closeSubTimerRef.current !== null) {
        window.clearTimeout(closeSubTimerRef.current);
      }
    };
  }, []);

  // 仅由当前最深层展开的菜单（无打开子菜单且处于激活链路）响应键盘导航
  const handleKeyboardHere = isKeyboardActive && !openSub;

  useEffect(() => {
    if (!handleKeyboardHere) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft') {
        if (isSubmenu && onRequestCloseSelf) {
          e.preventDefault();
          e.stopPropagation();
          onRequestCloseSelf();
        }
        return;
      }
      if (actionableIndices.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const nextPos = curPos < 0 ? 0 : (curPos + 1) % actionableIndices.length;
          return actionableIndices[nextPos];
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => {
          const curPos = actionableIndices.indexOf(prev);
          const nextPos =
            curPos <= 0 ? actionableIndices.length - 1 : curPos - 1;
          return actionableIndices[nextPos];
        });
      } else if (e.key === 'ArrowRight') {
        if (activeIndex >= 0) {
          const item = items[activeIndex];
          if (item && item.type !== 'divider' && item.type !== 'header' && !item.disabled && item.children?.length) {
            const btn = panelRef.current?.querySelector<HTMLButtonElement>(
              `[data-ctx-idx="${activeIndex}"]`,
            );
            if (btn) {
              e.preventDefault();
              setOpenSub({
                key: item.key,
                items: item.children,
                anchorRect: btn.getBoundingClientRect(),
                openedByKeyboard: true,
              });
            }
          }
        }
      } else if (e.key === 'Enter') {
        if (activeIndex >= 0) {
          const item = items[activeIndex];
          if (item && item.type !== 'divider' && item.type !== 'header' && !item.disabled) {
            e.preventDefault();
            if (item.children?.length) {
              const btn = panelRef.current?.querySelector<HTMLButtonElement>(
                `[data-ctx-idx="${activeIndex}"]`,
              );
              if (btn) {
                setOpenSub({
                  key: item.key,
                  items: item.children,
                  anchorRect: btn.getBoundingClientRect(),
                  openedByKeyboard: true,
                });
              }
            } else {
              onClose();
              item.onClick?.();
            }
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    handleKeyboardHere,
    isSubmenu,
    onRequestCloseSelf,
    actionableIndices,
    activeIndex,
    items,
    onClose,
  ]);

  const cancelCloseSub = () => {
    if (closeSubTimerRef.current !== null) {
      window.clearTimeout(closeSubTimerRef.current);
      closeSubTimerRef.current = null;
    }
  };

  const scheduleCloseSub = () => {
    cancelCloseSub();
    closeSubTimerRef.current = window.setTimeout(() => {
      setOpenSub(null);
    }, 180);
  };

  const openSubmenuForItem = (
    item: ContextMenuItemOption,
    targetEl: HTMLButtonElement,
  ) => {
    if (!item.children || item.children.length === 0) return;
    cancelCloseSub();
    setOpenSub({
      key: item.key,
      items: item.children,
      anchorRect: targetEl.getBoundingClientRect(),
    });
  };

  const handleItemHover = (
    idx: number,
    item: ContextMenuItemOption,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (item.disabled) return;
    setActiveIndex(idx);
    if (item.children && item.children.length > 0) {
      openSubmenuForItem(item, e.currentTarget);
    } else {
      scheduleCloseSub();
    }
  };

  const handleItemClick = (
    item: ContextMenuItemOption,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (item.disabled) return;
    if (item.children && item.children.length > 0) {
      e.stopPropagation();
      openSubmenuForItem(item, e.currentTarget);
      return;
    }
    onClose();
    item.onClick?.();
  };

  return (
    <>
      <div
        ref={panelRef}
        className="ctx-menu"
        role="menu"
        data-ctx-menu="true"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onMouseDown={(e) => {
          // 阻止点击菜单项抢走当前输入框焦点或清除页面选中文本
          e.preventDefault();
          e.stopPropagation();
        }}
        onMouseEnter={onPanelMouseEnter}
        onMouseLeave={onPanelMouseLeave}
        style={{
          left: pos.left,
          top: pos.top,
          zIndex,
          opacity: pos.ready ? 1 : 0,
          transform: pos.ready ? 'scale(1)' : 'scale(0.97)',
        }}
      >
        {items.map((item, idx) => {
          if (item.type === 'divider') {
            return <div key={item.key ?? `div-${idx}`} className="ctx-divider" role="separator" />;
          }
          if (item.type === 'header') {
            return (
              <div key={item.key ?? `hdr-${idx}`} className="ctx-header">
                {item.label}
              </div>
            );
          }

          const hasSub = Boolean(item.children && item.children.length > 0);
          const isActive = activeIndex === idx || openSub?.key === item.key;

          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              data-ctx-idx={idx}
              aria-haspopup={hasSub ? 'menu' : undefined}
              aria-expanded={hasSub ? openSub?.key === item.key : undefined}
              disabled={item.disabled}
              className={[
                'ctx-item',
                item.danger ? 'danger' : '',
                item.disabled ? 'disabled' : '',
                isActive ? 'active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onMouseEnter={(e) => handleItemHover(idx, item, e)}
              onClick={(e) => handleItemClick(item, e)}
            >
              <span className="ctx-ico">
                {item.checked ? (
                  <Check size={13} style={{ color: 'var(--accent)' }} />
                ) : (
                  item.icon ?? null
                )}
              </span>
              <span className="ctx-label">{item.label}</span>
              {item.shortcut && !hasSub && (
                <span className="ctx-shortcut mono">{item.shortcut}</span>
              )}
              {hasSub && (
                <span className="ctx-arrow">
                  <ChevronRight size={13} />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 通过 Portal 渲染到 body，避免父菜单 transform/overflow 裁切二级子菜单 */}
      {openSub &&
        createPortal(
          <ContextMenuPanel
            items={openSub.items}
            x={openSub.anchorRect.right}
            y={openSub.anchorRect.top}
            isSubmenu
            isKeyboardActive={isKeyboardActive}
            initialActiveFirst={Boolean(openSub.openedByKeyboard)}
            anchorRect={openSub.anchorRect}
            zIndex={zIndex + 10}
            onPanelMouseEnter={cancelCloseSub}
            onPanelMouseLeave={scheduleCloseSub}
            onRequestCloseSelf={() => setOpenSub(null)}
            onClose={onClose}
          />,
          document.body,
        )}
    </>
  );
};
