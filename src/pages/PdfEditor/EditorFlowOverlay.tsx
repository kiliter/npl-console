import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { makeBezierPath } from './editorHelpers';
import type { SharedMaterial } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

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
}

/**
 * 独立 React.memo + requestAnimationFrame 纯 DOM SVG 流光连线组件。
 * 滚动与缩放过程中直接复用 SVG DOM 节点池更新 `d` 属性，完全不触发任何 React state 更新，保证 60fps 流畅度。
 */
export const EditorFlowOverlay = React.memo(
  React.forwardRef<EditorFlowOverlayHandle, EditorFlowOverlayProps>(
    (
      { stageRef, oldColBodyRef, midColRef, newColBodyRef, assets, activeAssetId, layoutVersion },
      ref,
    ) => {
      const groupRef = useRef<SVGGElement | null>(null);
      const poolRef = useRef<PathPair[]>([]);
      const rafRef = useRef<number | null>(null);

      // 将频繁变化的 React props 保存在 ref 中，供 rAF 直接读取，避免频繁重建事件监听
      const assetsRef = useRef<SharedMaterial[]>(assets);
      const activeIdRef = useRef<string | null>(activeAssetId);
      assetsRef.current = assets;
      activeIdRef.current = activeAssetId;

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

        const pair: PathPair = { group, glow, base };
        poolRef.current[index] = pair;
        return pair;
      }, []);

      const drawNow = useCallback(() => {
        const container = groupRef.current;
        const stage = stageRef.current;
        if (!container || !stage) return;

        const currentAssets = assetsRef.current;
        const currentActiveId = activeIdRef.current;

        if (currentAssets.length === 0) {
          for (let i = 0; i < poolRef.current.length; i++) {
            poolRef.current[i].group.style.display = 'none';
          }
          return;
        }

        const stageRect = stage.getBoundingClientRect();
        const oldRect = oldColBodyRef.current?.getBoundingClientRect() ?? null;
        const midRect = midColRef.current?.getBoundingClientRect() ?? null;
        const newRect = newColBodyRef.current?.getBoundingClientRect() ?? null;

        const isVerticallyVisible = (elRect: DOMRect, containerRect: DOMRect | null) => {
          if (!containerRect) return true;
          return elRect.bottom >= containerRect.top + 4 && elRect.top <= containerRect.bottom - 4;
        };

        const getAnchor = (r: DOMRect, side: 'left' | 'right') => ({
          x: (side === 'right' ? r.right : r.left) - stageRect.left,
          y: r.top + r.height / 2 - stageRect.top,
        });

        let usedCount = 0;
        const writeCurve = (d: string, active: boolean) => {
          const pair = ensurePoolItem(usedCount++, container);
          pair.group.style.display = '';
          pair.glow.setAttribute('d', d);
          pair.base.setAttribute('d', d);
          if (active) {
            pair.glow.style.opacity = '0.42';
            pair.glow.style.strokeWidth = '8';
            pair.base.style.strokeWidth = '2.6';
          } else {
            pair.glow.style.opacity = '';
            pair.glow.style.strokeWidth = '';
            pair.base.style.strokeWidth = '';
          }
        };

        for (let i = 0; i < currentAssets.length; i++) {
          const asset = currentAssets[i];
          const midEl = stage.querySelector(`[data-mid-anchor="${asset.id}"]`);
          if (!midEl) continue;
          const midElRect = midEl.getBoundingClientRect();
          if (!isVerticallyVisible(midElRect, midRect)) continue;

          const isActive = currentActiveId === asset.id;

          const srcEl = stage.querySelector(`[data-src-anchor="${asset.id}"]`);
          if (srcEl) {
            const srcElRect = srcEl.getBoundingClientRect();
            if (isVerticallyVisible(srcElRect, oldRect)) {
              writeCurve(
                makeBezierPath(getAnchor(srcElRect, 'right'), getAnchor(midElRect, 'left')),
                isActive,
              );
            }
          }

          const dstEls = stage.querySelectorAll(`[data-dst-anchor="${asset.id}"]`);
          for (let j = 0; j < dstEls.length; j++) {
            const dstElRect = dstEls[j].getBoundingClientRect();
            if (isVerticallyVisible(dstElRect, newRect)) {
              writeCurve(
                makeBezierPath(getAnchor(midElRect, 'right'), getAnchor(dstElRect, 'left')),
                isActive,
              );
            }
          }
        }

        // 隐藏池中未使用的多余路径节点
        for (let i = usedCount; i < poolRef.current.length; i++) {
          poolRef.current[i].group.style.display = 'none';
        }
      }, [ensurePoolItem, stageRef, oldColBodyRef, midColRef, newColBodyRef]);

      const scheduleUpdate = useCallback(() => {
        if (rafRef.current !== null) return;
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          drawNow();
        });
      }, [drawNow]);

      useImperativeHandle(
        ref,
        () => ({
          scheduleUpdate,
        }),
        [scheduleUpdate],
      );

      // 响应数据或布局版本号变化
      useEffect(() => {
        scheduleUpdate();
      }, [scheduleUpdate, assets, activeAssetId, layoutVersion]);

      // 监听舞台尺寸变化、中栏滚动、窗口缩放
      useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;
        const ro = new ResizeObserver(() => scheduleUpdate());
        ro.observe(stage);
        const midEl = midColRef.current;
        const onEvent = () => scheduleUpdate();
        midEl?.addEventListener('scroll', onEvent, { passive: true });
        window.addEventListener('resize', onEvent);

        return () => {
          ro.disconnect();
          midEl?.removeEventListener('scroll', onEvent);
          window.removeEventListener('resize', onEvent);
          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
        };
      }, [stageRef, midColRef, scheduleUpdate]);

      return (
        <svg className="flow-svg" aria-hidden="true">
          <g ref={groupRef} />
        </svg>
      );
    },
  ),
);

EditorFlowOverlay.displayName = 'EditorFlowOverlay';
