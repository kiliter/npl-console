# 五表业务领域模型、附加图片与单据修复规范

本专题固化爱知无纸化系统在桌面端涉及的物理表关系、字段映射陷阱、图片分类现状及 OBS 覆盖安全规则。

---

## 1. 五表查询接口与核心字段映射铁律

| 业务表 | 接口路径 | 关键查询条件与**极易踩坑的字段差异** |
| --- | --- | --- |
| `WO_INFO`（工单主表） | `/api/wo/queryList` | 单据号 `caseNo`（服务端可自动反推月份）；按手机号 `phoneNo` 或**受理流水 `sysAccept`** 查询时必须携带 `opMonth`（`YYYYMM`，按月分表如 `WO_INFO202611`）。**注意：`WO_INFO` 表中没有 `picSeq` 字段！** |
| `WO_PIC_INFO`（工单图片表） | `/api/wopic/queryList` | 支持按 `caseNo + opMonth` 或 **`picSeq + opMonth`** 查询。**核心映射铁律：`WO_PIC_INFO` 中的 `picSeq` 字段存的就是 `WO_INFO` 中的受理流水 `sysAccept`！** |
| `WO_SIGN_INFO`（工单签字表） | `/api/wosign/queryList` | 按 `caseNo`（建议附带 `opMonth`）或 `sysAccept + opMonth` 查询，文件路径字段为 `signPath`。 |
| `WO_BIZ_INFO`（工单报文表） | `/api/wobiz/queryList` | 按 `caseNo` 或 `sysAccept + opMonth` 查询；OBS 对应 `{caseNo}_{cmdCode}(|_oprInfo|_h5).txt`，全量报文走 `/api/wo/downloadBiz`。 |
| `SYS_INTER_RESULT`（接口结果表） | `/api/inter/result/queryList` | 必须带 `caseNo` 或 `sysAccept`（严禁整月无条件扫表），`paramInt` 等密文字段支持 16 字节 UTF-8 SM4 解密。 |

---

## 2. 「图片信息」与「附加图片信息」精确定义

在工单核查及批量证件照检索中，同一笔工单关联的 `WO_PIC_INFO` 记录分为两部分：

1. **图片信息（主关联图片）**：
   - 请求 `/api/wopic/queryList`，条件：`{ "caseNo": work.caseNo, "opMonth": YYYYMM }`，记结果集为 `casePictures`。
2. **附加图片信息（流水关联但未绑入本单图片列表的记录）**：
   - 取 `work.sysAccept`（兼容 `work.picSeq`）作为 `picSeq`，请求 `/api/wopic/queryList`，条件：`{ "picSeq": work.sysAccept, "opMonth": YYYYMM }`；
   - 过滤保留 **按 `picSeq` 查出、但记录 `id` 不在 `casePictures` 中** 的图片（极端无 `id` 记录按 `picPath` 排重）。
   - **代码统一入口**：`queryWorkExtraPictures(work, preloadedCasePictures)`（`src/lib/ipc.ts`），严禁各页面自行拼装导致漏用 `work.sysAccept`。

---

## 3. 身份证视觉识别、方框稽核与单侧替换业务规则

1. **严禁依赖 `WO_PIC_INFO` 字段区分证件照**：
   - 生产环境中 `WO_PIC_INFO.picType` 普遍统一填为 `99`，文本字段无法区分身份证、现场照或其它附件，**必须通过纯像素算法对图片内容进行识别分类**。
2. **最新单原则与仅 JPG 约束**：
   - 批量修复证件照以本地文件夹内的 `<订单号>.jpg`（文件名即 `sysAccept`，仅支持 `.jpg/.JPG`）驱动查询，在所选单月/跨月范围内按 `caseNo` 降序**仅处理最新一笔工单**。
3. **四级漏斗识别与生僻字缺字异常稽核（`idCardDefectAuditor.ts`）**：
   - 预处理四周白边紧缩 → 宽高比与上下拼接中缝 `splitY` + 国徽红 + 标题黑 + 正面青蓝标签指纹（支持正反颠倒与灰度 ZNCC 模板回退）→ 6 个中文 ROI 自适应 85 分位双阈值掩码检测空心方框 `□`（直角四外角校验排除数字 `0`）、问号 `?`/`？`、重复字形乱码簇及中文空白 → 输出分层稽核状态与矢量缺陷框。
4. **`WO_PIC_INFO` 无图但 PDF 签字页命中时的自动单侧替换规则**：
   - 当 `WO_PIC_INFO`（已合并 `caseNo` 图片信息与 `picSeq=sysAccept` 附加图片）查无身份证记录，但单据 PDF 签字页明确命中目标身份证时：**无需卡在人工待核对，直接自动合成单侧仅替换 PDF 的修复件（`isPdfOnlyReplace = true`）并归入「可覆盖」**，同时在左侧队列、右侧顶栏、对比弹窗与上传弹窗全链路醒目标注 **`仅改PDF`（紫色标签）**，上传阶段自动仅备份并覆盖 `{caseNo}.pdf`。
5. **原图无损直嵌原则**：
   - 本地 `<订单号>.jpg` 除自动嗅探并摆正非正向 EXIF Orientation 外，原字节直传 OBS、原字节通过 `pdf-lib` `embedJpg` 直嵌签字页（先在旧证件照 `eraseRect` 绘纯白矩形遮罩遮盖旧图，**绝不对新身份证图片做 `removeWhiteBg` 抠白底**）。

---

## 4. OBS 目标解析、5 级压缩与写操作安全门禁

1. **`WO_PIC_INFO` 的 OBS 桶与对象解析（`resolvePicObsTarget`）**：
   - 若 `picPath` 含 `&`（如 `bucketA&path/to/obj.jpg`）：拆分为 `rawBucket` 与 `rawObject`，且 `ext8` 固定传 `'0'`；
   - 否则：取 `picPath` 文件名作为 `objectName`，桶名为 `settings.bucket || receipt${work.regionCode}`，`ext8` 取 `work.ext8 || '0'`。
2. **强制 Rust 5 级压缩与三级安全确认**：
   - 任何覆盖上传 OBS 的合成 PDF 必须经 `optimizePdfBytesSafely` 压缩至 `<= 2 MiB` 并强校验压缩前后页数一致；
   - 覆盖前必须执行：**① 目标桶/对象核对 → ② 线上原件本地备份（Tauri 端备份失败零吞错直接阻断）→ ③ 手动键入确认口令（禁粘贴）**，执行结果落盘 SQLite 审计表。
