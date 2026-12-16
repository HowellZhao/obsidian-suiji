# Suiji (随记)

A modern personal bookkeeping plugin featuring multi-ledger management, multi-currency per-transaction FX rates, comprehensive financial reports, calendar view, reusable templates, desktop & mobile responsive UI, and AI-friendly CSV/JSONL storage.

一款现代极简金融风个人记账插件：支持多账本、多币种按笔汇率折算、10 种财务报表、日历视图、记账模板管理、PC/移动端双端自适应，以及面向 AI Agent 的 `summary.json` / `inbox.jsonl` 自动读写接口。

---

## 核心特性 / Key Features

- **四合一工作台 / 4-Tab Workspace**：
  - **流水 (Ledger)**：支持月度瀑布流、按账户/分类/项目/商家/成员多维聚合、折叠与隐藏、实时高亮检索；点击任意条目弹出完整详情与编辑窗口。
  - **概览 (Overview)**：可自定义的净资产总览、KPI 指标卡片与资产分布图。
  - **报表 (Reports)**：日常收支表、收支趋势、资金流动、项目/商家/成员汇总、资产负债表、净资产趋势、收支预算与对账报表，支持 Markdown 复盘导出与报表下钻。
  - **日历 (Calendar)**：按月热力与每日收支明细联动，支持指定日期快速记账。
- **多币种与精准汇率 / Multi-Currency & FX**：
  - 本位币记账自动隐藏汇率输入区，界面干净零干扰；
  - 仅在涉及外币账户或跨币种转账时自动展示当笔汇率与双向反算/转入实收金额。
- **快捷模板与管理 / Templates**：
  - 支持从「记一笔」或任意历史账目详情弹窗「★ 存为模板」一键收藏，并在「模板管理」中集中新建、编辑、套用与删除。
- **管理中心与安全防误触 / Management Center & Safety (v3.9.0+)**：
  - 支持对支出一级分类、收入一级分类、二级分类、成员、商家、项目与账户进行全局重命名（自动同步更新历史 `records.csv`、模板、周期账与预算，改写前自动备份）；
  - 内置 46 个极简线性 SVG 图标与 16 色精选色板，一级与二级分类均可自定义图标与配色（二级未单独设置时自动继承一级分类）；
  - 管理中心内新增、编辑、重命名、删除、校准、汇率与预算修改均配备确认弹窗与历史影响笔数提示。
- **AI 友好账本结构 / AI-Friendly Storage**：
  - 主数据采用标准 UTF-8 BOM 18 列 `records.csv`（兼容随手记 XLS 导入/导出），自动维护 `summary.json` 预聚合指标与 `AI_GUIDE.md`；支持向 `inbox.jsonl` 追加 JSON 自动校验入账。

---

## 隐私与网络请求说明 / Privacy & Network Disclosure

- **100% 本地优先**：您的全部记账流水（`records.csv`）、账本配置（`config.json`）、模板与备份均存储在本地 Obsidian Vault 目录中，插件**不会收集、统计或上传**任何个人财务数据。
- **仅在需要时联网获取汇率**：仅当您在「管理中心 → 汇率」或「记一笔」中手动点击 **「拉取实时参考汇率」** 时，插件才会通过 Obsidian 官方 `requestUrl` 向开源免费汇率服务 [`https://api.frankfurter.dev`](https://api.frankfurter.dev) 查询对应币种的公开汇率，请求中不包含任何账户名、余额或账目内容。

---

## 安装方式 / Installation

### 1. Community Plugins（待上架社区市场后）
在 **Settings → Community plugins → Browse** 搜索 `Suiji` 安装并启用。

### 2. BRAT（推荐抢先体验 / Beta）
安装 BRAT 插件后，添加本项目 GitHub 仓库地址即可自动追踪 Release 更新。

### 3. 手动安装 / Manual Installation
从 GitHub Releases 下载 `main.js`、`manifest.json`、`styles.css` 三个文件，放入你的 Vault 目录 `.obsidian/plugins/suiji-finance/` 下，重启或刷新插件列表即可启用。

---

## 数据结构说明 / CSV Schema (`records.csv`)

共 18 列（`A–R`）：

`账目ID, 交易类型, 日期, 时刻, 一级分类, 二级分类, 账户, 目标账户, 金额, 币种, 汇率, 本位币金额, 成员, 商家, 项目, 备注, 标签, 附件`

- `备注 (P)` 为唯一说明字段；旧版 19 列 CSV（`内容 (M)` + `备注 (Q)`）在读取、导入或迁移时会自动无损合并为统一的 `备注` 列，确保历史数据零丢失。

---

## 开发与发布 / Development & Release

```bash
npm install
npm run build
node --test tests/unit.test.mjs
```

### 发布到 GitHub 与 Obsidian 社区市场 Checklist
1. **仓库地址**：`manifest.json` 中的 `authorUrl` 已指向 `https://github.com/HowellZhao/obsidian-suiji`。
2. **使用无 `v` 前缀的语义化 Tag 发布**（例如 `git tag 3.9.0 && git push origin 3.9.0`），`.github/workflows/release.yml` 会自动构建并上传 `main.js`、`manifest.json`、`styles.css`。
3. 如提交至 `obsidianmd/obsidian-releases`，可在 `community-plugins.json` 末尾追加如下条目：
   ```json
   {
     "id": "suiji-finance",
     "name": "Suiji",
     "author": "Howell",
     "description": "Personal bookkeeping workspace with multi-ledger, multi-currency FX rates, financial reports, calendar, templates, and AI-friendly CSV/JSONL storage.",
     "repo": "HowellZhao/obsidian-suiji"
   }
   ```

## License

[MIT](LICENSE)
