# 可复用组件、Hook 与引擎选型目录

开发新页面、侧边栏或弹窗时，**必须优先复用以下现成公共组件与底层工具**；若现有组件位于某个业务页内部但具备通用性，应先抽离至 `src/components/` 再多端共用，**严禁在业务模块中裸写未适配高度的 `<Table>` 或重复造轮子阉割基础能力**。

---

## 1. 数据表格、查询筛选与批量工作台组件

### 1.1 `AppDataTable`（全应用统一数据表格与吸顶滚动组件）
- **路径**：`src/components/Table/AppDataTable.tsx`
- **已接入模块**：五表数据查（`TableQueryPage`）、双中心日志（`LogFilesPage`）、业务补传（`ReuploadPage`）、接口报文监视器（`DockedInspector`）、工单查询历史（`WorkOrderSidebar`）、环境设置（`SettingsEnvTab`）、批量自动修复与批量修复证件照（`BatchQueueSidebarCard` / `BatchDetailPopovers` / `CertBatchDetailPanel` / `BatchUploadModal` / `CertBatchUploadModal`）。
- **核心能力**：
  - `flexFill`：自动撑满父级 `flex: 1; min-height: 0` 容器，通过 `ResizeObserver + rAF` 实时测量容器高度并精确扣除 `.ant-table-header` 与 `.ant-table-pagination` 外边距高度，动态注入 `scroll.y`（内置 Keep-Alive `wrapH <= 0` 尺寸保护），保证**表头 `<thead>` 永久吸顶固定、仅表体内部平滑滚动**，彻底杜绝外层 `overflow: auto` 导致表头滚丢、行内容被圆角裁切与内外双滚动条；
  - `density="compact" | "default"`：统一窄栏紧凑表格（侧边队列、底部监视器）与主工作区宽表字号及内边距；
  - 内置 `selectedRowKey` 行高亮、`emptyText` 空状态、`onRowClick` 与 `onRowContextMenu` 统一绑定。
- **红线**：全项目所有表格展示场景**一律使用 `<AppDataTable />`**，禁止裸用 Ant Design `<Table>` 包裹在 `overflow: auto` 容器中；含 `ellipsis` 无固定宽度列或 `fixed: 'left' | 'right'` 冻结列的表格必须保持 `tableLayout="fixed"`（需要横向保底滚动时使用数值型 `scroll.x` 而非 `'max-content'`），且 `antdTheme.ts` 的 `rowSelectedBg / rowHoverBg` 必须保持 **100% 不透明实色**，严禁使用半透明 `rgba(...)` 导致冻结列透出底层滚动文字。

### 1.2 `MonthRangePicker`（业务月份单月 / 跨月范围选择器与校验工具）
- **路径**：`src/components/Query/MonthRangePicker.tsx`
- **已接入模块**：工单核查（`WorkOrderSidebar` / `WorkQueryPage`）、批量修复证件照（`CertBatchSidebar` / `BatchCertPhotoPage`）、五表数据查（`TableQueryPage`）、批量自动修复（`batchHelpers.ts` 复用 `getRecentMonthsRange(6)`）。
- **核心能力**：
  - `Segmented` 切换 **`单月`**（任意 `YYYY-MM` `DatePicker`）与 **`跨月`**（任意起止月份 `DatePicker.RangePicker`，后端限制跨度 `<= 12` 个月）；
  - `singleOnly`：支持纯单月分表查询场景（如 `TableQueryPage`），支持 `size` / `style` / `allowClear` 定制；
  - 内置 **`近 3 个月` / `近 6 个月` / `近 1 年`** 快捷胶囊，并统一导出 `currentYearMonth`、`getRecentMonthsRange(months)` 与前置范围校验 `validateMonthRange(startMonth, endMonth, rangeMode)`；
  - 从跨月切回单月时自动对齐到结束月份。
- **红线**：全项目所有涉及业务月份 `YYYY-MM` 选择与跨月校验的场景一律复用 `MonthRangePicker` 及其导出工具，严禁在业务页手写裸 `<DatePicker picker="month">` 或重复拼装月份校验逻辑。

### 1.3 `BatchQueueSidebarCard` & `BatchConcurrencyControl`（批量队列/历史卡片与并发配置器）
- **路径**：
  - `src/components/Batch/BatchQueueSidebarCard.tsx`
  - `src/components/Batch/BatchConcurrencyControl.tsx`
- **已接入模块**：批量自动修复（`BatchOrderList` / `BatchRepairPage`）、批量修复证件照（`CertBatchSidebar` / `BatchCertPhotoPage`）。
- **核心能力**：
  - `BatchQueueSidebarCard`：统一封装 `当前队列 | SQLite 历史` 双页签、顶栏进度插槽、状态筛选胶囊与内部 `<AppDataTable flexFill density="compact" />`（队列 `<= 50` 条自动关闭分页连续滚动，超过 50 条自动开启精简分页）；
  - `BatchConcurrencyControl`：提供 `1路 / 2路 / 4路 / 6路` 快捷切换 + `1~12` 自定义并发路数输入，并内置 `loadSavedBatchConcurrency` / `saveBatchConcurrency` 自动持久化至 `localStorage`。

### 1.4 `WorkDetailGrid`（通用工单核心字段 + 扩展字段详情卡片）
- **路径**：`src/components/Work/WorkDetailGrid.tsx`
- **已接入模块**：工单核查详情页（`WorkOrderDetailTab`）、批量修复补图溯源与历史单据弹窗（`BatchPatchedImageModal`）。
- **核心能力**：统一维护 `CORE_WORK_FIELDS` / `CORE_WORK_KEY_SET`、`formatWorkFieldValue` 及核心字段双列/三列 Descriptions + 扩展字段自动折叠展示，内置空值灰显与一键复制。

---

## 2. PDF 渲染、预览、缩放与交互套件

### 2.1 基础画布、单栏预览、缩放控制与压缩徽标（`src/components/Pdf/`）
| 组件 / Hook | 职责与铁律 |
| --- | --- |
| `PdfPageCanvas` | 通用单页 PDF 画布：内置 `IntersectionObserver` 懒渲染、离区自动释放 GPU 纹理（`evictDistance` 默认 `5`，紧凑预览传 `6`）、`90ms` 掠过页防抖取消、`180ms` 延迟加载态与 `<1.5%` 缩放容差复用。 |
| `PdfThumbnailRail` | 水平/垂直缩略图导航条：内置 `setScrollRatio` 60fps 零回流缓存同步，缩略图渲染队列自动对主画布与滚动期让路。 |
| `PdfSingleColumnPane` (`BatchComparePane`) | 通用单栏 PDF 对比/聚焦预览器（已下沉至 `src/components/Pdf/`，供 `BatchRepair` 与 `BatchCertPhoto` 直接导入共用，彻底切断跨页面逆向耦合）。支持传入子集 `pages` + `documentTotalPages` 开启**仅展示问题页模式**，并通过轻量 `PdfOverlayHighlight` 接口渲染补图/替换高亮热区。 |
| `PdfSingleColumnPageItem` (`BatchComparePageItem`) | 单页独立 `React.memo` 隔离容器（自定义 `areEqual` 比较器，确保翻页时仅旧活跃页、新活跃页与跨逐出边界页重绘，滚动期间纯 DOM class 屏蔽 `pointer-events`）。 |
| `usePdfSyncScroll` (`useBatchSyncScroll`) | 缓存每页 `(top, height)` 偏移，在单次 `rAF` 内完成二分定位当前页 + 60fps 同步缩略图条 + 跨页 `> 1` 页瞬间 `auto` 直达 + 实例级 `useId()` `setPdfScrollBusy` 注册。 |
| `PdfZoomControl` | 全应用统一 PDF 缩放控制条（`[-] [Slider?] [100%（完整一页）] [+]`）及 `computeWheelZoomNext` / `clampPdfZoom` 滚轮缩放计算工具；已由工单 PDF、双栏编辑器、批量修复、批量修复证件照四处顶栏共用。 |
| `PdfOptimizeBadges` | Rust 5 级 PDF 压缩档位（`无损` / `L1~L5`）、压缩前后体积对比与 `超 2 MiB` 网关 `413` 告警徽标组件（支持顶栏标签模式与表格 `compactCell` 模式）。 |
| `usePdfRegionInspector` + `PdfImageInspectModal` | PDF 内嵌图片与画廊原图高清放大检视、尺寸/MD5/Base64 一键复制与单图下载复用 Hook + 弹窗（关闭弹窗时立即清空字节缓冲区并采用异步 Blob URL 预览）。 |
| `useContainerSize` + `computeFitPageScale` | 计算 `100% = Fit-Page（完整一页）` 基线缩放倍率；内置 Keep-Alive 隐藏保护（宽高 `<= 0` 不更新）与 `ResizeObserver + rAF` 防抖。 |

---

## 3. OBS 生产写操作安全门禁组件

### `OBS_CONFIRM_PHRASE`、`ObsStagedUploadModal`、`ObsModalTitleBadge` & `AntiPastePhraseInput`
- **路径**：`src/components/Modals/ObsWriteGuard.tsx`
- **已接入模块**：工单上传修复件（`PdfUploadRepairModal`）、工单 OBS 图片补传/覆盖（`PdfImageObsModal`）、双栏编辑器上传（`EditorUploadModal`）、批量修复上传（`BatchUploadModal`）、批量修复证件照上传（`CertBatchUploadModal`）。
- **核心能力**：
  - `OBS_CONFIRM_PHRASE`：全应用唯一 OBS 生产覆盖写操作确认口令常量（`'确认覆盖上传'`），彻底消除多套口令分裂；
  - `ObsStagedUploadModal`：通用三阶段安全覆盖上传弹窗外壳（统一封装高危标题头、上传中锁定防误关、步骤条与底部错误告警）；
  - `ObsModalTitleBadge`：统一渲染高危红色盾牌图标、操作标题、环境风险标签（复用 `src/constants/theme.ts` 的 `getEnvRiskTagColor`）与目标副标题；
  - `AntiPastePhraseInput`：挂载 `data-disable-paste="true"` 协同 `ContextMenuProvider` 禁用右键粘贴，同时拦截键盘 `onPaste` 与拖拽 `onDrop`，强制逐字手输口令。

---

## 4. PDF 分析与图像提取引擎分层选型（`src/lib/pdfEngine.ts`）

**严禁不看场景盲目调用全量重度 API！** 请按业务诉求精确选型：

| API | 适用场景 | 性能开销与注意事项 |
| --- | --- | --- |
| `analyzePdfDocument(bytes)` | 需要区分全部 4 种页面类型（含无文字标题的扫描件「业务受理单」图片指纹匹配）且需要每页全部内嵌图片坐标（如 `PdfEditor`、`BatchRepair` 多页比对补图）。 | **重度**：会对疑似协议页渲染 `1500px` 标题带 Canvas 并解析全页 `OperatorList`。**严禁在合成新 PDF 后二次调用它重分析已知结构的文档！** |
| `analyzePdfForCertPhoto(bytes)` | 仅需定位「爱知签字页（`signature`）」及其内嵌图片坐标（如 `BatchCertPhoto`）。 | **极轻量（尾页倒序扫描，快 8~12 倍）**：从尾页向前倒序扫描，定位到末尾连续签字页后对前序冗长协议页仅读取 `getViewport` 尺寸（0 次 `getTextContent`、0 次 `OperatorList`、0 次标题带 Canvas 光栅化），且内置 `waitForPdfUiIdle()` 自动为右侧 UI 让路。 |
| `extractPageRegionsRawAndPreview(bytes, pageNo, rects, opts)` | 从单页提取多个候选区域用于**像素级算法识别/稽核**（如身份证识别、方框 `□` 检测）并附带轻量预览图。 | **极高速 + 低内存**：仅渲染候选框最小联合包围盒，直接 `getImageData` 内存直传算法（0 次 PNG 编码/二次解码），预览图走异步 `canvas.toBlob('image/jpeg')`。 |
| `extractPageRegionsAsPng(bytes, pageNo, rects, opts)` | 需要把 PDF 某页多个区域裁成**带透明通道去白底（`removeWhiteBg: true`）的高清 PNG** 用于贴入另一份 PDF（如 `BatchRepair` / `PdfEditor` 抠签字补图）。 | **中度**：单页仅调用一次 `pdf.js` 渲染，通过异步 `canvas.toBlob('image/png')` 编码 PNG 字节（支持 `includeDataUrl: false` 跳过主线程同步 Base64 拼接）。 |
| `readPdfPageCountFast(bytes)` | 仅需快速校验 PDF 页数且不希望污染 10 槽位主 `pdfDocumentCache`、也不跑逐页 `getPage`。 | **极轻量**：解析完 `doc.numPages` 后在 `finally` 中立即 `doc.destroy()`。 |
| `composeEditedPdf(bytes, overlays, pageOps, erasedRegions)` + `optimizePdfBytesSafely` | 在 PDF 指定坐标绘制纯白擦除遮罩、嵌入 JPEG/PNG 新图并经 Rust 5 级压缩校验页数与 `<= 2 MiB`。 | 走 Tauri `tauri::ipc::Response` 二进制通道（`optimize_pdf_raw`），零 Base64 请求/响应编解码，直接复用 Rust 页树 `pageCount` 校验完整性。 |

---

## 5. 全局主题、异步并发、二进制 IPC 与跨平台基础库

- **主题与环境风险单一真源**：`src/constants/theme.ts`（统一导出 `APP_THEMES`、`inferEnvRiskLevel`、`getEnvRiskTagColor`）。
- **异步调度与并发限流**：`src/lib/async.ts`（统一导出 `yieldToMain`、`mapWithConcurrency` 与主线程 CPU 重任务限流信号量 `createAsyncSemaphore`）。
- **二进制零 Base64 高吞吐 IPC（`src/lib/ipc.ts`）**：
  - 下载/读取大文件优先使用 `downloadObsFileBytes`、`readCertPhotoFileBytes` 与 `optimizePdfBytesSafely`（底层走 `tauri::ipc::Response` 二进制帧传输，零 Base64 膨胀与编解码）；
  - 接口监视器列表走轻量摘要 `listApiLogSummaries` + 点选单条按需拉取 `getApiLogDetail`，严禁在主 Store 常驻 200 条完整大报文体；
  - 后台批量任务调用 `queryWorks` 时显式传 `recordHistory: false`，避免冲刷用户手动查询历史。
- **Keep-Alive 活跃路由感知与低频配置隔离**：`useActiveNav()` 与 `useAppConfig()`（`src/store/appStore.tsx`），所有挂载 `window` 全局键盘监听或后台轮询的页面必须校验当前页面处于活跃态，严禁隐藏态抢占快捷键；不需要导航/历史列表的重型子面板优先订阅 `useAppConfig()` 隔绝高频 UI 广播重渲染。
- **全局右键菜单**：`useContextMenu()`（`src/components/ContextMenu`），支持分组标题、快捷键展示、禁用态与 `data-disable-paste="true"` 安全门禁协同。
- **跨平台工具**：`src/lib/platform.ts`（`modShortcut` 自动适配 macOS `⌘` / Windows `Ctrl+`，`sanitizeFileName` 过滤非法字符与 Windows 保留设备名，`copyTextToClipboard` 双通道剪贴板兜底）。
- **关联图片与附加图片统一查询**：`queryWorkLinked('picture', caseNo, opMonth)`、`queryWorkExtraPictures(work, preloadedCasePictures)` 与 `compareCaseNoDesc`（`src/lib/ipc.ts`）。
