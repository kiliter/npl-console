# NPL Maintenance 工程知识库（`.wiki/`）

本目录沉淀了 **无纸化维护中心桌面端（NPL Maintenance）** 在多轮迭代中验证过的**可复用组件资产、卡顿/慢速根因复盘、五表业务领域模型与安全门禁**。

> **强制准则**：任何工程师或 AI Agent 在新增模块、修改查询/PDF 逻辑或排查性能问题前，**必须先阅读本目录对应专题**，严禁绕开已有通用组件重复造轮子，严禁重犯已沉淀的卡顿反模式。

---

## 专题索引

1. **[可复用组件、Hook 与引擎选型目录](./reusable-components.md)**
   - 新增页面/弹窗前必查：`AppDataTable`（全应用自适应吸顶表格）、`MonthRangePicker`（单月/跨月+快捷胶囊）、`BatchQueueSidebarCard` & `BatchConcurrencyControl`（批量队列卡片与并发配置）、PDF 画布/缩略图/缩放/压缩徽标/区域检视套件、单栏对比预览 `BatchComparePane`（支持仅展示问题页模式）、`ObsWriteGuard`（高危写操作门禁）、PDF 分析与提取 API 分层选型。
2. **[卡顿与识别慢速根因复盘及防卡顿架构](./performance-and-anti-jank.md)**
   - 完整记录历次真实卡顿事故的底层根因与标准解法：单线程 `pdf.js` Worker 抢占与 `waitForPdfUiIdle` 让路、杜绝整本 PDF 二次重复解析、消除 `Canvas ↔ PNG DataURL ↔ Base64` 主线程同步往返、修复内联回调击穿 `React.memo`、60fps 滚动零回流与 WKWebView 合成层优化。
3. **[五表业务领域模型、附加图片与单据修复规范](./domain-and-data-model.md)**
   - 固化爱知无纸化核心数据契约：`WO_INFO.sysAccept` 与 `WO_PIC_INFO.picSeq` 字段映射、「图片信息」vs「附加图片信息」排重逻辑、`WO_PIC_INFO` 无法靠字段区分证件照的现状与四级视觉稽核、单侧仅改 PDF 自动放行及标注规则、OBS 路径与 `ext8` 解析、5 级压缩与三级安全覆盖门禁。

---

## 新功能开发自检清单（Checklist）

- [ ] **是否复用了已有 UI 组件？**（表格一律复用 `src/components/Table/AppDataTable.tsx` 严禁裸写滚丢表头的 `<Table>`；月份范围一律复用 `src/components/Query/MonthRangePicker.tsx`；批量队列与并发配置复用 `src/components/Batch/*`；PDF 预览与缩放复用 `src/components/Pdf/*` 与 `BatchComparePane`；OBS 写确认复用 `src/components/Modals/ObsWriteGuard.tsx`）
- [ ] **传给 `React.memo` 子面板的所有回调是否均由 `useCallback` 稳定化？**（严禁在 JSX 上写 `onXxx={() => ...}` 内联箭头函数导致后台状态刷新击穿右侧 PDF 预览面板 `React.memo`）
- [ ] **后台批量 `pdf.js` 任务是否按需轻量化并调用 `waitForPdfUiIdle()` 让路？**（严禁对不涉及的页面做全页标题图光栅化，严禁在 PDF 合成后对整本 PDF 做第二次 `analyzePdfDocument`）
- [ ] **图片解码与区域像素稽核是否避开了主线程同步 `toDataURL('image/png')` 与大 Base64 拼接？**（优先使用 `extractPageRegionsRawAndPreview` 直取 `ImageData`、`createImageBitmap` 后台硬件解码、异步 `canvas.toBlob`）
- [ ] **离屏临时 Canvas 是否均在 `finally` 中置 `width = 0; height = 0`？**
