import { appendDebugLogs } from './ipc';

export interface PerfLogEntry {
  ts: string;
  t: number;
  cat: string;
  evt: string;
  data?: Record<string, unknown>;
}

const STORAGE_KEY = 'npl_perf_debug_log_enabled';
const MAX_QUEUE_SIZE = 2000;
const FLUSH_INTERVAL_MS = 1500;
const MAX_FRAME_SAMPLES = 10000;
const JANK_FRAME_THRESHOLD_MS = 40;

type EnabledListener = (enabled: boolean) => void;

interface FrameScopeState {
  startTime: number;
  lastTick: number;
  dts: number[];
  maxFrameMs: number;
  framesOver20ms: number;
  framesOver34ms: number;
  framesOver50ms: number;
}

function nowPerfMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function readPersistedEnabled(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

function writePersistedEnabled(next: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // 忽略无痕模式或受限环境下的 localStorage 写入异常
  }
}

let enabled = readPersistedEnabled();
const listeners = new Set<EnabledListener>();
const queue: PerfLogEntry[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let inFlightFlush: Promise<void> | null = null;
let longTaskObserver: PerformanceObserver | null = null;
let lifecycleBound = false;

const activeFrameScopes = new Map<string, FrameScopeState>();
let frameRafId: number | null = null;

function pushEntry(cat: string, evt: string, data?: Record<string, unknown>): void {
  const entry: PerfLogEntry =
    data !== undefined
      ? {
          ts: new Date().toISOString(),
          t: round2(nowPerfMs()),
          cat,
          evt,
          data,
        }
      : {
          ts: new Date().toISOString(),
          t: round2(nowPerfMs()),
          cat,
          evt,
        };

  if (queue.length >= MAX_QUEUE_SIZE) {
    queue.splice(0, queue.length - MAX_QUEUE_SIZE + 1);
  }
  queue.push(entry);
}

function collectRuntimeContext(): Record<string, unknown> {
  const ctx: Record<string, unknown> = {};
  if (typeof navigator !== 'undefined') {
    ctx.ua = navigator.userAgent;
    ctx.platform = navigator.platform;
  }
  if (typeof window !== 'undefined') {
    ctx.dpr = window.devicePixelRatio || 1;
    ctx.viewportWidth = window.innerWidth;
    ctx.viewportHeight = window.innerHeight;
  }
  return ctx;
}

function handleVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    void flushPerfLogs();
  }
}

function handleBeforeUnload(): void {
  void flushPerfLogs();
}

function startLongTaskObserver(): void {
  if (longTaskObserver || typeof PerformanceObserver === 'undefined') return;
  try {
    const supported = (
      PerformanceObserver as unknown as { supportedEntryTypes?: readonly string[] }
    ).supportedEntryTypes;
    if (Array.isArray(supported) && !supported.includes('longtask')) {
      return;
    }
    const observer = new PerformanceObserver((list) => {
      if (!enabled) return;
      for (const entry of list.getEntries()) {
        pushEntry('longtask', 'longtask', {
          name: entry.name,
          startTimeMs: round2(entry.startTime),
          durationMs: round2(entry.duration),
        });
      }
    });
    observer.observe({ entryTypes: ['longtask'] });
    longTaskObserver = observer;
  } catch {
    // WKWebView 等环境不支持 longtask 时静默跳过
    longTaskObserver = null;
  }
}

function stopLongTaskObserver(): void {
  if (!longTaskObserver) return;
  try {
    longTaskObserver.disconnect();
  } catch {
    // 忽略断开异常
  }
  longTaskObserver = null;
}

function attachRuntimeHooks(): void {
  if (flushTimer === null) {
    flushTimer = setInterval(() => {
      if (queue.length > 0) {
        void flushPerfLogs();
      }
    }, FLUSH_INTERVAL_MS);
  }
  if (!lifecycleBound && typeof window !== 'undefined') {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    window.addEventListener('beforeunload', handleBeforeUnload);
    lifecycleBound = true;
  }
  startLongTaskObserver();
}

function detachRuntimeHooks(): void {
  if (flushTimer !== null) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  if (lifecycleBound && typeof window !== 'undefined') {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    window.removeEventListener('beforeunload', handleBeforeUnload);
    lifecycleBound = false;
  }
  stopLongTaskObserver();
  stopAllFrameMonitors(false);
}

function recordFrameDelta(scope: string, state: FrameScopeState, dt: number): void {
  if (state.dts.length < MAX_FRAME_SAMPLES) {
    state.dts.push(dt);
  }
  if (dt > state.maxFrameMs) {
    state.maxFrameMs = dt;
  }
  if (dt > 20) state.framesOver20ms += 1;
  if (dt > 34) state.framesOver34ms += 1;
  if (dt > 50) state.framesOver50ms += 1;

  if (dt >= JANK_FRAME_THRESHOLD_MS) {
    pushEntry('frame', 'jank_frame', {
      scope,
      dtMs: round2(dt),
    });
  }
}

function onFrameTick(now: number): void {
  frameRafId = null;
  if (!enabled || activeFrameScopes.size === 0) {
    return;
  }

  for (const [scope, state] of activeFrameScopes) {
    if (state.lastTick > 0) {
      const dt = now - state.lastTick;
      if (dt >= 0) {
        recordFrameDelta(scope, state, dt);
      }
    } else {
      const firstDelay = now - state.startTime;
      if (firstDelay >= JANK_FRAME_THRESHOLD_MS) {
        recordFrameDelta(scope, state, firstDelay);
      }
    }
    state.lastTick = now;
  }

  if (enabled && activeFrameScopes.size > 0 && typeof requestAnimationFrame === 'function') {
    frameRafId = requestAnimationFrame(onFrameTick);
  }
}

function emitFrameSummary(scope: string, state: FrameScopeState): void {
  const durationMs = round2(Math.max(0, nowPerfMs() - state.startTime));
  const frames = state.dts.length;
  let totalDt = 0;
  for (let i = 0; i < frames; i += 1) {
    totalDt += state.dts[i];
  }
  const avgFps = frames > 0 && totalDt > 0 ? round1((frames * 1000) / totalDt) : 0;

  let p95FrameMs = 0;
  if (frames > 0) {
    const sorted = state.dts.slice().sort((a, b) => a - b);
    const p95Index = Math.min(frames - 1, Math.max(0, Math.ceil(frames * 0.95) - 1));
    p95FrameMs = round2(sorted[p95Index]);
  }

  pushEntry('frame', 'scroll_burst_summary', {
    scope,
    durationMs,
    frames,
    avgFps,
    maxFrameMs: round2(state.maxFrameMs),
    p95FrameMs,
    framesOver20ms: state.framesOver20ms,
    framesOver34ms: state.framesOver34ms,
    framesOver50ms: state.framesOver50ms,
  });
}

function stopAllFrameMonitors(emitSummaries: boolean): void {
  if (frameRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameRafId);
    frameRafId = null;
  }
  if (emitSummaries) {
    for (const [scope, state] of activeFrameScopes) {
      emitFrameSummary(scope, state);
    }
  }
  activeFrameScopes.clear();
}

// 若启动时已持久化为开启状态，自动挂载采集钩子并记录一次会话启动事件
if (enabled) {
  attachRuntimeHooks();
  pushEntry('system', 'debug_log_enabled', {
    ...collectRuntimeContext(),
    restoredOnBoot: true,
  });
}

export function isPerfLogEnabled(): boolean {
  return enabled;
}

export function setPerfLogEnabled(next: boolean): void {
  const normalized = Boolean(next);
  if (normalized === enabled) return;

  writePersistedEnabled(normalized);

  if (normalized) {
    enabled = true;
    attachRuntimeHooks();
    pushEntry('system', 'debug_log_enabled', collectRuntimeContext());
    void flushPerfLogs();
  } else {
    stopAllFrameMonitors(true);
    pushEntry('system', 'debug_log_disabled', collectRuntimeContext());
    enabled = false;
    detachRuntimeHooks();
    void flushPerfLogs();
  }

  for (const cb of listeners) {
    try {
      cb(enabled);
    } catch {
      // 忽略单个订阅者异常，避免影响其他监听方
    }
  }
}

export function subscribePerfLogEnabled(cb: EnabledListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function perfLog(cat: string, evt: string, data?: Record<string, unknown>): void {
  if (!enabled) return;
  pushEntry(cat, evt, data);
}

export function perfLogFrameMonitorStart(scope: string): void {
  if (!enabled) return;
  if (!scope || activeFrameScopes.has(scope)) return;
  activeFrameScopes.set(scope, {
    startTime: nowPerfMs(),
    lastTick: 0,
    dts: [],
    maxFrameMs: 0,
    framesOver20ms: 0,
    framesOver34ms: 0,
    framesOver50ms: 0,
  });

  if (frameRafId === null && typeof requestAnimationFrame === 'function') {
    frameRafId = requestAnimationFrame(onFrameTick);
  }
}

export function perfLogFrameMonitorStop(scope: string): void {
  if (!enabled) return;
  const state = activeFrameScopes.get(scope);
  if (!state) return;

  activeFrameScopes.delete(scope);
  if (activeFrameScopes.size === 0 && frameRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameRafId);
    frameRafId = null;
  }
  emitFrameSummary(scope, state);
}

export async function flushPerfLogs(): Promise<void> {
  if (inFlightFlush) {
    await inFlightFlush;
    if (queue.length === 0) return;
  }

  if (queue.length === 0) return;

  const drain = async (): Promise<void> => {
    while (queue.length > 0) {
      const batch = queue.splice(0, queue.length);
      const lines: string[] = [];
      for (let i = 0; i < batch.length; i += 1) {
        try {
          lines.push(JSON.stringify(batch[i]));
        } catch {
          // 跳过含循环引用的异常条目，避免阻塞整批落盘
        }
      }
      if (lines.length === 0) continue;
      try {
        await appendDebugLogs(lines);
      } catch {
        // 落盘失败静默忽略，避免影响业务主路径
        break;
      }
    }
  };

  const task = drain().finally(() => {
    if (inFlightFlush === task) {
      inFlightFlush = null;
    }
  });
  inFlightFlush = task;
  await task;
}
