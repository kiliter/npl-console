import React, { useEffect, useMemo, useState } from 'react';
import { Button, Space, Tag } from 'antd';
import { Copy, Maximize2, Sparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useContextMenu } from '../../components/ContextMenu';
import { useToastActions } from '../../store/appStore';
import {
  PDF_PAGE_KIND_META,
  type CropRectNormalized,
  type PdfAnalyzedPage,
  type PdfDetectedImage,
} from '../../lib/pdfEngine';
import {
  computeFitWidthScale,
  PdfPageCanvas,
  PdfThumbnailRail,
  useContainerWidth,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { formatByteSize } from '../../lib/ipc';
import { copyTextToClipboard } from '../../lib/platform';

export interface BatchPdfImageActionPayload {
  bytes: Uint8Array;
  pageIndex: number;
  rect: CropRectNormalized;
  label: string;
  pixelWidth?: number;
  pixelHeight?: number;
  sourceTitle: string;
}

interface BatchComparePaneProps {
  title: string;
  badgeColor: string;
  caseNo: string;
  bytes: Uint8Array;
  pages: PdfAnalyzedPage[];
  docToken: string;
  zoom: number;
  activePageIndex: number;
  highlightedPages: ReadonlySet<number>;
  highlightLabel?: string;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  thumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  onScrollMain: () => void;
  onScrollThumb: (ratio: number) => void;
  onSelectPage: (pageIndex: number) => void;
  onWheelZoom: (deltaY: number) => void;
  onResetZoom?: () => void;
  registerPageEl: (pageIndex: number, el: HTMLDivElement | null) => void;
  onInspectImage: (payload: BatchPdfImageActionPayload) => void;
  onCopyImageBase64: (payload: BatchPdfImageActionPayload) => void;
}

export const BatchComparePane: React.FC<BatchComparePaneProps> = React.memo(
  ({
    title,
    badgeColor,
    caseNo,
    bytes,
    pages,
    docToken,
    zoom,
    activePageIndex,
    highlightedPages,
    highlightLabel = '已修',
    scrollRef,
    thumbRailRef,
    onScrollMain,
    onScrollThumb,
    onSelectPage,
    onWheelZoom,
    onResetZoom,
    registerPageEl,
    onInspectImage,
    onCopyImageBase64,
  }) => {
    const { showContextMenu } = useContextMenu();
    const { showToast } = useToastActions();
    const [hoveredKey, setHoveredKey] = useState<string | null>(null);
    const [selectedImg, setSelectedImg] = useState<{
      pageIndex: number;
      img: PdfDetectedImage;
    } | null>(null);

    // 切换订单或左右视图文档时清空旧选中与悬停状态，避免跨单残留浮条并用旧坐标裁剪新文档
    useEffect(() => {
      setSelectedImg(null);
      setHoveredKey(null);
    }, [docToken]);

    const paneInnerWidth = useContainerWidth(scrollRef, 40, docToken);
    const maxPageWidthPt = useMemo(
      () => pages.reduce((m, p) => Math.max(m, p.widthPt || 595), 595),
      [pages],
    );
    const fitBaseScale = useMemo(
      () => computeFitWidthScale(paneInnerWidth, maxPageWidthPt, 0.4, 1.4),
      [paneInnerWidth, maxPageWidthPt],
    );
    const scale = fitBaseScale * (zoom / 100);

    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          onWheelZoom(e.deltaY);
        }
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [scrollRef, onWheelZoom]);

    const sortedImagesByPage = useMemo(() => {
      const map = new Map<number, PdfDetectedImage[]>();
      for (const page of pages) {
        map.set(
          page.pageIndex,
          [...page.images].sort(
            (a, b) =>
              b.rect.width * b.rect.height - a.rect.width * a.rect.height ||
              a.objectIndex - b.objectIndex,
          ),
        );
      }
      return map;
    }, [pages]);

    const copyCaseNo = () => {
      if (!caseNo) return;
      void copyTextToClipboard(caseNo)
        .then(() => showToast(`已复制单据号：${caseNo}`))
        .catch(() => showToast('复制单据号失败', true));
    };

    const openPageContextMenu = (e: React.MouseEvent, pageIndex: number) => {
      showContextMenu(e, [
        { type: 'header', label: `${title} · P${pageIndex + 1}/${pages.length}` },
        {
          key: 'copy-case',
          label: `复制单据号 (${caseNo})`,
          icon: <Copy size={13} />,
          disabled: !caseNo,
          onClick: copyCaseNo,
        },
        { type: 'divider' },
        {
          key: 'zoom-in',
          label: '放大视图',
          icon: <ZoomIn size={13} />,
          disabled: zoom >= 180,
          onClick: () => onWheelZoom(-100),
        },
        {
          key: 'zoom-out',
          label: '缩小视图',
          icon: <ZoomOut size={13} />,
          disabled: zoom <= 60,
          onClick: () => onWheelZoom(100),
        },
        onResetZoom
          ? {
              key: 'zoom-reset',
              label: `重置适应列宽 (当前 ${zoom}%)`,
              disabled: zoom === 100,
              onClick: onResetZoom,
            }
          : null,
      ]);
    };

    return (
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-well)', borderRight: '1px solid var(--line-strong)', overflow: 'hidden' }}>
        <div style={{ height: 32, flexShrink: 0, padding: '0 10px', background: 'var(--bg-panel-solid)', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Space size={6} style={{ minWidth: 0 }}>
            <Tag color={badgeColor} style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>{title}</Tag>
            <span className="mono" title={caseNo} style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {caseNo}
            </span>
          </Space>
          <span className="mono" style={{ fontSize: 11, color: 'var(--muted)', flexShrink: 0 }}>
            {pages.length} 页 · {formatByteSize(bytes.length)}
          </span>
        </div>

        {pages.length > 0 && (
          <div style={{ flexShrink: 0, background: 'var(--bg-panel)', borderBottom: '1px solid var(--line-strong)', padding: '3px 6px' }}>
            <PdfThumbnailRail
              ref={thumbRailRef}
              bytes={bytes}
              pages={pages}
              activePageIndex={activePageIndex}
              onSelectPage={onSelectPage}
              onPageContextMenu={(idx, e) =>
                showContextMenu(e, [
                  { type: 'header', label: `${title} · 第 ${idx + 1} 页` },
                  {
                    key: 'jump',
                    label: `跳转到第 ${idx + 1} 页`,
                    onClick: () => onSelectPage(idx),
                  },
                  {
                    key: 'copy-case',
                    label: `复制单据号 (${caseNo})`,
                    icon: <Copy size={13} />,
                    disabled: !caseNo,
                    onClick: copyCaseNo,
                  },
                ])
              }
              onScroll={(ratio) => onScrollThumb(ratio)}
              orientation="horizontal"
              docToken={docToken}
              thumbnailMaxWidth={72}
              autoScrollActive={false}
              highlightedPageIndices={highlightedPages}
              highlightLabel={highlightLabel}
            />
          </div>
        )}

        {/* 连续多页双轴同步滚动画布区 */}
        <div
          ref={scrollRef}
          onScroll={onScrollMain}
          onClick={() => setSelectedImg(null)}
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            padding: '12px 14px 28px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 14,
          }}
        >
          {pages.map((page) => {
            const expectedWidth = Math.max(160, Math.round(page.widthPt * scale));
            const expectedHeight = Math.max(200, Math.round(page.heightPt * scale));
            const isRepairedPage = highlightedPages.has(page.pageIndex);
            const isActive = activePageIndex === page.pageIndex;
            const kindMeta = PDF_PAGE_KIND_META[page.kind];
            const sortedImages = sortedImagesByPage.get(page.pageIndex) ?? [];
            const pageSelected =
              selectedImg && selectedImg.pageIndex === page.pageIndex ? selectedImg.img : null;
            const pageHovered =
              hoveredKey && hoveredKey.startsWith(`${page.pageIndex}:`)
                ? sortedImages.find(
                    (im) =>
                      `${page.pageIndex}:${im.id}` === hoveredKey &&
                      im.id !== pageSelected?.id,
                  ) ?? null
                : null;

            return (
              <div
                key={`${docToken}-${page.pageIndex}`}
                ref={(el) => registerPageEl(page.pageIndex, el)}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 5,
                  minWidth: '100%',
                  width: 'max-content',
                }}
              >
                {/* 单页紧凑标头 */}
                <div
                  style={{
                    width: expectedWidth,
                    maxWidth: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '3px 9px',
                    borderRadius: 6,
                    background: isRepairedPage ? 'var(--warn-soft)' : 'var(--bg-panel-solid)',
                    border: `1px solid ${
                      isRepairedPage
                        ? 'var(--warn)'
                        : isActive
                          ? 'var(--accent)'
                          : 'var(--line-strong)'
                    }`,
                  }}
                >
                  <Space size={5}>
                    <span
                      className="mono"
                      style={{
                        fontWeight: 800,
                        fontSize: 11.5,
                        color: isRepairedPage
                          ? 'var(--warn)'
                          : isActive
                            ? 'var(--accent)'
                            : 'var(--ink)',
                      }}
                    >
                      P{page.pageIndex + 1} / {pages.length}
                    </span>
                    <Tag color={kindMeta.color} style={{ margin: 0, fontSize: 10.5, lineHeight: '16px' }}>
                      {kindMeta.short}
                    </Tag>
                    {isRepairedPage && (
                      <Tag
                        color="gold"
                        icon={<Sparkles size={10} style={{ verticalAlign: '-1px', marginRight: 3 }} />}
                        style={{ margin: 0, fontSize: 10.5, fontWeight: 700, lineHeight: '16px' }}
                      >
                        本页已补齐
                      </Tag>
                    )}
                  </Space>
                  {sortedImages.length > 0 && (
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                      {sortedImages.length} 图可点
                    </span>
                  )}
                </div>

                {/* 纸张画布 + 面积分层图片热区 + 独立兄弟菜单 */}
                <div
                  className="a4-paper"
                  onContextMenu={(e) => openPageContextMenu(e, page.pageIndex)}
                  style={{
                    width: expectedWidth,
                    height: expectedHeight,
                    overflow: 'visible',
                    boxShadow: isRepairedPage
                      ? '0 0 0 2.5px var(--warn), 0 8px 22px rgba(217, 119, 6, 0.18)'
                      : isActive
                        ? '0 0 0 1.5px var(--accent-border), var(--shadow-paper)'
                        : 'var(--shadow-paper)',
                  }}
                >
                  <PdfPageCanvas
                    bytes={bytes}
                    pageIndex={page.pageIndex}
                    zoom={scale}
                    widthPt={page.widthPt}
                    heightPt={page.heightPt}
                    docToken={docToken}
                    scrollRootRef={scrollRef}
                    activePageIndex={activePageIndex}
                  />

                  {/* 按面积降序严格分层热区（小图永压大图之上） */}
                  {sortedImages.map((img, rank) => {
                    const key = `${page.pageIndex}:${img.id}`;
                    const isSel = pageSelected?.id === img.id;
                    const isHov = hoveredKey === key;
                    return (
                      <div
                        key={img.id}
                        onMouseEnter={() => setHoveredKey(key)}
                        onMouseLeave={() => setHoveredKey((prev) => (prev === key ? null : prev))}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedImg({ pageIndex: page.pageIndex, img });
                        }}
                        onContextMenu={(e) => {
                          setSelectedImg({ pageIndex: page.pageIndex, img });
                          const payload: BatchPdfImageActionPayload = {
                            bytes,
                            pageIndex: page.pageIndex,
                            rect: img.rect,
                            label: img.label,
                            pixelWidth: img.pixelWidth,
                            pixelHeight: img.pixelHeight,
                            sourceTitle: `${title} · ${caseNo} · 第 ${page.pageIndex + 1} 页`,
                          };
                          showContextMenu(e, [
                            {
                              type: 'header',
                              label: `${img.label} · ${img.pixelWidth}×${img.pixelHeight}`,
                            },
                            {
                              key: 'inspect',
                              label: '放大查看 / 大小与 Base64',
                              icon: <Maximize2 size={13} />,
                              onClick: () => onInspectImage(payload),
                            },
                            {
                              key: 'copy-b64',
                              label: '复制图片 Base64',
                              icon: <Copy size={13} />,
                              onClick: () => onCopyImageBase64(payload),
                            },
                            { type: 'divider' },
                            {
                              key: 'clear-sel',
                              label: '取消选中',
                              icon: <X size={13} />,
                              onClick: () => setSelectedImg(null),
                            },
                          ]);
                        }}
                        style={{
                          position: 'absolute',
                          left: `${img.rect.x * 100}%`,
                          top: `${img.rect.y * 100}%`,
                          width: `${img.rect.width * 100}%`,
                          height: `${img.rect.height * 100}%`,
                          borderRadius: 3,
                          cursor: 'pointer',
                          border: isSel
                            ? '2px solid var(--accent)'
                            : isHov
                              ? '1.5px dashed #3b82f6'
                              : '1px dashed rgba(37, 99, 235, 0.24)',
                          background: isSel
                            ? 'rgba(37, 99, 235, 0.12)'
                            : isHov
                              ? 'rgba(59, 130, 246, 0.07)'
                              : 'transparent',
                          zIndex: 10 + rank,
                        }}
                      />
                    );
                  })}

                  {/* 兄弟 Hover 提示条 */}
                  {pageHovered && (
                    <div
                      style={{
                        position: 'absolute',
                        left: `${Math.min(pageHovered.rect.x, 0.52) * 100}%`,
                        top:
                          pageHovered.rect.y < 0.09
                            ? `${(pageHovered.rect.y + pageHovered.rect.height) * 100}%`
                            : `${pageHovered.rect.y * 100}%`,
                        transform:
                          pageHovered.rect.y < 0.09
                            ? 'translateY(5px)'
                            : 'translateY(calc(-100% - 5px))',
                        background: 'rgba(15, 23, 42, 0.88)',
                        color: '#ffffff',
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '2px 7px',
                        borderRadius: 4,
                        whiteSpace: 'nowrap',
                        pointerEvents: 'none',
                        zIndex: 210,
                      }}
                    >
                      {pageHovered.label} · {pageHovered.pixelWidth}×{pageHovered.pixelHeight}（点击查看）
                    </div>
                  )}

                  {/* 兄弟点击快捷菜单（小窗右侧自动翻转为 right 对齐防止右溢裁切） */}
                  {pageSelected && (() => {
                    const alignRight = pageSelected.rect.x > 0.32;
                    return (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: 'absolute',
                        ...(alignRight
                          ? {
                              right: `${Math.max(
                                0,
                                (1 - (pageSelected.rect.x + pageSelected.rect.width)) * 100,
                              )}%`,
                            }
                          : { left: `${pageSelected.rect.x * 100}%` }),
                        top:
                          pageSelected.rect.y < 0.09
                            ? `${(pageSelected.rect.y + pageSelected.rect.height) * 100}%`
                            : `${pageSelected.rect.y * 100}%`,
                        transform:
                          pageSelected.rect.y < 0.09
                            ? 'translateY(6px)'
                            : 'translateY(calc(-100% - 6px))',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '3px 6px 3px 8px',
                        borderRadius: 7,
                        background: '#ffffff',
                        border: '1px solid var(--accent)',
                        boxShadow: 'var(--shadow-lg)',
                        whiteSpace: 'nowrap',
                        pointerEvents: 'auto',
                        zIndex: 220,
                      }}
                    >
                      <span className="mono" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                        {pageSelected.pixelWidth}×{pageSelected.pixelHeight}
                      </span>
                      <Button
                        size="small"
                        type="primary"
                        icon={<Maximize2 size={11} />}
                        style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                        onClick={() =>
                          onInspectImage({
                            bytes,
                            pageIndex: page.pageIndex,
                            rect: pageSelected.rect,
                            label: pageSelected.label,
                            pixelWidth: pageSelected.pixelWidth,
                            pixelHeight: pageSelected.pixelHeight,
                            sourceTitle: `${title} · ${caseNo} · 第 ${page.pageIndex + 1} 页`,
                          })
                        }
                      >
                        放大 / Base64
                      </Button>
                      <Button
                        size="small"
                        icon={<Copy size={11} />}
                        style={{ height: 22, fontSize: 11, paddingInline: 7 }}
                        onClick={() =>
                          onCopyImageBase64({
                            bytes,
                            pageIndex: page.pageIndex,
                            rect: pageSelected.rect,
                            label: pageSelected.label,
                            pixelWidth: pageSelected.pixelWidth,
                            pixelHeight: pageSelected.pixelHeight,
                            sourceTitle: `${title} · ${caseNo} · 第 ${page.pageIndex + 1} 页`,
                          })
                        }
                      >
                        复制 Base64
                      </Button>
                      <Button
                        size="small"
                        type="text"
                        icon={<X size={12} />}
                        style={{ width: 20, height: 20, padding: 0 }}
                        onClick={() => setSelectedImg(null)}
                      />
                    </div>
                    );
                  })()}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
);

BatchComparePane.displayName = 'BatchComparePane';
