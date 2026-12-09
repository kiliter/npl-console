import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { makeBezierPath } from './editorHelpers';
import type { SharedMaterial } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ANCHOR_SELECTOR = '[data-mid-anchor],[data-src-anchor],[data-dst-anchor]';
const MISSING_ANCHOR_RETRY_DELAY_MS = 150;
const MAX_MISSING_ANCHOR_RETRIES = 2;

export interface EditorFlowOverlayHandle {
  /** 在下一帧 rAF 直接更新 SVG DOM 路径，零 React setState 重渲染 */
  scheduleUpdate: () => void;
}

export interface EditorFlowOverlayProps {
  stageRef: React.RefObject<HTMLDivElement | null>;
  oldColBodyRef: React.RefObject<HTMLDivElement | null>;
  midColRef: React.RefObject<HTMLDivElement | null>;
  newColBodyRef: React.RefObject<HTMLDivElement | null>;
  assets: SharedMaterial[];
  activeAssetId: string | null;
  /** 当叠加层/缩放/文档结构变化时递增以触发一次路径重绘 */
  layoutVersion: number;
}

interface PathPair {
  group: SVGGElement;
  glow: SVGPathElement;
  base: SVGPathElement;
  visible: boolean;
  lastD: string;
  lastActive: boolean | null;
}

interface VerticalClip {
  top: number;
  bottom: number;
}

interface ScrollChainLink {
  /** 指向 GeometryCache.scrollHosts 的去重数组下标，避免滚动热路径使用 Map 查找 */
  hostIdx: number;
  /** 快照时刻该滚动宿主的 scrollTop */
  baseTop: number;
  /** 快照时刻该滚动宿主的 scrollLeft */
  baseLeft: number;
}

interface CachedAnchor {
  baseLeftX: number;
  baseRightX: number;
  baseCenterY: number;
  baseTop: number;
  baseBottom: number;
  scrollChain: ScrollChainLink[];
}

interface CachedAssetAnchors {
  assetId: string;
  mid: CachedAnchor | null;
  src: CachedAnchor | null;
  dstList: CachedAnchor[];
}

interface GeometryCache {
  scrollHosts: HTMLElement[];
  currScrollLeft: Float64Array;
  currScrollTop: Float64Array;
  oldClip: VerticalClip | null;
  midClip: VerticalClip | null;
  newClip: VerticalClip | null;
  entries: CachedAssetAnchors[];
  hasMissingAnchors: boolean;
}

function hasAnchorAttribute(el: HTMLElement): boolean {
  return (
    el.hasAttribute('data-mid-anchor') ||
    el.hasAttribute('data-src-anchor') ||
    el.hasAttribute('data-dst-anchor')
  );
}

function isAnchorElement(node: Node): boolean {
  return node instanceof HTMLElement && hasAnchorAttribute(node);
}

function nodeSubtreeContainsAnchor(node: Node): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (hasAnchorAttribute(node)) return true;
  return node.childElementCount > 0 && node.querySelector(ANCHOR_SELECTOR) !== null;
}

function isUnifiedScrollHostElement(el: HTMLElement): boolean {
  return (
    el.hasAttribute('data-unified-scroll-host') ||
    el.classList.contains('repair-unified-scroll')
  );
}

/**
 * 计算某一栏在 stage 局部坐标系下的垂直可视裁剪上下边界：
 * - 在 macOS 统一滚动模式（`[data-unified-scroll-host="true"]` / `.repair-unified-scroll`）下，
 *   `oldColBodyRef` 与 `newColBodyRef` 是内部 `overflow-y: visible` 的长轨道，其自身高度会被整本 PDF 撑高，
 *   因此自动取外层统一滚动视口与 `stageRect` 的交集作为真实垂直可视窗口；
 * - 在独立滚动模式或中栏 `midColRef` 下，直接取该栏滚动容器自身视口与 `stageRect` 的交集。
 */
function computeColumnClipInStage(
  colEl: HTMLElement | null,
  stage: HTMLElement,
  stageRect: DOMRect,
  isMidCol: boolean,
): VerticalClip | null {
  if (!colEl) return null;

  let viewportEl: HTMLElement = colEl;
  if (!isMidCol) {
    let cur: HTMLElement | null = colEl.parentElement;
    while (cur && cur !== stage) {
      if (isUnifiedScrollHostElement(cur)) {
        viewportEl = cur;
        break;
      }
      cur = cur.parentElement;
    }
  }

  const vr = viewportEl.getBoundingClientRect();
  return {
    top: Math.max(0, vr.top - stageRect.top),
    bottom: Math.min(stageRect.height, vr.bottom - stageRect.top),
  };
}

function isVerticallyVisibleInStage(
  currTop: number,
  currBottom: number,
  clip: VerticalClip | null,
): boolean {
  if (!clip) return true;
  return currBottom >= clip.top + 4 && currTop <= clip.bottom - 4;
}

/**
 * 独立 React.memo + 低频几何快照 + 滚动帧 O(K) 纯标量算术 SVG 流光连线引擎：
 * - 几何快照仅在 `assets` / `layoutVersion` / 容器尺寸变化或锚点 DOM 变更（如拖拽补图、增删叠层）时采集一次；
 * - 120Hz 滚动 `rAF` 期间严格执行 **0 次 `querySelectorAll`、0 次 `getBoundingClientRect()`、0 次 React setState**，
 *   仅读取去重后的 2~4 个滚动宿主 `scrollTop / scrollLeft` 标量做纯加减偏移计算，彻底消除 WebKit 强制同步回流。
 */
export const EditorFlowOverlay = React.memo(
  React.forwardRef<EditorFlowOverlayHandle, EditorFlowOverlayProps>(
    (
      { stageRef, oldColBodyRef, midColRef, newColBodyRef, assets, activeAssetId, layoutVersion },
      ref,
    ) => {
      const groupRef = useRef<SVGGElement | null>(null);
      const poolRef = useRef<PathPair[]>([]);
      const prevVisibleCountRef = useRef<number>(0);
      const rafRef = useRef<number | null>(null);

      // 低频几何快照与脏标记
      const geometryCacheRef = useRef<GeometryCache | null>(null);
      const cacheDirtyRef = useRef<boolean>(true);
      const resizeObserverRef = useRef<ResizeObserver | null>(null);
      const observedElementsRef = useRef<Set<Element>>(new Set());
      const missingRetryTimerRef = useRef<number>(0);
      const missingRetryCountRef = useRef<number>(0);

      // 将 React props 保存在 ref 中，供 rAF 直接读取
      const assetsRef = useRef<SharedMaterial[]>(assets);
      const activeIdRef = useRef<string | null>(activeAssetId);
      assetsRef.current = assets;
      activeIdRef.current = activeAssetId;

      const prevAssetsPropRef = useRef<SharedMaterial[]>(assets);
      const prevLayoutVersionRef = useRef<number>(layoutVersion);

      const clearMissingRetryTimer = useCallback(() => {
        if (missingRetryTimerRef.current !== 0) {
          window.clearTimeout(missingRetryTimerRef.current);
          missingRetryTimerRef.current = 0;
        }
      }, []);

      const hideAllPathsFrom = useCallback((startIndex: number) => {
        const limit = Math.min(prevVisibleCountRef.current, poolRef.current.length);
        for (let i = startIndex; i < limit; i++) {
          const pair = poolRef.current[i];
          if (pair && pair.visible) {
            pair.group.style.display = 'none';
            pair.visible = false;
          }
        }
        prevVisibleCountRef.current = startIndex;
      }, []);

      const ensurePoolItem = useCallback((index: number, container: SVGGElement): PathPair => {
        const existing = poolRef.current[index];
        if (existing) return existing;

        const group = document.createElementNS(SVG_NS, 'g');
        const glow = document.createElementNS(SVG_NS, 'path');
        glow.setAttribute('class', 'flow-path-glow');
        const base = document.createElementNS(SVG_NS, 'path');
        base.setAttribute('class', 'flow-path-base');

        group.appendChild(glow);
        group.appendChild(base);
        container.appendChild(group);

        const pair: PathPair = {
          group,
          glow,
          base,
          visible: true,
          lastD: '',
          lastActive: null,
        };
        poolRef.current[index] = pair;
        return pair;
      }, []);

      const observeElementResize = useCallback((el: Element | null | undefined) => {
        const ro = resizeObserverRef.current;
        if (!el || !ro) return;
        if (observedElementsRef.current.has(el)) return;
        // 顺手清理已脱离文档树的旧滚动宿主引用，防止切换统一/独立滚动模式后残留离线节点
        observedElementsRef.current.forEach((item) => {
          if (!item.isConnected) {
            ro.unobserve(item);
            observedElementsRef.current.delete(item);
          }
        });
        observedElementsRef.current.add(el);
        ro.observe(el);
      }, []);

      /**
       * 低频几何快照：批量读取一次 stage / 视口裁剪框与所有锚点静态基准坐标及滚动祖先链。
       * 在连续滚动过程中绝不调用此函数。
       */
      const rebuildGeometryCache = useCallback((): boolean => {
        const stage = stageRef.current;
        if (!stage) return false;

        const currentAssets = assetsRef.current;
        if (currentAssets.length === 0) {
          geometryCacheRef.current = {
            scrollHosts: [],
            currScrollLeft: new Float64Array(0),
            currScrollTop: new Float64Array(0),
            oldClip: null,
            midClip: null,
            newClip: null,
            entries: [],
            hasMissingAnchors: false,
          };
          cacheDirtyRef.current = false;
          clearMissingRetryTimer();
          missingRetryCountRef.current = 0;
          return true;
        }

        const stageRect = stage.getBoundingClientRect();
        // Keep-Alive 隐藏态（宽高为 0）时不覆盖有效缓存，等待恢复可见后由 ResizeObserver 重建
        if (stageRect.width <= 0 || stageRect.height <= 0) {
          cacheDirtyRef.current = true;
          return false;
        }

        const oldColEl = oldColBodyRef.current;
        const midColEl = midColRef.current;
        const newColEl = newColBodyRef.current;

        const oldClip = computeColumnClipInStage(oldColEl, stage, stageRect, false);
        const midClip = computeColumnClipInStage(midColEl, stage, stageRect, true);
        const newClip = computeColumnClipInStage(newColEl, stage, stageRect, false);

        const knownHosts = new Set<HTMLElement>();
        if (oldColEl) knownHosts.add(oldColEl);
        if (midColEl) knownHosts.add(midColEl);
        if (newColEl) knownHosts.add(newColEl);

        const scrollHosts: HTMLElement[] = [];
        const hostInitialScroll: Array<{ left: number; top: number }> = [];
        const hostIndexMap = new Map<HTMLElement, number>();

        const registerScrollHost = (el: HTMLElement): number => {
          const existingIdx = hostIndexMap.get(el);
          if (existingIdx !== undefined) return existingIdx;
          const idx = scrollHosts.length;
          scrollHosts.push(el);
          hostInitialScroll.push({ left: el.scrollLeft, top: el.scrollTop });
          hostIndexMap.set(el, idx);
          observeElementResize(el);
          return idx;
        };

        const buildAnchorSnapshot = (el: Element): CachedAnchor => {
          const r = el.getBoundingClientRect();
          const scrollChain: ScrollChainLink[] = [];

          let cur: HTMLElement | null = el.parentElement;
          while (cur && cur !== stage) {
            const isScrollHost =
              knownHosts.has(cur) ||
              isUnifiedScrollHostElement(cur) ||
              cur.scrollHeight > cur.clientHeight + 1 ||
              cur.scrollWidth > cur.clientWidth + 1 ||
              cur.scrollTop !== 0 ||
              cur.scrollLeft !== 0;

            if (isScrollHost) {
              const hostIdx = registerScrollHost(cur);
              const init = hostInitialScroll[hostIdx];
              scrollChain.push({
                hostIdx,
                baseTop: init.top,
                baseLeft: init.left,
              });
            }
            cur = cur.parentElement;
          }

          return {
            baseLeftX: r.left - stageRect.left,
            baseRightX: r.right - stageRect.left,
            baseCenterY: r.top + r.height * 0.5 - stageRect.top,
            baseTop: r.top - stageRect.top,
            baseBottom: r.bottom - stageRect.top,
            scrollChain,
          };
        };

        const midMap = new Map<string, Element>();
        stage.querySelectorAll('[data-mid-anchor]').forEach((el) => {
          const id = el.getAttribute('data-mid-anchor');
          if (id) midMap.set(id, el);
        });

        const srcMap = new Map<string, Element>();
        stage.querySelectorAll('[data-src-anchor]').forEach((el) => {
          const id = el.getAttribute('data-src-anchor');
          if (id) srcMap.set(id, el);
        });

        const dstMap = new Map<string, Element[]>();
        stage.querySelectorAll('[data-dst-anchor]').forEach((el) => {
          const id = el.getAttribute('data-dst-anchor');
          if (!id) return;
          const list = dstMap.get(id);
          if (list) list.push(el);
          else dstMap.set(id, [el]);
        });

        const entries: CachedAssetAnchors[] = [];
        let hasMissingAnchors = false;

        for (let i = 0; i < currentAssets.length; i++) {
          const asset = currentAssets[i];
          const midEl = midMap.get(asset.id);
          const srcEl = srcMap.get(asset.id);
          const dstEls = dstMap.get(asset.id);

          if (!midEl) {
            hasMissingAnchors = true;
          } else if (
            asset.sourcePageIndex !== undefined &&
            asset.sourceRect &&
            oldColEl &&
            !srcEl
          ) {
            hasMissingAnchors = true;
          }

          entries.push({
            assetId: asset.id,
            mid: midEl ? buildAnchorSnapshot(midEl) : null,
            src: srcEl ? buildAnchorSnapshot(srcEl) : null,
            dstList: dstEls ? dstEls.map(buildAnchorSnapshot) : [],
          });
        }

        const currScrollLeft = new Float64Array(scrollHosts.length);
        const currScrollTop = new Float64Array(scrollHosts.length);
        for (let h = 0; h < scrollHosts.length; h++) {
          currScrollLeft[h] = hostInitialScroll[h].left;
          currScrollTop[h] = hostInitialScroll[h].top;
        }

        geometryCacheRef.current = {
          scrollHosts,
          currScrollLeft,
          currScrollTop,
          oldClip,
          midClip,
          newClip,
          entries,
          hasMissingAnchors,
        };
        cacheDirtyRef.current = false;

        if (!hasMissingAnchors) {
          clearMissingRetryTimer();
          missingRetryCountRef.current = 0;
        }

        return true;
      }, [
        clearMissingRetryTimer,
        midColRef,
        newColBodyRef,
        observeElementResize,
        oldColBodyRef,
        stageRef,
      ]);

      /**
       * 高频滚动帧纯标量绘制：
       * 严格执行 0 次 `querySelectorAll`、0 次 `getBoundingClientRect()`！
       * 仅读取 2~4 个去重滚动宿主的 `scrollLeft / scrollTop` 标量完成 O(K) 贝塞尔连线更新。
       */
      const drawFromScrollScalars = useCallback(
        (container: SVGGElement, cache: GeometryCache) => {
          const hosts = cache.scrollHosts;
          const currL = cache.currScrollLeft;
          const currT = cache.currScrollTop;

          // Phase 1: 批量读取去重滚动宿主的当前 scrollLeft / scrollTop 标量（每帧仅 2~4 个数字）
          for (let h = 0; h < hosts.length; h++) {
            const host = hosts[h];
            currL[h] = host.scrollLeft;
            currT[h] = host.scrollTop;
          }

          // Phase 2: 纯算术计算各锚点实时位置、可视裁剪并差量写入 SVG 节点池
          const currentActiveId = activeIdRef.current;
          const entries = cache.entries;
          let curveCount = 0;

          const writeCurve = (d: string, active: boolean) => {
            const pair = ensurePoolItem(curveCount, container);
            curveCount += 1;

            if (!pair.visible) {
              pair.group.style.display = '';
              pair.visible = true;
            }
            if (pair.lastD !== d) {
              pair.glow.setAttribute('d', d);
              pair.base.setAttribute('d', d);
              pair.lastD = d;
            }
            if (pair.lastActive !== active) {
              if (active) {
                pair.glow.style.opacity = '0.42';
                pair.glow.style.strokeWidth = '8';
                pair.base.style.strokeWidth = '2.6';
              } else {
                pair.glow.style.opacity = '';
                pair.glow.style.strokeWidth = '';
                pair.base.style.strokeWidth = '';
              }
              pair.lastActive = active;
            }
          };

          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const mid = entry.mid;
            if (!mid) continue;

            let midDx = 0;
            let midDy = 0;
            const midChain = mid.scrollChain;
            for (let c = 0; c < midChain.length; c++) {
              const link = midChain[c];
              midDx += currL[link.hostIdx] - link.baseLeft;
              midDy += currT[link.hostIdx] - link.baseTop;
            }

            if (
              !isVerticallyVisibleInStage(
                mid.baseTop - midDy,
                mid.baseBottom - midDy,
                cache.midClip,
              )
            ) {
              continue;
            }

            const midCenterY = mid.baseCenterY - midDy;
            const isActive = currentActiveId === entry.assetId;

            const src = entry.src;
            if (src) {
              let srcDx = 0;
              let srcDy = 0;
              const srcChain = src.scrollChain;
              for (let c = 0; c < srcChain.length; c++) {
                const link = srcChain[c];
                srcDx += currL[link.hostIdx] - link.baseLeft;
                srcDy += currT[link.hostIdx] - link.baseTop;
              }

              if (
                isVerticallyVisibleInStage(
                  src.baseTop - srcDy,
                  src.baseBottom - srcDy,
                  cache.oldClip,
                )
              ) {
                writeCurve(
                  makeBezierPath(
                    { x: src.baseRightX - srcDx, y: src.baseCenterY - srcDy },
                    { x: mid.baseLeftX - midDx, y: midCenterY },
                  ),
                  isActive,
                );
              }
            }

            const dstList = entry.dstList;
            for (let j = 0; j < dstList.length; j++) {
              const dst = dstList[j];
              let dstDx = 0;
              let dstDy = 0;
              const dstChain = dst.scrollChain;
              for (let c = 0; c < dstChain.length; c++) {
                const link = dstChain[c];
                dstDx += currL[link.hostIdx] - link.baseLeft;
                dstDy += currT[link.hostIdx] - link.baseTop;
              }

              if (
                isVerticallyVisibleInStage(
                  dst.baseTop - dstDy,
                  dst.baseBottom - dstDy,
                  cache.newClip,
                )
              ) {
                writeCurve(
                  makeBezierPath(
                    { x: mid.baseRightX - midDx, y: midCenterY },
                    { x: dst.baseLeftX - dstDx, y: dst.baseCenterY - dstDy },
                  ),
                  isActive,
                );
              }
            }
          }

          hideAllPathsFrom(curveCount);
        },
        [ensurePoolItem, hideAllPathsFrom],
      );

      const scheduleMissingAnchorRetryRef = useRef<() => void>(() => {});

      const drawNow = useCallback(() => {
        const container = groupRef.current;
        const stage = stageRef.current;
        if (!container || !stage) return;

        if (assetsRef.current.length === 0) {
          hideAllPathsFrom(0);
          return;
        }

        if (cacheDirtyRef.current || !geometryCacheRef.current) {
          const ok = rebuildGeometryCache();
          if (!ok || !geometryCacheRef.current) return;
        }

        const cache = geometryCacheRef.current;
        drawFromScrollScalars(container, cache);

        // 若存在尚未挂载的锚点，仅在停滚空闲期防抖补采（滚动高频帧内不断推迟定时器，绝不在滚动中查询 DOM）
        if (
          cache.hasMissingAnchors &&
          missingRetryCountRef.current < MAX_MISSING_ANCHOR_RETRIES
        ) {
          scheduleMissingAnchorRetryRef.current();
        }
      }, [drawFromScrollScalars, hideAllPathsFrom, rebuildGeometryCache, stageRef]);

      const scheduleUpdate = useCallback(() => {
        if (rafRef.current !== null) return;
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          drawNow();
        });
      }, [drawNow]);

      scheduleMissingAnchorRetryRef.current = () => {
        clearMissingRetryTimer();
        missingRetryTimerRef.current = window.setTimeout(() => {
          missingRetryTimerRef.current = 0;
          if (!geometryCacheRef.current?.hasMissingAnchors) return;
          if (missingRetryCountRef.current >= MAX_MISSING_ANCHOR_RETRIES) return;
          missingRetryCountRef.current += 1;
          cacheDirtyRef.current = true;
          scheduleUpdate();
        }, MISSING_ANCHOR_RETRY_DELAY_MS);
      };

      useImperativeHandle(
        ref,
        () => ({
          scheduleUpdate,
        }),
        [scheduleUpdate],
      );

      // 响应 assets / activeAssetId / layoutVersion 变更：
      // - assets 或 layoutVersion 变更时标记几何缓存脏并同步观察最新容器；
      // - 仅 activeAssetId 变更时直接复用既有几何缓存刷新高亮样式，零 DOM 测量。
      useEffect(() => {
        if (
          prevAssetsPropRef.current !== assets ||
          prevLayoutVersionRef.current !== layoutVersion
        ) {
          prevAssetsPropRef.current = assets;
          prevLayoutVersionRef.current = layoutVersion;
          cacheDirtyRef.current = true;
          missingRetryCountRef.current = 0;
          observeElementResize(oldColBodyRef.current);
          observeElementResize(midColRef.current);
          observeElementResize(newColBodyRef.current);
        }
        scheduleUpdate();
      }, [
        assets,
        activeAssetId,
        layoutVersion,
        midColRef,
        newColBodyRef,
        observeElementResize,
        oldColBodyRef,
        scheduleUpdate,
      ]);

      // 挂载 ResizeObserver、锚点专属 MutationObserver 与捕获阶段零滞后 scroll 监听
      useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;

        const markDirtyAndSchedule = () => {
          cacheDirtyRef.current = true;
          missingRetryCountRef.current = 0;
          scheduleUpdate();
        };

        const ro = new ResizeObserver(() => {
          markDirtyAndSchedule();
        });
        resizeObserverRef.current = ro;
        observedElementsRef.current.clear();

        observeElementResize(stage);
        observeElementResize(oldColBodyRef.current);
        observeElementResize(midColRef.current);
        observeElementResize(newColBodyRef.current);
        const unifiedEl = stage.querySelector('[data-unified-scroll-host]');
        if (unifiedEl) observeElementResize(unifiedEl);

        // 仅当锚点节点增删或锚点自身 style 改变（如实时拖拽右侧补入图、切换统一滚动模式）时标记缓存脏；
        // 滚动期间的 .pdf-pane-scrolling / .is-current-page / 页码文本变更均被 O(1) 过滤，保持 0 回流！
        const mo = new MutationObserver((mutations) => {
          if (cacheDirtyRef.current) return;
          const svgGroup = groupRef.current;

          for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i];
            if (svgGroup && svgGroup.contains(m.target)) continue;

            if (m.type === 'attributes') {
              if (isAnchorElement(m.target)) {
                markDirtyAndSchedule();
                return;
              }
            } else if (m.type === 'childList') {
              const added = m.addedNodes;
              for (let a = 0; a < added.length; a++) {
                if (nodeSubtreeContainsAnchor(added[a])) {
                  markDirtyAndSchedule();
                  return;
                }
              }
              const removed = m.removedNodes;
              for (let r = 0; r < removed.length; r++) {
                if (nodeSubtreeContainsAnchor(removed[r])) {
                  markDirtyAndSchedule();
                  return;
                }
              }
            }
          }
        });

        mo.observe(stage, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'data-mid-anchor', 'data-src-anchor', 'data-dst-anchor'],
        });

        // 捕获阶段监听 stage 内任意滚动宿主（统一滚动平面 / 左栏 / 中栏 / 右栏），保证当帧 rAF 零帧滞后同步
        const onScrollCapture = () => {
          scheduleUpdate();
        };
        stage.addEventListener('scroll', onScrollCapture, { capture: true, passive: true });
        window.addEventListener('resize', markDirtyAndSchedule);

        return () => {
          ro.disconnect();
          resizeObserverRef.current = null;
          observedElementsRef.current.clear();
          mo.disconnect();
          stage.removeEventListener('scroll', onScrollCapture, true);
          window.removeEventListener('resize', markDirtyAndSchedule);
          clearMissingRetryTimer();
          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
        };
      }, [
        clearMissingRetryTimer,
        midColRef,
        newColBodyRef,
        observeElementResize,
        oldColBodyRef,
        scheduleUpdate,
        stageRef,
      ]);

      return (
        <svg className="flow-svg" aria-hidden="true">
          <g ref={groupRef} />
        </svg>
      );
    },
  ),
);

EditorFlowOverlay.displayName = 'EditorFlowOverlay';
