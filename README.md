# 无纸化维护中心 · NPL Maintenance (v2)

基于 **Tauri v2 + React 19 + TypeScript + Ant Design + Rust + SQLite** 构建的纯 PC 桌面运维工作台，面向江苏移动爱知无纸化业务支撑系统的工单核查、五表数据查、双中心日志下载、双单据图片精细修复、批量自动修复及甩单签字补传。

> **归档说明**：原 Flutter 四端（macOS / Windows / Android / iOS）架构最终代码（含甩单签字图片补传）已永久保存在 Git 标签 [`legacy-flutter-v1.8`](https://github.com/kiliter/npl-console/tree/legacy-flutter-v1.8)。自 `v2.0.0` 起主分支专注于 macOS 与 Windows 纯桌面端体验。

## 核心功能

- **工单核查**：左栏 312px 工单列表（支持按单据号 / 手机号 / 受理流水查询、单月及 `近 3 个月` / `近 6 个月` / `近 1 年` 跨月并发查询、历史严格去重按首次插入倒排、双选 2 单送入双单据修复），右栏 5 页签审验区（单据信息、单据 PDF、报文逐层专注与模糊搜索 Key、签字信息、图片信息）。
- **双单据图片精细修复**：
  - 新老单据并排自适应列宽（Fit Width）完整展示，四路滚动条双向 1:1 实时同步；
  - 左右爱知签字页自动识别与镜像/复制补齐对齐；
  - 叠图热区按面积分层防遮挡，支持 `Ctrl / ⌘` 多选批量提取、共享区双重去重、提取默认保留原底色并自动插入右侧对应页；
  - 支持右侧目标 PDF 原生图片无痕删除、悬停恢复、`Ctrl/⌘+Z` 撤销重做、本地导出及原件备份 + 三级安全确认覆盖上传 OBS；
  - 全应用 PDF 图片均支持点击弹出菜单、放大灯箱预览及查看分辨率 / 字节大小 / MD5 / SHA-256 / Base64。
- **批量修复**：按订单号批量自动诊断缺失签字/证件并合成修复件；右侧大视野双栏 PDF 对照，高亮已修复页面并默认定位首个修复页，诊断详情与补齐勾选项悬浮查看。
- **业务补传**：甩单签字图片补传工作台（本地/OBS 载图、自动计算 32 位小写 `picMD5`、请求报文审验确认与 SQLite 流水留痕）。
- **五表数据查 & 双中心日志**：支持五表查询与 SM4 解密；双中心（`centerflag=N/Y`）并发日志列表、多维筛选、1.5MB 分片流式落盘与 409 轮转自动重定位。
- **本地 SQLite 持久化**：配置、签名私钥、查询历史、接口监视日志、补传流水与批量批次统一存于 `~/.config/npl-maintenance/npl-maintenance.db`，并自动兼容迁移 v1 历史配置文件。

## 本地开发与构建

### 环境要求

- Node.js `>= 20`（推荐 `22`）
- Rust `>= 1.90`（`cargo`、`clippy`）
- macOS：Xcode Command Line Tools；Windows：MSVC Build Tools + WebView2 Runtime

### 常用命令

```bash
# 安装前端依赖
npm ci

# 启动桌面开发模式（Vite + Tauri）
npm run tauri dev

# 前端类型检查与生产构建
npx tsc --noEmit && npm run build

# Rust 单元测试与 Clippy 静态检查
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 打包桌面发行版
npx tauri build --bundles app   # macOS .app
npx tauri build --bundles nsis  # Windows NSIS 安装包
```

## 发版流程

推送形如 `v2.0.0` 的语义化标签后，[`.github/workflows/release.yml`](.github/workflows/release.yml) 将自动校验 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 版本一致性，在 GitHub Actions 中并行运行测试、Clippy 检查与 macOS / Windows 双端打包，并自动发布对应 GitHub Release。
