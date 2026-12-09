# 卡顿与识别慢速根因复盘及防卡顿架构

本专题记录桌面端在 PDF 预览、滚动与批量后台处理中反复验证过的**真实卡顿/慢速根因**及固化架构方案。新增任何涉及 PDF、Canvas 图像处理或长列表队列的功能前必须逐条对照。

---

## 事故复盘一：批量后台识别慢 + 右侧 PDF 预览滑动/切单明显卡顿

### 1. 现象
批量扫描识别几十笔订单证件照时，单笔识别耗时偏长；同时在右侧查看、滚动或切换已识别订单的 PDF 预览时出现肉眼可见的掉帧与响应迟滞。

### 2. 四大根因剖析

1. **单线程 `pdf.js` Worker 饥饿抢占 + 整本 PDF 重复全量重解析（最核心根因）**
   - 整个前端共享唯一一个 `pdf.js` Web Worker。
   - 旧代码对每笔订单调用了 **2 次** `analyzePdfDocument`：
     - 合成前第 1 次：对 10~18 页 PDF 的每一页解析 `OperatorList`，并对十几页无大号标题文本的协议页逐一执行 `matchTitleBandImageOnPage`（渲染 `1500px` 宽离屏 Canvas 计算标题指纹），但业务其实只需要找末页的**签字页**（纯文本即可判定）；
     - 合成压缩后第 2 次：又对 `optimized.bytes` 整本 18 页重新跑了一遍 `analyzePdfDocument`（替换单张图片根本不改变页数、页宽高和页面类型，100% 属于无用功）。
   - 单笔订单触发 25~35 次 `pdf.js` Worker 重任务，导致右侧 `PdfPageCanvas` 与 `PdfThumbnailRail` 的页面渲染请求被死死堵在 Worker 队列末尾。

2. **主线程同步 PNG 编解码 + 大 Base64 字符串往返风暴**
   - 旧代码从签字页裁切槽位图时先渲染整张 A4（`scale: 2.2` 近 `9.7MB` 像素），再在主线程同步调用 `cropCanvas.toDataURL('image/png')`（同步 PNG 压缩 + Base64 编码，阻塞主线程 50~120ms），随后稽核函数又调用 `bytesToDataUrl` → `new Image()` 二次解码 → 再画到新 Canvas `getImageData`，同一张小图经历“渲染 → PNG 编码 → Base64 → 解码 → 再取像素”的无意义往返。
   - 同时 4 个槽位均缓存未压缩高清 PNG（单单槽位缓存达 `1.5~2MB`），拉高 WebView GC 压力。

3. **父组件内联匿名函数击穿 `React.memo`**
   - 右侧 `CertBatchDetailPanel` 与左侧 `CertBatchSidebar` 虽然使用了 `React.memo`，但父组件 `BatchCertPhotoPage` 传入了 `onPickFolder={() => void handlePickFolder()}`、`onExportSingleRepaired={(o) => ...}`、`onSwitchToHistory={() => ...}` 等内联箭头函数。
   - 每次后台队列完成一笔订单调用 `setOrders(...)`，所有内联函数引用全部改变，直接击穿 `React.memo`，迫使右侧正在预览的 18 页 PDF 面板跟随后台进度高频全树重渲染。

4. **多单队列纯串行 & 单内请求串行等待**
   - 单内先等本地 JPG 解码完才发 `queryWorks`，又等大体积 PDF 下载完才去发 `picSeq` 附加图片查询；外层队列 `concurrency = 1` 纯串行，网络 I/O 与本地 CPU 计算完全没有流水线重叠。

### 3. 已落地的标准根治方案

| 维度 | 根治措施 | 代码落点 |
| --- | --- | --- |
| **砍掉 90% `pdf.js` 无效负载** | 新增 `analyzePdfForCertPhoto`（0 标题带光栅化，仅对 `signature` 页调 `detectPageImages`）；合成后直接从原 `pages` 原地更新槽位矩形派生 `repairedPages`，**彻底废除合成后第 2 次 `analyzePdfDocument`**。 | `src/lib/pdf/pageKind.ts`<br/>`src/pages/BatchCertPhoto/certBatchHelpers.ts` |
| **前台交互优先让路** | `cache.ts` 暴露 `waitForPdfUiIdle()`：一旦检测到主画布有在途/排队渲染任务或用户正在滚动右侧 PDF（`busyScrollSources.size > 0`），后台批量 `pdf.js` 任务自动短暂停顿让出 Worker 与帧预算。 | `src/lib/pdf/cache.ts` |
| **零往返内存直稽核 + 后台硬件解码** | 新增 `extractPageRegionsRawAndPreview`：只光栅化候选槽位最小联合包围盒（少渲染 60%+ 面积），直接 `getImageData` 内存直传 `auditIdCardRgba`；缩略预览改用异步 `canvas.toBlob('image/jpeg', 0.85)`；独立图片字节优先走 `createImageBitmap(Blob)` 在浏览器 C++ 后台线程解码，消灭主线程大 Base64 拼接。 | `src/lib/pdf/cache.ts`<br/>`src/pages/BatchCertPhoto/idCardDefectAuditor.ts` |
| **100% 锁死 `React.memo` 边界** | 父页面所有传给子面板/弹窗的回调一律通过 `useCallback` 固定引用，严禁 JSX 内联箭头函数，确保后台更新其他订单时右侧当前预览面板 **0 次 React 重渲染**。 | `src/pages/BatchCertPhoto/BatchCertPhotoPage.tsx` |
| **请求全并行 + 有界并发流水线** | 单内“本地 JPG 硬件解码 + `queryWorks`”并行、“下载 PDF + 双路 `WO_PIC_INFO` 查询”并行；外层采用 `BatchConcurrencyControl` 有界并发 + `PIXEL_AUDIT_SEMAPHORE` 像素稽核限流重叠网络与 CPU。 | `src/pages/BatchCertPhoto/certBatchHelpers.ts`<br/>`src/pages/BatchCertPhoto/BatchCertPhotoPage.tsx` |

---

## 事故复盘二：多页大 PDF 垂直滚动、跨页跳转与缩放卡顿（长期红线）

1. **禁止在途渲染取消震荡**：`PdfPageCanvas` 追踪 `inFlightRenderKeyRef`，同一 `renderKey` 光栅化期间绝不因 `isActivePage` 切换而中途取消重启。
2. **跨页 `> 1` 页强制瞬间 `auto` 直达**：缩略图跳页或定位按钮跨页超过 1 页时，严禁 `behavior: 'smooth'` 扫过中间十几页引爆连环光栅化；必须先设 `activePageIndex` 再直接写 `scrollTop`。
3. **滚动热路径零同步回流**：严禁在 `onScroll` 中循环 `getBoundingClientRect()` 或同步写联动滚动条；统一由 `usePdfSyncScroll` / `useWorkPdfSyncScroll` / `useSyncScroll` 缓存每页 `(top, height)` 并在同一 `rAF` 二分定位 + 60fps 同步缩略图条与跨栏视口。
4. **纯 CSS 热区 `:hover` + 滚动期屏蔽 `pointer-events`**：严禁在列表顶层维护单页/图片 hover state；滚动期间直接在容器 DOM 挂 `.batch-pdf-scrolling` / `.pdf-pane-scrolling` 关闭热区 `pointer-events`，停止滚动后恢复。
5. **WKWebView 合成层减负与显存即时归零**：每页声明 `contain: layout style` 并避免多层大半径高斯模糊阴影；所有离屏临时 Canvas 用完必须在 `finally` 置 `canvas.width = 0; canvas.height = 0`，`computePdfBytesFingerprint` 必须走 `WeakMap` 缓存。

---

## 事故复盘三：全量代码审查固化的跨栈性能与内存红线

1. **大文件 IPC 严禁 JSON + Base64 往返**：OBS PDF/图片下载、本地证件照读取、Rust 5 级 PDF 压缩统一走 `tauri::ipc::Response` 二进制帧（`download_obs_file_raw` / `read_cert_photo_file_raw` / `optimize_pdf_raw`），消除 33% Base64 体积膨胀与双端同步编解码峰值内存。
2. **严禁全仓任何合成后二次 `analyzePdfDocument`**：不仅 `BatchCertPhoto`，`BatchRepair`（`deriveSynthesizedPages`）与 `PdfEditor`（`applyPageOpsToAnalyzedPages`）在增删复制页或合成补图后均直接原地变换页面元数据，并复用 Rust 页树 `pageCount` 校验压缩完整性。
3. **长队列内存有界与 SQLite 摘要按需加载**：
   - `api_logs` 列表仅拉取截断后的轻量摘要（`listApiLogSummaries`），点选记录时再按 `id` 拉取单条完整报文（`getApiLogDetail`）；
   - `BatchRepair` 已上传结单后立即清空 `target.bytes`、`repairedBytes` 与 `items[].pngBytes/dataUrl`；`BatchCertPhoto` 队列 `> 80` 单时对称卸载非选中 `ok` 正常单的大字节，点选时按需无感重读、切走后自动重新卸载，切换全量替换模式时通过序列号防竞态覆盖；
   - `Blob` `ObjectURL` 必须在 `useEffect` 内创建与 `revokeObjectURL`，严禁在 `useMemo` 渲染期调用 `URL.createObjectURL` 造成 `<React.StrictMode>` 内存泄漏。
4. **Rust 数据库与连接池隔离**：`AppState` 内部持有复用单一配置好 WAL / `busy_timeout` 的 SQLite `Database` 连接（配合 `spawn_blocking`）及进程级 `reqwest::Client` TCP/TLS 连接池，鉴权配置内存缓存按修订号自动失效；PDF 5 级压缩（L0~L4）共享单次无损基线与解码图像缓存，有损缩放使用 `Triangle` 采样滤波兼顾文字锐度与吞吐。

---

## 架构演进四：macOS 120Hz ProMotion GPU 极致丝滑编辑器架构

针对 macOS Apple Silicon 统一内存（UMA）与 120Hz ProMotion 触控板滑动场景，在 **100% 保持非 macOS / Windows 既有 2D 路径零退化** 的前提下，落地四层全链路 GPU 硬件加速与零回流架构：

| 架构分层 | 核心机制与铁律约束 | 代码落点 |
| --- | --- | --- |
| **1. 双路 `OffscreenCanvas` Worker 零拷贝 `IOSurface` 常驻** | • `canUseMacOffscreenGpu()` 严格校验 `IS_MAC` + `Worker` + `OffscreenCanvas` + `createImageBitmap` + `'bitmaprenderer'`，不满足时 100% 走原 2D `renderPdfPageToCanvas`。<br/>• 常驻 2 个模块 Worker 按文档 `fingerprint` 固定绑定槽位（编辑器左栏老单与右栏新单真双核并行），每个 Worker 内置 6-LRU `PDFDocumentProxy` 缓存（首次 Transferable 传字节，后续翻页/缩放零字节拷贝，`NEED_BYTES` 自动补发，`clearPdfDocumentCache` 联动广播销毁）；Worker 内静态挂载 `pdf.worker.min.mjs` `LoopbackPort`（`__nplMacWorker` 隔离）并注入无 DOM 的 `OffscreenCanvasFactory` / `WorkerFilterFactory` / `WorkerBinaryDataFactory` 与完整 `/pdfjs/{cmaps,standard_fonts,wasm,iccs}/` 静态解码路径。<br/>• 三级优先级（`0=activeHigh`、`1=residentLow(0.85x)`、`2=residentUpgrade(2x)`）与 `promoteToActiveHigh` 原地提权；`<= 32` 页开启 **UMA 全本常驻**（关闭滚动驱逐、离屏 `40 + pageIndex * 12 ms` 错峰铺底图消灭白板、空闲期静默升格 2x Retina，缩放期保持旧 `ImageBitmap` 120fps CSS 硬件缩放），`> 32` 页自动保留 `evictDistance` 窗口驱逐。<br/>• **显存与上下文隔离红线**：`<canvas key={useGpuCanvas ? 'gpu-bitmap' : 'cpu-2d'}>` 物理隔离 `'bitmaprenderer'` 与 `'2d'`（单页 Worker 异常无缝重建 2D 画布兜底）；取消/过期/卸载/切单必须在 Worker、调度池、组件三层闭环执行 `bitmap.close()` 或 `transferFromImageBitmap(null)` 释放 Metal `IOSurface`。 | `src/lib/pdf/macRenderWorker.ts`<br/>`src/lib/pdf/macOffscreenPool.ts`<br/>`src/lib/pdf/cache.ts`<br/>`src/components/Pdf/PdfPageCanvas.tsx` |
| **2. 4 条原生进度条同帧 `0% ~ 100%` 双向齿轮同步 + 滚动期 0 次 React `setState`** | • **保留 4 条独立原生滚动进度条（严禁合并单滚动宿主）**：左主画布、右主画布、左上缩略图条、右上缩略图条均保持独立原生 `overflow: auto` 滚动容器与 `0% ~ 100%` 比例双向同步，确保老单（如 18 页）与新单（如 6 页）页数不等时按比例同步推进并同时到底比对末页签字页（单容器合并会吞掉左栏纵向滚动条并退化为死板等像素滚动，且 `overflow-x: auto; overflow-y: visible` 会被 CSS 规范强制转为 `auto` 引发嵌套滚动冲突）。<br/>• **同帧零回流跨栏写入 + 精确目标像素去回声（0 帧延迟、0 盲锁死锁）**：缓存各容器 `maxScrollY / maxScrollX`（仅缓存 `> 0` 有效值，`<= 0` 或越界/抵达 `99.9%` 边界时实时重测，**彻底杜绝首次挂载/隐藏态 `cachedMaxScroll === 0` 永久短路死锁**），在主动侧 `onScroll` **同一帧内**直接换算 `ratioY / ratioX` 并同步写入从动主画布与左右 `thumbRail.setScrollRatio(ratioY)`；废除 `120ms` 时间盲锁，改用 `CanvasEchoGuard` 单次消费浏览器量化后的期望像素落点（误差 `<= 2px` 视为程序回声忽略，`> 2px` 判定为用户直接拖动原生滚动条滑块 **0ms 立即放行反向同步**）。<br/>• **连续滚动期 0 次 React 重渲染 + 全链路 DOM 实时反馈**：滑动期间冻结 `setOldPage / setNewPage`，在合并 `rAF` 二分跨页后 O(1) 更新栏头页码单 TextNode `nodeValue`、单页 `.is-current-page` class 及缩略图 `setActivePageDom`（`.pdf-thumb-item.is-active` 高亮框），停滚（`120ms` 或 `scrollend`）一次性落盘 React state；滚动期 `.pdf-pane-scrolling` 对未选中密集虚线热区设 `opacity: 0; pointer-events: none` 并配合 `.editor-page-item > .a4-paper` 合成层隔离减轻 WebKit Tile Grid 重绘。 | `src/pages/PdfEditor/useSyncScroll.ts`<br/>`src/pages/PdfEditor/PdfEditorPage.tsx`<br/>`src/pages/PdfEditor/EditorSourcePane.tsx`<br/>`src/pages/PdfEditor/EditorTargetPane.tsx`<br/>`src/pages/PdfEditor/EditorSourcePageItem.tsx`<br/>`src/pages/PdfEditor/EditorTargetPageItem.tsx`<br/>`src/components/Pdf/PdfThumbnailRail.tsx`<br/>`src/components/Pdf/PdfThumbnailItem.tsx`<br/>`src/styles/components.css` |
| **3. 流光连线滚动帧 `O(K)` 纯标量算术零回流引擎** | • 彻底拆分为低频几何快照 `rebuildGeometryCache()`（仅在 `assets` / `layoutVersion` / `ResizeObserver` / 锚点 `MutationObserver` 变更时测量一次静态基准坐标、向上识别 `[data-unified-scroll-host]` 真实可视裁剪交集及去重滚动祖先链 `scrollChain`）与 120Hz 滚动帧 `drawFromScrollScalars()`。<br/>• 滚动帧 `rAF` 严格执行 **0 次 `querySelectorAll`、0 次 `getBoundingClientRect()`、0 次 React `setState`**，仅读取 2~4 个去重滚动宿主的 `scrollLeft / scrollTop` 写入 `Float64Array`，纯加减法更新贝塞尔曲线并对复用 SVG `<path>` 节点池做差量脏写。 | `src/pages/PdfEditor/EditorFlowOverlay.tsx` |
| **4. WebGL2 Fragment Shader 零显存回读去白底** | • `IS_MAC` 且支持 WebGL2 时使用惰性单例离屏上下文（严格配置 `premultipliedAlpha: false`、`UNPACK_PREMULTIPLY_ALPHA_WEBGL = false`、关闭 `BLEND`），Fragment Shader 以 `floor(x + 0.5)` 100% 像素级对齐 CPU `applyWhiteBgRemoval` 阈值与柔和边缘衰减算法，防止文字/红章半透明边缘发黑发灰。<br/>• 直接将裁剪 Canvas / `ImageBitmap` 上传为纹理 GPU→GPU 渲染写回目标画布，省去 `getImageData` 百万像素同步显存回读；`finally` 立即 `deleteTexture` 并收缩超限离屏帧缓冲至 `64×64`（16KB），遇到 `webglcontextlost` 或非 macOS 环境 100% 无损回退 CPU。 | `src/lib/pdf/gpuWhiteBg.ts`<br/>`src/lib/pdf/utils.ts`<br/>`src/lib/pdf/imageDetect.ts` |
