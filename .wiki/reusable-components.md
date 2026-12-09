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
- **红线**：全项目所有表格展示场景**一律使用 `<AppDataTable />`**，禁止裸用 Ant Design `<Table>` 包裹在 `overflow: auto` 容器中。

### 1.2 `MonthRangePicker`（业务月份单月 / 跨月范围选择器）
- **路径**：`src/components/Query/MonthRangePicker.tsx`
- **已接入模块**：工单核查（`WorkOrderSidebar`）、批量修复证件照（`CertBatchSidebar`）。
- **核心能力**：
  - `Segmented` 切换 **`单月`**（任意 `YYYY-MM` `DatePicker`）与 **`跨月`**（任意起止月份 `DatePicker.RangePicker`，后端限制跨度 `<= 12` 个月）；
  - 内置 **`近 3 个月` / `近 6 个月` / `近 1 年`** 快捷胶囊（快捷胶囊本质只是对 `(rangeMode, startMonth, endMonth)` 的一键赋值）；
  - 从跨月切回单月时自动对齐到结束月份。
- **红线**：任何需要按 `sysAccept` / `phoneNo` 检索 `WO_INFO` 的功能，**严禁只做“本月/近三月/近六月”死按钮而丢掉任意单月与任意跨月范围选择能力**，直接挂载 `<MonthRangePicker />`。

### 1.3 `BatchQueueSidebarCard` & `BatchConcurrencyControl`（批量队列/历史卡片与并发配置器）
- **路径**：
  - `src/components/Batch/BatchQueueSidebarCard.tsx`
  - `src/components/Batch/BatchConcurrencyControl.tsx`
- **已接入模块**：批量自动修复（`BatchOrderList` / `BatchRepairPage`）、批量修复证件照（`CertBatchSidebar` / `BatchCertPhotoPage`）。
- **核心能力**：
  - `BatchQueueSidebarCard`：统一封装 `当前队列 | SQLite 历史` 双页签、顶栏进度插槽、状态筛选胶囊与内部 `<AppDataTable flexFill density="compact" />`（队列 `<= 50` 条自动关闭分页连续滚动，超过 50 条自动开启精简分页）；
  - `BatchConcurrencyControl`：提供 `1路 / 2路 / 4路 / 6路` 快捷切换 + `1~12` 自定义并发路数输入，并内置 `loadSavedBatchConcurrency` / `saveBatchConcurrency` 自动持久化至 `localStorage`。

---

## 2. PDF 渲染、预览、缩放与交互套件

### 2.1 基础画布、缩放控制与压缩徽标（`src/components/Pdf/`）
| 组件 / Hook | 职责与铁律 |
| --- | --- |
| `PdfPageCanvas` | 通用单页 PDF 画布：内置 `IntersectionObserver` 懒渲染、离区自动释放 GPU 纹理（`evictDistance` 默认 `5`，紧凑预览传 `6`）、`90ms` 掠过页防抖取消、`180ms` 延迟加载态与 `<1.5%` 缩放容差复用。 |
| `PdfThumbnailRail` | 水平/垂直缩略图导航条：内置 `setScrollRatio` 60fps 零回流缓存同步，缩略图渲染队列自动对主画布与滚动期让路。 |
| `PdfZoomControl` | 全应用统一 PDF 缩放控制条（`[-] [Slider?] [100%（完整一页）] [+]`）及 `computeWheelZoomNext` / `clampPdfZoom` 滚轮缩放计算工具；已由工单 PDF、双栏编辑器、批量修复、批量修复证件照四处顶栏共用。 |
| `PdfOptimizeBadges` | Rust 5 级 PDF 压缩档位（`无损` / `L1~L5`）、压缩前后体积对比与 `超 2 MiB` 网关 `413` 告警徽标组件（支持顶栏标签模式与表格 `compactCell` 模式）。 |
| `usePdfRegionInspector` + `PdfImageInspectModal` | PDF 内嵌图片高清裁切放大检视、尺寸/MD5/Base64 一键复制与单图下载复用 Hook + 弹窗。 |
| `useContainerSize` + `computeFitPageScale` | 计算 `100% = Fit-Page（完整一页）` 基线缩放倍率；内置 Keep-Alive 隐藏保护（宽高 `<= 0` 不更新）与 `ResizeObserver + rAF` 防抖。 |

### 2.2 批量单栏预览与单问题页聚焦模式（`src/pages/BatchRepair/`）
| 组件 / Hook | 职责与复用方式 |
| --- | --- |
| `BatchComparePane` | 单栏 PDF 预览器（已由 `BatchRepair` 与 `BatchCertPhoto` 共用）。支持传入子集 `pages` + `documentTotalPages` 开启**仅展示问题页模式**：例如 `BatchCertPhoto` 仅传入命中的签字问题页（如 `[page17]` + `documentTotalPages={18}`），顶栏自动标注 `仅展示问题页 P18（整单共 18 页保留）`、页徽标保留真实页码 `P18 / 18`、单页时自动隐藏缩略图轨，同时底层 `repairedPdfBytes` 完整保留全部 18 页用于导出与 OBS 上传。 |
| `BatchComparePageItem` | 单页独立 `React.memo` 隔离容器（自定义 `areEqual` 比较器，确保翻页时仅旧活跃页、新活跃页与跨逐出边界页重绘，滚动期间纯 DOM class 屏蔽 `pointer-events`）。 |
| `useBatchSyncScroll` | 缓存每页 `(top, height)` 偏移，在单次 `rAF` 内完成二分定位当前页 + 60fps 同步缩略图条 + 跨页 `> 1` 页瞬间 `auto` 直达。 |

---

## 3. OBS 生产写操作安全门禁组件

### `ObsModalTitleBadge` & `AntiPastePhraseInput`
- **路径**：`src/components/Modals/ObsWriteGuard.tsx`
- **已接入模块**：工单上传修复件（`PdfUploadRepairModal`）、双栏编辑器上传（`EditorUploadModal`）、批量修复上传（`BatchUploadModal`）、批量修复证件照上传（`CertBatchUploadModal`）。
- **核心能力**：
  - `ObsModalTitleBadge`：统一渲染高危红色盾牌图标、操作标题、环境风险标签（`prod` 红 / `gray` 橙 / `test` 绿）与目标副标题；
  - `AntiPastePhraseInput`：统一渲染防误触确认口令输入框，**强制在 `onPaste` 中 `preventDefault()` 拦截剪贴板粘贴**并触发安全告警提示，确保全应用所有 OBS 写入口 100% 满足 `AGENTS.md` 手输口令门禁。

---

## 4. PDF 分析与图像提取引擎分层选型（`src/lib/pdfEngine.ts`）

**严禁不看场景盲目调用全量重度 API！** 请按业务诉求精确选型：

| API | 适用场景 | 性能开销与注意事项 |
| --- | --- | --- |
| `analyzePdfDocument(bytes)` | 需要区分全部 4 种页面类型（含无文字标题的扫描件「业务受理单」图片指纹匹配）且需要每页全部内嵌图片坐标（如 `PdfEditor`、`BatchRepair` 多页比对补图）。 | **重度**：会对疑似协议页渲染 `1500px` 标题带 Canvas 并解析全页 `OperatorList`。**严禁在合成新 PDF 后二次调用它重分析已知结构的文档！** |
| `analyzePdfForCertPhoto(bytes)` | 仅需定位「爱知签字页（`signature`）」及其内嵌图片坐标（如 `BatchCertPhoto`）。 | **极轻量（尾页倒序扫描，快 8~12 倍）**：从尾页向前倒序扫描，定位到末尾连续签字页后对前序冗长协议页仅读取 `getViewport` 尺寸（0 次 `getTextContent`、0 次 `OperatorList`、0 次标题带 Canvas 光栅化），且内置 `waitForPdfUiIdle()` 自动为右侧 UI 让路。 |
| `extractPageRegionsRawAndPreview(bytes, pageNo, rects, opts)` | 从单页提取多个候选区域用于**像素级算法识别/稽核**（如身份证识别、方框 `□` 检测）并附带轻量预览图。 | **极高速 + 低内存**：仅渲染候选框最小联合包围盒，直接 `getImageData` 内存直传算法（0 次 PNG 编码/二次解码），预览图走异步 `canvas.toBlob('image/jpeg')`。 |
| `extractPageRegionsAsPng(bytes, pageNo, rects, opts)` | 需要把 PDF 某页多个区域裁成**带透明通道去白底（`removeWhiteBg: true`）的高清 PNG** 用于贴入另一份 PDF（如 `BatchRepair` 抠签字补图）。 | **中重度**：会执行整页渲染与同步 `toDataURL('image/png')`，仅在确需透明 PNG 叠层补图时使用。 |
| `composeEditedPdf(bytes, overlays, pageOps, erasedRegions)` + `optimizePdfBytesSafely` | 在 PDF 指定坐标绘制纯白擦除遮罩、嵌入 JPEG/PNG 新图并经 Rust 5 级压缩校验页数与 `<= 2 MiB`。 | 传入 JPEG 字节时内部自动识别魔数走无损直嵌 `embedJpg`（**不会**抠白底变透明）。 |

---

## 5. 全局交互、IPC 与跨平台基础库

- **全局右键菜单**：`useContextMenu()`（`src/components/ContextMenu`），支持分组标题、快捷键展示、禁用态与多级子菜单。
- **跨平台工具**：`src/lib/platform.ts`（`modShortcut` 自动适配 macOS `⌘` / Windows `Ctrl+`，`sanitizeFileName` 过滤非法字符与 Windows 保留设备名，`copyTextToClipboard` 双通道剪贴板兜底）。
- **关联图片与附加图片统一查询**：`queryWorkLinked('picture', caseNo, opMonth)` 与 `queryWorkExtraPictures(work, preloadedCasePictures)`（`src/lib/ipc.ts`）。
