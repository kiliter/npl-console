import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, Space, Tag, Tooltip, Typography } from 'antd';
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  FileUp,
  Layers,
  Scissors,
  X,
} from 'lucide-react';
import type { CropRectNormalized, PdfDetectedImage } from '../../lib/pdfEngine';
import {
  PdfThumbnailRail,
  computeFitWidthScale,
  type PdfThumbnailRailHandle,
} from '../../components/Pdf';
import { clamp } from './editorHelpers';
import { EditorSourcePageItem } from './EditorSourcePageItem';
import type { CropDraftState, LoadedPdfDoc, SelectedSourceImg, SharedMaterial } from './types';

const EMPTY_ANCHORS: SharedMaterial[] = [];

export interface EditorSourcePaneProps {
  oldDoc: LoadedPdfDoc | null;
  oldPage: number; // 1-based
  zoomPercent: number;
  fitInnerWidth: number;
  manualCropMode: boolean;
  extracting: boolean;
  assets: SharedMaterial[];
  activeAssetId: string | null;
  selectedSourceImgs: SelectedSourceImg[];
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  oldThumbRailRef: React.RefObject<PdfThumbnailRailHandle | null>;
  oldPageWrapperRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
  onColumnScroll: () => void;
  onThumbScroll: (ratio: number) => void;
  onSelectPage: (pageNumber: number) => void; // 1-based
  onToggleManualCrop: () => void;
  onImportLocalPdf: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClickSourceImage: (pageIndex: number, image: PdfDetectedImage, multiKey: boolean) => void;
  onClearSelection: () => void;
  onExtractSingleImage: (
    pageIndex: number,
    rect: CropRectNormalized,
    label: string,
    options: { removeWhiteBg: boolean; autoInsert: boolean; sourceKey?: string },
  ) => void;
  onInspectSourceImage: (pageIndex: number, image: PdfDetectedImage) => void;
  onCopySourceImageBase64: (pageIndex: number, image: PdfDetectedImage) => void;
  onBatchExtractSelected: (removeWhiteBg: boolean) => void;
  onSelectActiveAsset: (assetId: string) => void;
  onCopyCaseNo: (caseNo: string) => void;
  onPageRendered: () => void;
  onWheelZoom: (deltaY: number) => void;
}

export const EditorSourcePane: React.FC<EditorSourcePaneProps> = React.memo(
  ({
    oldDoc,
    oldPage,
    zoomPercent,
    fitInnerWidth,
    manualCropMode,
    extracting,
    assets,
    activeAssetId,
    selectedSourceImgs,
    oldColBodyRef,
    oldThumbRailRef,
    oldPageWrapperRefs,
    onColumnScroll,
    onThumbScroll,
    onSelectPage,
    onToggleManualCrop,
    onImportLocalPdf,
    onClickSourceImage,
    onClearSelection,
    onExtractSingleImage,
    onInspectSourceImage,
    onCopySourceImageBase64,
    onBatchExtractSelected,
    onSelectActiveAsset,
    onCopyCaseNo,
    onPageRendered,
    onWheelZoom,
  }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const paperRefs = useRef<Map<number, HTMLDivElement>>(new Map());
    const [cropDraft, setCropDraft] = useState<CropDraftState | null>(null);

    useEffect(() => {
      const el = oldColBodyRef.current;
      if (!el) return;
      const handleWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        onWheelZoom(e.deltaY);
      };
      el.addEventListener('wheel', handleWheel, { passive: false });
      return () => el.removeEventListener('wheel', handleWheel);
    }, [oldColBodyRef, onWheelZoom]);

    const pageImageCounts = useMemo<Record<number, number>>(() => {
      const map: Record<number, number> = {};
      oldDoc?.analyzedPages.forEach((p) => {
        map[p.pageIndex] = p.images.length;
      });
      return map;
    }, [oldDoc]);

    const selectedIndexMap = useMemo(() => {
      const map = new Map<string, number>();
      selectedSourceImgs.forEach((item, idx) => {
        map.set(item.image.id, idx + 1);
      });
      return map;
    }, [selectedSourceImgs]);

    const paddedSet = useMemo(
      () => new Set<number>(oldDoc?.paddedPageIndices ?? []),
      [oldDoc?.paddedPageIndices],
    );

    // 按页预分组已提取锚点，避免在 .map() 内 .filter() 产生新数组击穿 EditorSourcePageItem 的 React.memo
    const anchorsByPage = useMemo(() => {
      const map = new Map<number, SharedMaterial[]>();
      for (const a of assets) {
        if (a.sourcePageIndex === undefined || !a.sourceRect) continue;
        const list = map.get(a.sourcePageIndex);
        if (list) list.push(a);
        else map.set(a.sourcePageIndex, [a]);
      }
      return map;
    }, [assets]);

    const setWrapperRef = useCallback(
      (pageIndex: number, el: HTMLDivElement | null) => {
        if (el) oldPageWrapperRefs.current.set(pageIndex, el);
        else oldPageWrapperRefs.current.delete(pageIndex);
      },
      [oldPageWrapperRefs],
    );

    const setPaperRef = useCallback((pageIndex: number, el: HTMLDivElement | null) => {
      if (el) paperRefs.current.set(pageIndex, el);
      else paperRefs.current.delete(pageIndex);
    }, []);

    const getNormPoint = (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
      const container = paperRefs.current.get(pageIndex);
      if (!container) return null;
      const rect = container.getBoundingClientRect();
      return {
        x: clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
        y: clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
      };
    };

    const handlePointerDown = useCallback(
      (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
        if (!manualCropMode || !oldDoc || extracting || e.button !== 0) return;
        const pt = getNormPoint(pageIndex, e);
        if (!pt) return;
        onClearSelection();
        setCropDraft({ pageIndex, startX: pt.x, startY: pt.y, currX: pt.x, currY: pt.y });
      },
      [manualCropMode, oldDoc, extracting, onClearSelection],
    );

    const handlePointerMove = useCallback(
      (pageIndex: number, e: React.PointerEvent<HTMLDivElement>) => {
        setCropDraft((prev) => {
          if (!prev || prev.pageIndex !== pageIndex) return prev;
          const pt = getNormPoint(pageIndex, e);
          return pt ? { ...prev, currX: pt.x, currY: pt.y } : prev;
        });
      },
      [],
    );

    const handlePointerUp = useCallback(
      (pageIndex: number) => {
        if (!cropDraft || cropDraft.pageIndex !== pageIndex || !oldDoc) {
          setCropDraft(null);
          return;
        }
        const x = Math.min(cropDraft.startX, cropDraft.currX);
        const y = Math.min(cropDraft.startY, cropDraft.currY);
        const width = Math.abs(cropDraft.currX - cropDraft.startX);
        const height = Math.abs(cropDraft.currY - cropDraft.startY);
        setCropDraft(null);
        if (width < 0.025 || height < 0.02) return;

        onExtractSingleImage(
          pageIndex,
          { x, y, width, height },
          `老单 P${pageIndex + 1} 框选 #${assets.length + 1}`,
          { removeWhiteBg: false, autoInsert: true },
        );
      },
      [cropDraft, oldDoc, assets.length, onExtractSingleImage],
    );

    const scale = zoomPercent / 100;
    const totalPages = oldDoc?.analyzedPages.length ?? 0;

    return (
      <div className="repair-col">
        {/* 严格单行防遮挡栏头（不折行、单据号可点击复制） */}
        <div
          className="repair-col-hd"
          style={{ flexWrap: 'nowrap', minWidth: 0, gap: 6, overflow: 'hidden', padding: '0 10px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
            <Tag
              color="blue"
              style={{ margin: 0, fontWeight: 800, fontSize: 11, flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              老单
            </Tag>
            {oldDoc ? (
              <>
                <Tooltip title={`点击复制单据号：${oldDoc.caseNo}`}>
                  <Tag
                    color="success"
                    className="mono"
                    onClick={() => onCopyCaseNo(oldDoc.caseNo)}
                    style={{
                      margin: 0,
                      maxWidth: 132,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                    }}
                  >
                    {oldDoc.caseNo}
                  </Tag>
                </Tooltip>
                {(oldDoc.alignedAddedPages ?? 0) > 0 && (
                  <Tooltip title={`签字页已自动补齐 ${oldDoc.alignedAddedPages} 页`}>
                    <Tag
                      color="processing"
                      style={{ margin: 0, fontSize: 10.5, flexShrink: 0, whiteSpace: 'nowrap' }}
                    >
                      补+{oldDoc.alignedAddedPages}
                    </Tag>
                  </Tooltip>
                )}
              </>
            ) : (
              <span style={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' }}>未载入</span>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
          >
            {oldDoc ? (
              <>
                <Tooltip
                  title={
                    manualCropMode
                      ? '退出手动框选，切回内嵌图片点击/多选'
                      : '手动拖拽框选任意区域提取'
                  }
                >
                  <Button
                    size="small"
                    type={manualCropMode ? 'primary' : 'default'}
                    icon={<Crop size={12} />}
                    style={{ paddingInline: 6, fontSize: 11 }}
                    onClick={() => {
                      setCropDraft(null);
                      onToggleManualCrop();
                    }}
                  >
                    框选
                  </Button>
                </Tooltip>
                <Button
                  size="small"
                  disabled={oldPage <= 1}
                  icon={<ChevronLeft size={12} />}
                  onClick={() => onSelectPage(Math.max(1, oldPage - 1))}
                />
                <Tag className="mono" style={{ margin: 0, paddingInline: 5, fontSize: 11 }}>
                  {oldPage}/{totalPages}
                </Tag>
                <Button
                  size="small"
                  disabled={oldPage >= totalPages}
                  icon={<ChevronRight size={12} />}
                  onClick={() => onSelectPage(Math.min(totalPages, oldPage + 1))}
                />
              </>
            ) : null}
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              style={{ display: 'none' }}
              onChange={onImportLocalPdf}
            />
            <Tooltip title="从本地导入老单据 PDF">
              <Button
                size="small"
                icon={<FileUp size={12} />}
                style={{ paddingInline: 6, fontSize: 11 }}
                onClick={() => fileInputRef.current?.click()}
              >
                本地
              </Button>
            </Tooltip>
          </div>
        </div>

        {oldDoc && oldDoc.analyzedPages.length > 0 && (
          <PdfThumbnailRail
            ref={oldThumbRailRef}
            bytes={oldDoc.bytes}
            pages={oldDoc.analyzedPages}
            activePageIndex={oldPage - 1}
            orientation="horizontal"
            autoScrollActive={false}
            docToken={oldDoc.docToken}
            badgeCounts={pageImageCounts}
            badgeColor="#2563eb"
            paddedPageIndices={oldDoc.paddedPageIndices}
            onSelectPage={(pageIdx) => onSelectPage(pageIdx + 1)}
            onScroll={(ratio) => onThumbScroll(ratio)}
          />
        )}

        {/* 多选老图常驻批量提取条 */}
        {oldDoc && selectedSourceImgs.length > 0 && !manualCropMode && (
          <div
            style={{
              flexShrink: 0,
              padding: '5px 10px',
              background: 'var(--accent-soft)',
              borderBottom: '1px solid var(--accent-border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <Space size={5}>
              <Layers size={12} style={{ color: 'var(--accent)' }} />
              <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink)' }}>
                已选 <span className="mono">{selectedSourceImgs.length}</span> 张
              </span>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                Ctrl/⌘ 多选 · Esc 清空
              </span>
            </Space>
            <Space size={4}>
              <Button
                size="small"
                type="primary"
                loading={extracting}
                style={{ height: 24, fontSize: 11 }}
                onClick={() => onBatchExtractSelected(false)}
              >
                批量提取已选 {selectedSourceImgs.length} 张（自动插入）
              </Button>
              <Button size="small" type="text" icon={<X size={12} />} onClick={onClearSelection}>
                清空
              </Button>
            </Space>
          </div>
        )}

        <div
          className="repair-col-body"
          ref={oldColBodyRef}
          onScroll={onColumnScroll}
          style={{ gap: 14, padding: 14, paddingBottom: 32, alignItems: 'flex-start' }}
        >
          {oldDoc ? (
            oldDoc.analyzedPages.map((page) => {
              const pageZoomScale =
                computeFitWidthScale(fitInnerWidth, page.widthPt, 0.35, 1.8) * scale;
              return (
                <EditorSourcePageItem
                  key={`${oldDoc.docToken}-${page.pageIndex}`}
                  pdfBytes={oldDoc.bytes}
                  docToken={oldDoc.docToken}
                  page={page}
                  totalPages={totalPages}
                  activePage={oldPage}
                  zoomScale={pageZoomScale}
                  isPadded={paddedSet.has(page.pageIndex)}
                  manualCropMode={manualCropMode}
                  extracting={extracting}
                  pageAnchors={anchorsByPage.get(page.pageIndex) ?? EMPTY_ANCHORS}
                  activeAssetId={activeAssetId}
                  selectedIndexMap={selectedIndexMap}
                  selectedCount={selectedSourceImgs.length}
                  pageDraft={cropDraft && cropDraft.pageIndex === page.pageIndex ? cropDraft : null}
                  scrollRootRef={oldColBodyRef}
                  setWrapperRef={setWrapperRef}
                  setPaperRef={setPaperRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onClickSourceImage={onClickSourceImage}
                  onClearSelection={onClearSelection}
                  onExtractSingleImage={onExtractSingleImage}
                  onInspectSourceImage={onInspectSourceImage}
                  onCopySourceImageBase64={onCopySourceImageBase64}
                  onSelectActiveAsset={onSelectActiveAsset}
                  onPageRendered={onPageRendered}
                />
              );
            })
          ) : (
          <Card
            className="v4-card"
            style={{ maxWidth: 320, margin: '44px auto 0', textAlign: 'center' }}
            styles={{ body: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: 22 } }}
          >
            <div className="tc-ico"><Scissors size={18} /></div>
            <div style={{ fontWeight: 800, fontSize: 13.5 }}>载入来源老单据 PDF</div>
            <Typography.Text type="secondary" style={{ fontSize: 11.5, lineHeight: 1.55 }}>
              点击内嵌图可放大查看 Base64 或一键提取补入右侧，按住 Ctrl/⌘ 支持连续多选。
            </Typography.Text>
            <Button type="primary" size="small" icon={<FileUp size={13} />} onClick={() => fileInputRef.current?.click()}>
              导入本地老单 PDF
            </Button>
          </Card>
          )}
        </div>
      </div>
    );
  },
);

EditorSourcePane.displayName = 'EditorSourcePane';
