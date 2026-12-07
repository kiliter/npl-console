import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  PDF_PAGE_KIND_META,
  renderPdfPageThumbnail,
  type PdfAnalyzedPage,
  type PdfPageKind,
} from '../../lib/pdfEngine';

const KIND_BADGE_COLORS: Record<
  PdfPageKind,
  { bg: string; color: string; border: string }
> = {
  acceptance: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
  signature: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
  riskTranscript: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
  cityAgreement: { bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' },
};

export interface PdfThumbnailItemProps {
  bytes: Uint8Array;
  bytesFp: string;
  docToken?: number | string;
  page: PdfAnalyzedPage;
  isActive: boolean;
  isHorizontal: boolean;
  maxWidth: number;
  badgeCount: number;
  badgeColor: string;
  isPadded: boolean;
  isHighlighted: boolean;
  highlightLabel: string;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  onSelect: (pageIndex: number) => void;
  onContextMenu?: (pageIndex: number, e: React.MouseEvent) => void;
  registerItemEl: (pageIndex: number, el: HTMLButtonElement | null) => void;
}

export const PdfThumbnailItem = React.memo<PdfThumbnailItemProps>(
  ({
    bytes,
    bytesFp,
    docToken,
    page,
    isActive,
    isHorizontal,
    maxWidth,
    badgeCount,
    badgeColor,
    isPadded,
    isHighlighted,
    highlightLabel,
    scrollRootRef,
    onSelect,
    onContextMenu,
    registerItemEl,
  }) => {
    const itemRef = useRef<HTMLButtonElement | null>(null);
    const [visible, setVisible] = useState<boolean>(page.pageIndex < 6);
    const [thumbUrl, setThumbUrl] = useState<string>('');
    const loadedKeyRef = useRef<string>('');
    const docIdRef = useRef<string>(`${bytesFp}|${docToken ?? ''}`);

    useEffect(() => {
      const nextDocId = `${bytesFp}|${docToken ?? ''}`;
      if (docIdRef.current !== nextDocId) {
        docIdRef.current = nextDocId;
        loadedKeyRef.current = '';
        setThumbUrl('');
        setVisible(page.pageIndex < 6);
      }
    }, [bytesFp, docToken, page.pageIndex]);

    useEffect(() => {
      const target = itemRef.current;
      if (!target || typeof IntersectionObserver === 'undefined') {
        setVisible(true);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry?.isIntersecting) {
            setVisible(true);
          }
        },
        {
          root: scrollRootRef.current,
          rootMargin: isHorizontal ? '0px 200px' : '200px 0px',
          threshold: 0.01,
        },
      );
      observer.observe(target);
      return () => observer.disconnect();
    }, [scrollRootRef, isHorizontal, bytesFp, docToken]);

    useEffect(() => {
      if (!visible) return;
      const key = `${bytesFp}|${docToken ?? ''}|${page.pageIndex}|${maxWidth}`;
      if (loadedKeyRef.current === key) return;

      let cancelled = false;
      void renderPdfPageThumbnail(bytes, page.pageIndex, maxWidth)
        .then((url) => {
          if (!cancelled) {
            loadedKeyRef.current = key;
            setThumbUrl(url);
          }
        })
        .catch(() => {
          // 忽略单页缩略图失败，保留占位骨架
        });

      return () => {
        cancelled = true;
      };
    }, [visible, bytes, bytesFp, docToken, page.pageIndex, maxWidth]);

    const kindMeta = PDF_PAGE_KIND_META[page.kind];
    const kindStyle = KIND_BADGE_COLORS[page.kind];
    const aspect = Math.max(0.55, Math.min(1.6, page.widthPt / Math.max(1, page.heightPt)));

    const thumbW = isHorizontal ? 34 : 88;
    const thumbH = isHorizontal ? 44 : Math.max(76, Math.min(136, Math.round(thumbW / aspect)));

    const bindRef = useCallback(
      (el: HTMLButtonElement | null) => {
        itemRef.current = el;
        registerItemEl(page.pageIndex, el);
      },
      [page.pageIndex, registerItemEl],
    );

    const cardBg = isActive
      ? 'var(--accent-soft)'
      : isHighlighted
        ? '#fffbeb'
        : 'var(--bg-panel-solid)';
    const cardBorder = isActive
      ? 'var(--accent)'
      : isHighlighted
        ? '#f59e0b'
        : 'var(--line)';
    const cardShadow = isActive
      ? isHighlighted
        ? '0 0 0 2px rgba(245, 158, 11, 0.35), 0 2px 8px rgba(37, 99, 235, 0.16)'
        : '0 2px 8px rgba(37, 99, 235, 0.14)'
      : isHighlighted
        ? '0 1px 6px rgba(245, 158, 11, 0.2)'
        : 'none';

    return (
      <button
        ref={bindRef}
        type="button"
        onClick={() => onSelect(page.pageIndex)}
        onContextMenu={onContextMenu ? (e) => onContextMenu(page.pageIndex, e) : undefined}
        title={`第 ${page.pageIndex + 1} 页 · ${kindMeta.label}${isHighlighted ? `（${highlightLabel}）` : ''}${isPadded ? '（自动补齐）' : ''}`}
        style={{
          flexShrink: 0,
          display: 'flex',
          flexDirection: isHorizontal ? 'row' : 'column',
          alignItems: 'center',
          gap: isHorizontal ? 6 : 5,
          padding: isHorizontal ? '4px 7px 4px 4px' : '6px',
          width: isHorizontal ? 'auto' : '100%',
          borderRadius: 7,
          cursor: 'pointer',
          textAlign: 'left',
          background: cardBg,
          border: `1.5px solid ${cardBorder}`,
          boxShadow: cardShadow,
          transition: 'border-color 0.12s ease, background-color 0.12s ease',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: thumbW,
            height: thumbH,
            borderRadius: 4,
            overflow: 'hidden',
            background: '#f8fafc',
            border: `1px solid ${isHighlighted ? '#fcd34d' : 'var(--line)'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt={`P${page.pageIndex + 1}`}
              draggable={false}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                display: 'block',
                background: '#ffffff',
              }}
            />
          ) : (
            <span
              className="mono"
              style={{ fontSize: 10, color: 'var(--faint)', fontWeight: 600 }}
            >
              P{page.pageIndex + 1}
            </span>
          )}

          {badgeCount > 0 && (
            <span
              className="mono"
              style={{
                position: 'absolute',
                right: 2,
                bottom: 2,
                minWidth: 16,
                height: 15,
                padding: '0 4px',
                borderRadius: 999,
                background: badgeColor,
                color: '#ffffff',
                fontSize: 10,
                fontWeight: 700,
                lineHeight: '15px',
                textAlign: 'center',
              }}
            >
              {badgeCount}
            </span>
          )}

          {isHighlighted && (
            <span
              style={{
                position: 'absolute',
                left: 2,
                top: 2,
                padding: '0 3px',
                borderRadius: 3,
                background: '#d97706',
                color: '#ffffff',
                fontSize: 9,
                fontWeight: 700,
                lineHeight: '13px',
                whiteSpace: 'nowrap',
              }}
            >
              {highlightLabel}
            </span>
          )}

          {isPadded && (
            <span
              style={{
                position: 'absolute',
                left: 2,
                top: isHighlighted ? 17 : 2,
                padding: '0 3px',
                borderRadius: 3,
                background: '#059669',
                color: '#ffffff',
                fontSize: 9,
                fontWeight: 700,
                lineHeight: '13px',
              }}
            >
              补
            </span>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: isHorizontal ? 'column' : 'row',
            alignItems: isHorizontal ? 'flex-start' : 'center',
            justifyContent: 'space-between',
            gap: isHorizontal ? 3 : 4,
            width: isHorizontal ? 'auto' : '100%',
            minWidth: 0,
          }}
        >
          <span
            className="mono"
            style={{
              fontSize: 11,
              fontWeight: isActive || isHighlighted ? 800 : 600,
              color: isActive ? 'var(--accent)' : isHighlighted ? '#b45309' : 'var(--ink)',
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
            }}
          >
            P{page.pageIndex + 1}
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              lineHeight: '15px',
              padding: '0 5px',
              borderRadius: 4,
              background: kindStyle.bg,
              color: kindStyle.color,
              border: `1px solid ${kindStyle.border}`,
              whiteSpace: 'nowrap',
            }}
          >
            {kindMeta.short}
          </span>
        </div>
      </button>
    );
  },
);

PdfThumbnailItem.displayName = 'PdfThumbnailItem';
