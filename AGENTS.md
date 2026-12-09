# NPL Maintenance 桌面端工程规范与铁律（AGENTS.md）

本文件面向所有在本仓库协作开发的工程师与 AI Agent，固化已踩坑并验证过的性能、显示、业务、安全与发版红线。**任何新增功能或重构均不得违背以下铁律。**

---

## 0. 工程知识库（`.wiki/`）强制查阅与组件复用铁律

本仓库在 `.wiki/` 目录下维护了完整的组件资产与踩坑复盘知识库，**每次开发新功能、修改查询/PDF 逻辑或排查卡顿前必须先行查阅，并在解决新类型技术问题后及时补充沉淀**：

- [`.wiki/README.md`](./.wiki/README.md)：知识库总索引与开发前强制自检清单。
- [`.wiki/reusable-components.md`](./.wiki/reusable-components.md)：**全应用可复用组件、Hook 与 PDF 引擎分层选型目录**（全项目表格必须统一复用 `src/components/Table/AppDataTable.tsx` 保持表头吸顶固定；业务月份单月/跨月范围选择必须统一复用 `src/components/Query/MonthRangePicker.tsx`；批量队列与并发配置统一复用 `src/components/Batch/`；PDF 预览/缩放/压缩徽标统一复用 `src/components/Pdf/` 与 `BatchComparePane`；OBS 写门禁统一复用 `src/components/Modals/ObsWriteGuard.tsx`）。
- [`.wiki/performance-and-anti-jank.md`](./.wiki/performance-and-anti-jank.md)：**卡顿与慢速事故根因复盘**（单线程 `pdf.js` Worker 抢占与 `waitForPdfUiIdle` 让路、禁止 PDF 合成后二次 `analyzePdfDocument`、禁止主线程同步 `toDataURL('image/png')` + Base64 往返编解码、禁止 JSX 内联匿名函数击穿 `React.memo`）。
- [`.wiki/domain-and-data-model.md`](./.wiki/domain-and-data-model.md)：**五表领域模型与业务规则**（`WO_INFO.sysAccept` 映射 `WO_PIC_INFO.picSeq`、`queryWorkExtraPictures` 附加图片排重、身份证四级漏斗稽核与 `WO_PIC_INFO` 无图时单侧仅改 PDF 自动放行标注规则）。

---

## 1. 项目概览与核心技术栈

- **定位**：无纸化维护中心桌面端（工单查询、单据 PDF 查阅/修补、双栏单据编辑器、批量自动修复、OBS 覆盖上传与审计日志）。
- **前端栈**：React 19 + TypeScript 5.8 + Vite 6 + Ant Design 6 + Tailwind CSS 4 + `pdfjs-dist` v5 + `pdf-lib`。
- **桌面端后端**：Tauri v2 + Rust (`edition = 2021`) + `reqwest` (`rustls-tls`) + `rusqlite` (`bundled`) + `tokio` + `image`/`flate2`。
- **核心目录**：
  - `src/lib/pdf/` & `src/lib/pdfEngine.ts`：PDF 渲染缓存、并发队列、页面分类、图片坐标检测、单页多区批量提取、合成扩页引擎。
  - `src/components/Table/`：全应用通用自适应高度吸顶数据表格 (`AppDataTable.tsx`)。
  - `src/components/Batch/`：批量处理队列/历史侧边卡片 (`BatchQueueSidebarCard.tsx`) 与页面级并发配置器 (`BatchConcurrencyControl.tsx`)。
  - `src/components/Pdf/`：通用 PDF 画布 (`PdfPageCanvas`)、缩略图导航条 (`PdfThumbnailRail`)、缩放控制条 (`PdfZoomControl`)、5 级压缩徽标 (`PdfOptimizeBadges`)、区域检视 Hook (`usePdfRegionInspector`)、容器尺寸与 Fit-Page 适配 Hook (`usePdfFitWidth.ts`)。
  - `src/components/Query/`：通用业务月份单月 / 跨月范围与快捷胶囊选择器 (`MonthRangePicker.tsx`)。
  - `src/components/Modals/ObsWriteGuard.tsx`：OBS 生产写操作高危标题头 (`ObsModalTitleBadge`) 与禁止粘贴口令输入框 (`AntiPastePhraseInput`)。
  - `src/pages/WorkQuery/`：工单查询与单据 PDF 查阅/局部补传（含图片信息与 `picSeq=sysAccept` 附加图片信息）。
  - `src/pages/PdfEditor/`：老单/新单双栏对比修补编辑器。
  - `src/pages/BatchRepair/`：批量自动修复工作台（及通用单栏对比预览 `BatchComparePane`）。
  - `src/pages/BatchCertPhoto/`：批量修复证件照工作台（四级漏斗身份证识别与方框 `□` / 问号 `?` 稽核）。
  - `src/lib/platform.ts`：macOS / Windows 双端平台兼容封装（快捷键、文件名清洗、剪贴板）。
  - `src-tauri/`：Tauri IPC 命令、OBS/业务接口通信、5 级 PDF 压缩、本地备份与 SQLite 审计。

---

## 2. PDF 渲染与显示铁律

1. **默认 100% = Fit-Page（视窗内完整显示一页）**：
   - 全应用所有 PDF 预览（工单 PDF、双栏编辑器、批量修复预览）在默认 `100%` 缩放时，**必须完整显示一整页在当前视窗内、上下左右零截断且水平居中**；严禁默认按列宽放大导致页面高度被截断。
   - 统一使用 `src/components/Pdf` 导出的 `useContainerSize(ref, horizontalPaddingPx, verticalPaddingPx, watchDep)` + `computeFitPageScale(innerW, innerH, pageW, pageH, 0.3, 1.6)` 计算基线缩放倍率；`useContainerSize` 必须在 Keep-Alive 隐藏（`clientWidth <= 0 || clientHeight <= 0`）时忽略更新，并使用 `ResizeObserver + rAF` 防抖过滤 `< 2px` 抖动。
   - 双栏对比视图（`PdfEditorPage`）必须合并左右画布可用宽高计算统一 `sharedFitScale`，保证左右页像素级对齐；工具栏 100% 复位提示统一标注为「100%（完整一页）」。
2. **字节指纹必须 WeakMap 缓存**：
   - `computePdfBytesFingerprint(bytes)` 必须通过 `WeakMap<Uint8Array, string>` 缓存结果，严禁在 `PdfPageCanvas` / `PdfThumbnailItem` 等组件每次 React 渲染时重复全量扫描数 MB 的 `Uint8Array`。
3. **显存回收与 DPR 上限**：
   - 所有离屏临时 Canvas（缩略图、标题指纹、裁剪提取）使用完毕必须在 `finally` 块中立即置 `canvas.width = 0; canvas.height = 0` 释放位图显存，并在安全时调用 `page.cleanup()`。
   - 主画布 `PdfPageCanvas` 默认 `evictDistance = 5`（Fit-Page 紧凑预览场景传 `6`）、`rootMarginPx = 260`，离开保留区或卸载时立即取消任务并置 `canvas.width = 0; canvas.height = 0` 回收 GPU 纹理显存；主画布渲染 `dpr` 上限锁定为 `Math.min(window.devicePixelRatio || 1, 2)`。
4. **渲染有界并发队列**：
   - `src/lib/pdf/cache.ts` 中 `renderPdfPageToCanvas` 限制并发上限为 `2` 路并行，支持当前目标页 `priority = true` 插队，任务被取消时必须立即移除队列并释放并发槽位；`renderPdfPageThumbnail` 并发上限为 `1` 并遵循下方缩略图让路策略。
5. **长距离跨页直达 + 掠过页防抖取消（严禁跨页卡顿）**：
   - 任意跳页操作（缩略图点击、页码跳转、定位按钮）当跨页距离 `Math.abs(targetPage - currentPage) > 1` 或滚动跨度超过视口高度/宽度 `1.4` 倍时，主画布与缩略图条**必须使用 `behavior: 'auto'`（直接赋值 `scrollTop` / `scrollLeft`）瞬间直达**，严禁使用 `behavior: 'smooth'` 缓慢碾压中间页引爆全部中间页的 `IntersectionObserver` 与 Canvas 重绘。
   - 跳转时必须先更新 `activePageIndex` 为目标页，让 `PdfPageCanvas` 以 `0ms` + `priority = true` 立即渲染目标页。
   - 非当前活跃页（快速滚过的中间页）进入渲染区后延迟 `90ms` 再启动光栅化；一旦在 `90ms` 内离开渲染区或 `inRenderZone` 变为 `false`，必须立即清理定时器并调用 `cancelCanvasRenderTask(canvas)` 中止无效渲染，实现 **0 无效光栅化**。
6. **垂直滚动零卡顿与 WKWebView 合成铁律**：
   - **禁止在途渲染取消震荡**：`PdfPageCanvas` 必须追踪 `inFlightRenderKeyRef`；同一 `renderKey` 在途渲染期间，**严禁因 `isActivePage` 翻转取消并重启光栅化**（仅当仍处于 `90ms` 延迟定时器尚未启动且变为活跃页时，才取消定时器并立即 `0ms` 优先启动；仅在 `shouldRender=false`、`renderKey` 变更或组件卸载时才调用 `cancelCanvasRenderTask`）。
   - **合理显存保留窗口与零抖动加载态**：`evictDistance` 默认调整为 `5`（Fit-Page 场景推荐 `6`），平衡显存占用与上下回滚流畅度；`<Spin>` 遮罩须延迟 `180ms` 后再显示，避免快速渲染触发无谓的 DOM 挂载抖动。
   - **严禁 `scroll` 热路径同步回流与同步写联动容器**：严禁在 `scroll` 事件回调中循环调用 `getBoundingClientRect()` 或同步改写缩略图条 `scrollLeft`/`scrollTop`；必须缓存每页 `(top, height)` 偏移数组（仅在页面列表/缩放/容器尺寸变化时重建）并在同一 `rAF` 内二分定位当前页 + 60fps 同步缩略图条（并与用户拖动缩略图互斥防回环）。
   - **单页 `React.memo` 隔离 + 严禁顶层 Hover State**：多页 PDF 列表必须将单页拆为独立的 `React.memo` 组件（通过自定义比较函数确保翻页时仅旧活跃页、新活跃页及跨越 `evictDistance` 边界的页面更新）；严禁在列表顶层维护单页/热区 hover state（统一使用纯 CSS `:hover`），并在滚动期间通过直接操作容器 DOM class（零 React 重渲染）临时关闭热区 `pointer-events`。
   - **WKWebView 合成开销控制**：每页容器必须声明 `contain: layout style` 并采用轻量阴影（避免十余页多层大半径高斯模糊阴影在 macOS WKWebView 滚动时反复重算合成层）。
7. **缩略图队列让路与缓存策略**：
   - 缩略图渲染并发上限为 `1`，当主画布有在途/排队任务或用户正在滚动（`setPdfScrollBusy`）时必须暂停派发新缩略图任务，避免抢占单线程 `pdf.js` Worker 与主线程 `toDataURL` 掉帧；
   - PDF 文档缓存上限 `10`、缩略图缓存上限 `240`；`PdfThumbnailItem` 初始不可见，完全由 `IntersectionObserver` 按需加载。
8. **缩略图条 60fps 零回流同步**：
   - 联动缩略图条必须合并在每帧 `rAF` 同步（严禁 `80ms` 等低频阶梯节流造成肉眼掉帧），且 `PdfThumbnailRail.setScrollRatio` 必须缓存 `maxScroll` 避免每帧强制回流。
9. **空白 Canvas 零尺寸、微小缩放容差与切单同步页码**：
   - `PdfPageCanvas` 必须以 `<canvas width={0} height={0}>` 初始化，杜绝未渲染页白占默认 300×150 位图显存；
   - 同页 `<1.5%` 相对缩放抖动直接复用现有位图不重绘；`activePageIndex` 有效范围内绝不因 Keep-Alive `keepObserver` 误逐出；
   - 切换订单/文档必须同步派生初始页码（与订单身份绑定），彻底杜绝首帧沿用旧页码触发错页抢跑渲染与二次重绘。
10. **PDF 静态解码资产完整打包与配置铁律**：
    - `pdfjs-dist` 所需静态解码资产（CMap / 标准字体 / WASM / ICC）必须由 `vite.config.ts` 完整映射到 dev 中间件并打包拷贝至 `dist/pdfjs/{cmaps,standard_fonts,wasm,iccs}`；
    - `pdfjsLib.getDocument` 必须同时配置 `cMapUrl`、`standardFontDataUrl`、`wasmUrl`、`iccUrl`，严禁缺失 `wasmUrl` 导致 JPEG 2000（`JPXDecode`）/ JBIG2 图片解码初始化失败而渲染全白。

---

## 3. 主线程性能与内存红线

1. **同页多图提取必须一页一次光栅化**：
   - 同一页需要裁切多张图片时，**必须调用 `extractPageRegionsAsPng(bytes, pageNumber, rects, options)`**——单页仅调用一次 `pdf.js` 渲染整页离屏 Canvas，再遍历 `rects` 通过 `drawImage` 裁出子图，且仅当 `removeWhiteBg === true` 时对裁出的小区域像素执行白底透明处理。严禁循环对同一页反复调用高倍率单区渲染。
2. **去重遵循两阶段提取（先轻指纹，后按需高清去背）**：
   - 批量修复去重阶段先按页预筛选存在候选图的页面，统一以低倍率无去背参数（如 `{ scale: 0.9, removeWhiteBg: false }`）调用 `extractPageRegionsAsPng` 计算内容 MD5 完成去重；
   - 仅对去重后最终确定需要补入目标单的少量图片，再按页批量调用高倍率去背提取（`{ scale: 2.0, removeWhiteBg: true }`）。
3. **大文档与多单循环必须周期性让出主线程**：
   - `analyzePdfDocument` 遍历多页时以 `2` 页为批次，每处理 2 页主动 `await new Promise((r) => setTimeout(r, 0))` 让出主线程，避免分析 18 页大 PDF 时冻结 UI；
   - 批量修复多单流水线限制下载/解码并发数（`<= 2`），并在单据分析、每页指纹提取、合成压缩前后周期性让出主线程，保证队列交互与停止按钮 60fps 响应。
4. **禁止在 React State 冗余持有大 Base64 副本**：
   - 同一张图片或 PDF 严禁在 React state 中同时保存 `Uint8Array` + `dataUrl` + 纯 `base64` 三份大对象副本；纯 Base64 按需从 `dataUrl` 切片派生，避免多单批量处理触发 WebView 内存暴涨。
5. **后台批量 `pdf.js` 任务轻量化、前台让路与 `React.memo` 稳定引用铁律**：
   - 仅需定位签字页的场景必须使用轻量 `analyzePdfForCertPhoto`（零标题带光栅化、仅对签字页解析 `OperatorList`）并调用 `waitForPdfUiIdle()` 为前台滚动与主画布渲染让路；PDF 合成压缩后直接原地派生页面元数据，**严禁对合成后字节做第二次整本 `analyzePdfDocument`**；
   - 像素稽核场景必须使用 `extractPageRegionsRawAndPreview`（局部包围盒直取 `ImageData` + 异步 `toBlob`）与 `createImageBitmap(Blob)` 后台解码，严禁 `Canvas → 同步 PNG toDataURL → Base64 → Image 解码` 往返阻塞主线程；
   - 传给 `React.memo` 预览面板与侧边栏的所有回调必须通过 `useCallback` 保持引用稳定，严禁在 JSX 中书写内联箭头函数导致后台队列进度刷新击穿右侧 PDF 预览面板。

---

## 4. 单据修复与扩页业务铁律

1. **近 6 个月按 `caseNo` 分新老**：
   - 批量修复查询近 6 个月关联工单，严格按 `caseNo` 排序区分目标新单与历史老单，以历史老单作为补图来源。
2. **去受理页 + 归一化去重**：
   - 页面类型为业务受理单（`acceptance`）的页面严禁参与补图提取与覆盖；
   - 候选补图必须与目标单已有图片及已选候选图按归一化内容指纹（MD5 / Base64）严格去重，防止重复补图。
3. **签字页满 4 图扩页铁律（严禁套用外部空白模板）**：
   - 当目标单末页签字页的 4 个证件槽位已满需要扩页时，**必须复制目标单自身的末页签字页**，并**仅清空其图片展示区 `{ x: 0.08, y: 0.168, w: 0.90, h: 0.622 }`**（保留目标单原有页眉、业务信息与签字区域样式），**严禁直接套用外部空白模板文件**。
4. **单栏直出预览 + 按需聚焦问题页 + 补图溯源**：
   - 批量修复详情预览采用单栏直出修复后 PDF，并在补入图片上支持点击溯源查看来源老单号、来源页码与高清细节；
   - 仅涉及签字问题页核对的场景（如 `BatchCertPhoto`）右侧预览仅渲染命中的问题页（隐藏前序冗余协议/受理页与单页缩略图轨，保留真实页码标注如 `P18 / 18`），同时底层合成、导出与上传字节必须 100% 保留整份单据全部原始页面。

---

## 5. OBS 覆盖上传与压缩安全铁律

1. **强制 5 级压缩 + 页数完整性校验**：
   - 所有 OBS 覆盖上传的修复后 PDF 必须先经 Rust 内置 5 级压缩引擎优化，确保体积满足 `2 MiB` 限额（规避网关 `413` 拒收），并在压缩前后强制校验 PDF 页数一致，严禁丢页或静默降级上传超限文件。
2. **写操作门禁与本地备份零吞错**：
   - OBS 覆盖上传必须经过环境提示、目标核对、原始文件本地备份与手动输入确认口令（禁止粘贴口令）。
   - **Tauri 桌面端严禁吞掉本地备份异常**：本地备份失败时必须直接阻断覆盖上传并向用户明确报错，确保线上原件可回滚。

---

## 6. Win/Mac 双端兼容与 CI 发版门禁

1. **前端跨平台统一收口（`src/lib/platform.ts`）**：
   - 修饰键展示（`⌘` vs `Ctrl+`）统一通过 `modShortcut` / `IS_MAC`；
   - 导出与备份默认文件名统一通过 `sanitizeFileName` 清洗（处理 Windows 非法字符、尾随空格/点、保留设备名 `CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9` 与长度截断）；
   - 剪贴板写入统一通过 `copyTextToClipboard`（自带 `execCommand('copy')` 兜底，兼容 WebView2 / WKWebView）。
2. **Rust 后端路径净化与异步隔离**：
   - 所有由前端传入的本地路径/文件名参数必须在 Rust 侧严格净化，杜绝路径穿越与 Windows 非法路径；
   - PDF 压缩、图像处理、SQLite 读写与大文件落盘等阻塞操作必须放入 `tokio::task::spawn_blocking`，严禁阻塞 Tokio 异步工作线程。
3. **CI 与发版硬门禁（合入/发版前必须全绿）**：
   - 前端类型与构建检查：
     ```bash
     npx tsc --noEmit
     npm run build
     ```
   - Rust 单元测试与严格 Lint（在 `src-tauri/` 目录执行）：
     ```bash
     cargo test --locked
     cargo clippy --all-targets -- -D warnings
     ```
