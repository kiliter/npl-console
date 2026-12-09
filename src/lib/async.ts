/**
 * 主动让出浏览器主线程宏任务时间片，确保长循环与批量任务期间 UI / 停止按钮保持 60fps 响应。
 */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

/**
 * 有界并发异步映射：保持与输入列表严格一致的结果下标顺序。
 */
export async function mapWithConcurrency<T, R>(
  list: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(list.length);
  if (list.length === 0) return results;
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, Math.floor(concurrency) || 1), list.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface AsyncSemaphore {
  run<T>(fn: () => Promise<T> | T): Promise<T>;
}

/**
 * 轻量级异步信号量：用于限制高并发网络流水线中同时占用主线程重度 CPU（如 RGBA 连通域像素稽核）的任务数。
 */
export function createAsyncSemaphore(maxPermits: number): AsyncSemaphore {
  const cap = Math.max(1, Math.floor(maxPermits) || 1);
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < cap) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      waiters.push(() => {
        active += 1;
        resolve();
      });
    });
  };

  const release = () => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) next();
  };

  return {
    async run<T>(fn: () => Promise<T> | T): Promise<T> {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
