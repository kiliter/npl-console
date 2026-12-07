import type React from 'react';

export interface ContextMenuItemOption {
  type?: 'item';
  key: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  onClick?: () => void;
  children?: ContextMenuItem[];
}

export interface ContextMenuDivider {
  type: 'divider';
  key?: string;
}

export interface ContextMenuHeader {
  type: 'header';
  key?: string;
  label: React.ReactNode;
}

export type ContextMenuItem =
  | ContextMenuItemOption
  | ContextMenuDivider
  | ContextMenuHeader;

export type ContextMenuInput = ContextMenuItem | null | undefined | false;

export interface ContextMenuController {
  showContextMenu: (
    event: React.MouseEvent | MouseEvent,
    items: ContextMenuInput[],
  ) => void;
  closeContextMenu: () => void;
}
