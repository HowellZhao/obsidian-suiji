// AI Agent 友好数据桥接：自动生成只读聚合快照 summary.json、动态规范 AI_GUIDE.md，以及安全记账收件箱 inbox.jsonl
import { normalizePath, type App } from "obsidian";
import type { BookkeepingSettings, Transaction, TransactionDraft } from "./types";
import { mergeLegacyTitleAndNote, type TransactionStore } from "./transaction-store";
import { PLUGIN_VERSION, currentTime, normalizeDate, roundMoney, today } from "./utils";

export interface InboxProcessResult {
  ingested: number;
  failed: number;
}

const VALID_TYPES = new Set(["支出", "收入", "转账", "代付", "借入", "借出", "还款", "收债", "余额变更", "债权变更"]);

export async function syncAiArtifacts(store: TransactionStore, settings: BookkeepingSettings, app: App): Promise<void> {
  if (settings.aiBridgeEnabled === false) return;
  const adapter = app.vault.adapter;
  if (!adapter?.write) return;

  const folder = store.folder;
  if (adapter.exists && adapter.mkdir && !(await adapter.exists(folder))) {
    await adapter.mkdir(folder);
  }

  const items = await store.list();
  const engine = await store.engine();
  const refDate = today();
  const assets = engine.assetSummary(refDate);
  const insights = engine.computeInsights(refDate);

  const todayRange = engine.periodRange("today", refDate);
  const weekRange = engine.periodRange("this-week", refDate);
  const monthRange = insights.monthRange;
  const lastMonthRange = insights.lastMonthRange;
  const yearRange = engine.periodRange("this-year", refDate);
  const lastYearRange = engine.periodRange("last-year", refDate);

  const sumOf = (range: [string, string]) => {
    const s = engine.summarizeRange(range[0], range[1]);
    return { from: range[0], to: range[1], income: s.income, expense: s.expense, balance: s.balance, count: s.count };
  };

  // 近 12 个月收支 + 净资产
  const now = new Date();
  const months12: string[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months12.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  const netSeries = engine.netAssetSeries(months12, refDate);
  const netMap = new Map(netSeries.map((p) => [p.month, p.netWorth]));
  const monthlyTrend12 = months12.map((m) => {
    const s = engine.summarizeRange(`${m}-01`, `${m}-31`);
    return { month: m, income: s.income, expense: s.expense, balance: s.balance, netWorth: netMap.get(m) ?? 0 };
  });

  const monthSummary = engine.summarizeRange(monthRange[0], monthRange[1]);
  const yearSummary = engine.summarizeRange(yearRange[0], yearRange[1]);

  const topList = (map: Map<string, number>, limit = 10) =>
    [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([category, amount]) => ({ category, amount }));

  const rates: Record<string, number> = { [engine.baseCurrency]: 1 };
  for (const [code, info] of Object.entries(settings.finance?.rates ?? {})) {
    rates[code] = info.rate;
  }

  const recent = [...items]
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))
    .slice(0, 20)
    .map((item) => ({
      id: item.id,
      date: item.date,
      time: item.time,
      type: item.type,
      category: item.category,
      subcategory: item.subcategory,
      account: item.account,
      targetAccount: item.targetAccount,
      nativeAmount: engine.nativeAmount(item),
      currency: item.currency ?? engine.baseCurrency,
      rate: item.rate ?? 1,
      baseAmount: item.amount,
      ...(item.type === "转账" ? { amountIn: engine.transferInNative(item) } : {}),
      title: item.title,
      member: item.member,
      store: item.store,
      project: item.project,
      note: item.note
    }));

  const summaryPayload = {
    schemaVersion: "3.0",
    updatedAt: new Date().toISOString(),
    ledgerName: settings.bookName || "主账本",
    folder,
    baseCurrency: engine.baseCurrency,
    totalRecords: items.length,
    rates,
    totals: {
      totalAssets: assets.totalAssets,
      liability: assets.liability,
      netWorth: assets.netWorth,
      cash: assets.cash,
      invest: assets.invest,
      domestic: assets.domestic,
      overseas: assets.overseas
    },
    accounts: [...assets.accounts.values()].map((a) => ({
      name: a.name,
      group: a.group,
      currency: a.currency,
      nativeBalance: a.native,
      baseBalance: a.base,
      rate: a.rate,
      hidden: a.hidden
    })),
    periods: {
      today: sumOf(todayRange),
      thisWeek: sumOf(weekRange),
      thisMonth: sumOf(monthRange),
      lastMonth: sumOf(lastMonthRange),
      thisYear: sumOf(yearRange),
      lastYear: sumOf(lastYearRange)
    },
    insights: {
      expenseMoMPct: insights.expenseMoMPct,
      incomeMoMPct: insights.incomeMoMPct,
      savingRateYear: insights.savingRateYear,
      dailyAvgExpenseMonth: insights.dailyAvgExpenseMonth,
      budgetTotal: insights.budgetTotal,
      budgetUsed: insights.budgetUsed,
      budgetRemaining: insights.budgetRemaining,
      dailyAllowance: insights.dailyAllowance,
      exposures: insights.exposures
    },
    monthlyTrend12,
    topExpenseCategoriesMonth: topList(monthSummary.byCategory),
    topExpenseCategoriesYear: topList(yearSummary.byCategory),
    recentTransactions: recent
  };

  try {
    await adapter.write(normalizePath(`${folder}/summary.json`), JSON.stringify(summaryPayload, null, 2));
    await adapter.write(normalizePath(`${folder}/AI_GUIDE.md`), buildAiGuide(settings, folder, engine.baseCurrency, rates, items.length));
  } catch {
    // 忽略只读环境或权限问题
  }
}

function buildAiGuide(
  settings: BookkeepingSettings,
  folder: string,
  baseCurrency: string,
  rates: Record<string, number>,
  totalRecords: number
): string {
  const accountLines = settings.accounts
    .map((a) => `| ${a.name} | ${a.group ?? "现金账户"} | ${a.currency ?? baseCurrency} |`)
    .join("\n");

  const expCats = settings.categories.map((cat) => {
    const subs = settings.subcategories?.[`expense:${cat}`] ?? [];
    return `- **${cat}**${subs.length ? `：${subs.join("、")}` : ""}`;
  }).join("\n");

  const incCats = settings.incomeCategories.map((cat) => {
    const subs = settings.subcategories?.[`income:${cat}`] ?? [];
    return `- **${cat}**${subs.length ? `：${subs.join("、")}` : ""}`;
  }).join("\n");

  const rateLines = Object.entries(rates)
    .map(([code, r]) => `- \`${code}\` → \`${baseCurrency}\`: **${r}**`)
    .join("\n");

  return `# Suiji 账本 AI 操作指南（${settings.bookName || "主账本"}）

> 本文件由 Suiji v${PLUGIN_VERSION} 自动同步生成，供 AI Agent 直接查询与记账使用。当前共有 **${totalRecords}** 笔账目。

## 一、AI 查询数据（优先读 summary.json）

1. **聚合查询（总资产/账户余额/本月本年收支/趋势/近20笔）**：
   直接读取 \`${folder}/summary.json\`，全部指标已按随手记官方口径预计算完毕，零误差、毫秒级响应。
2. **明细检索与复杂统计**：
   读取 \`${folder}/records.csv\`（UTF-8 with BOM，标准 18 列逗号分隔）：
   \`账目ID,交易类型,日期,时刻,一级分类,二级分类,账户,目标账户,金额,币种,汇率,本位币金额,成员,商家,项目,备注,标签,附件\`
   - \`金额\` = 账户**原币**金额
   - \`本位币金额\` = 折合 ${baseCurrency} 金额（收支统计严格以此列为准）
   - \`备注\` (P列) 为唯一说明字段（原 M 列“内容”已无损合并至 \`备注\`）。
   - 若为跨币种转账，转入账户实收原币金额记录在 \`${folder}/config.json\` 的 \`transferIns[账目ID]\` 中。

## 二、AI 自动记账（推荐：追加到 inbox.jsonl）

**强烈推荐不要直接手改 \`records.csv\`**，只需向 \`${folder}/inbox.jsonl\` 追加一行 JSON（NDJSON 格式），Suiji 插件在启动或文件变化时会自动校验、计算汇率/本位币、写入 \`records.csv\` 与 \`transferIns\`、更新 \`summary.json\`，并将已处理行归档至 \`.backups/inbox-processed.jsonl\`。

### JSONL 字段说明
- \`amount\` *(必填, number)*：原币金额（\`余额变更\`/\`债权变更\`可为负数）
- \`account\` *(必填, string)*：账户名（必须来自下方合法账户表）
- \`type\` *(可选, string)*：\`支出\`(默认) / \`收入\` / \`转账\` / \`代付\` / \`借入\` / \`借出\` / \`还款\` / \`收债\` / \`余额变更\` / \`债权变更\`
- \`targetAccount\` *(转账必填)*：转入账户名
- \`amountIn\` *(跨币种转账推荐)*：转入账户实收原币金额
- \`rate\` *(外币强烈推荐)*：当笔成交汇率（1 外币 = ? ${baseCurrency}）；不填则自动使用全局基准汇率
- \`baseAmount\` *(可选)*：折合 ${baseCurrency} 金额（若提供且未填 \`rate\`，会自动反算当笔汇率）
- \`date\` *(可选)*：\`YYYY-MM-DD\`，默认今天
- \`time\` *(可选)*：\`HH:mm\`，默认当前时刻
- \`category\` / \`subcategory\`：一级分类 / 二级分类
- \`note\` / \`member\` / \`store\` / \`project\` / \`tags\`（注：兼容历史 \`title\` 字段，若同时提供将自动无损合并入 \`note\`）

### 示例（可直接复制追加到 \`inbox.jsonl\`）
\`\`\`jsonl
{"date":"${today()}","type":"支出","account":"支付宝","amount":45.5,"category":"食品酒水","subcategory":"午餐","member":"本人","store":"美团","note":"工作餐"}
{"date":"${today()}","type":"收入","account":"外币账户","amount":16000,"rate":1.91,"category":"职业收入","subcategory":"工资收入","member":"本人","note":"本月工资"}
{"date":"${today()}","type":"转账","account":"外币账户","targetAccount":"储蓄卡","amount":10000,"rate":1.77737,"amountIn":18800,"note":"跨境转账"}
\`\`\`

## 三、合法枚举词典（严格匹配）

### 1. 账户与币种
| 账户名称 | 账户组 | 币种 |
|---|---|---|
${accountLines}

### 2. 基准汇率（${baseCurrency}）
${rateLines}

### 3. 支出分类（一级 → 二级）
${expCats || "- （暂无）"}

### 4. 收入分类（一级 → 二级）
${incCats || "- （暂无）"}

### 5. 成员 / 商家 / 项目
- **成员**：${settings.members.join("、") || "无"}
- **商家**：${settings.stores.join("、") || "无"}
- **项目**：${settings.projects.join("、") || "无"}
`;
}

/** 解析并入账 <ledgerFolder>/inbox.jsonl */
export async function processInbox(store: TransactionStore, settings: BookkeepingSettings, app: App): Promise<InboxProcessResult> {
  if (settings.aiBridgeEnabled === false) return { ingested: 0, failed: 0 };
  const adapter = app.vault.adapter;
  if (!adapter?.exists || !adapter?.read || !adapter?.write) return { ingested: 0, failed: 0 };

  const folder = store.folder;
  const inboxPath = normalizePath(`${folder}/inbox.jsonl`);
  if (!(await adapter.exists(inboxPath))) return { ingested: 0, failed: 0 };

  const raw = await adapter.read(inboxPath);
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { ingested: 0, failed: 0 };
  const snapshotLines = [...lines];

  const baseCurrency = settings.finance?.baseCurrency || "CNY";
  const drafts: TransactionDraft[] = [];
  const okLines: string[] = [];
  const errorLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const type = typeof obj.type === "string" && VALID_TYPES.has(obj.type) ? obj.type : "支出";
      const date = obj.date ? normalizeDate(String(obj.date)) : today();
      if (!date) throw new Error(`日期无效: ${String(obj.date)}`);
      const time = typeof obj.time === "string" && /^\d{1,2}:\d{2}/.test(obj.time) ? obj.time.slice(0, 5).padStart(5, "0") : currentTime();
      const account = String(obj.account ?? settings.defaultAccount ?? "");
      if (!account) throw new Error("缺少账户 account");
      const targetAccount = type === "转账" ? String(obj.targetAccount ?? "") : "";
      if (type === "转账" && (!targetAccount || targetAccount === account)) throw new Error("转账目标账户无效");

      const nativeAmount = Number(obj.amount);
      if (!Number.isFinite(nativeAmount)) throw new Error("金额 amount 无效");
      const isDelta = type === "余额变更" || type === "债权变更";
      if (!isDelta && nativeAmount <= 0) throw new Error("金额 amount 必须大于 0");

      const currency = typeof obj.currency === "string" && obj.currency.trim()
        ? obj.currency.trim().toUpperCase()
        : store.accountCurrency(account);

      let rate = currency === baseCurrency ? 1 : store.rateOf(currency);
      if (typeof obj.rate === "number" && Number.isFinite(obj.rate) && obj.rate > 0) {
        rate = currency === baseCurrency ? 1 : obj.rate;
      } else if (typeof obj.baseAmount === "number" && Number.isFinite(obj.baseAmount) && obj.baseAmount > 0 && nativeAmount > 0 && currency !== baseCurrency) {
        rate = Number((obj.baseAmount / nativeAmount).toFixed(6));
      }

      const baseAmount = typeof obj.baseAmount === "number" && Number.isFinite(obj.baseAmount)
        ? roundMoney(obj.baseAmount)
        : roundMoney(nativeAmount * rate);

      const amountInRaw = obj.amountIn ?? obj.nativeAmountIn;
      const nativeAmountIn = typeof amountInRaw === "number" && Number.isFinite(amountInRaw) && amountInRaw >= 0
        ? roundMoney(amountInRaw)
        : undefined;
      const inCur = targetAccount ? store.accountCurrency(targetAccount) : baseCurrency;

      const isNeutral = type === "转账" || isDelta;
      const defaultCat = store.typeEffect(type) === "positive"
        ? (settings.defaultIncomeCategory || settings.incomeCategories[0] || "其他收入")
        : (settings.defaultCategory || settings.categories[0] || "未分类");
      const category = isNeutral ? "" : String(obj.category ?? defaultCat);
      const subcategory = isNeutral ? "" : String(obj.subcategory ?? "");
      const note = mergeLegacyTitleAndNote(String(obj.title ?? ""), String(obj.note ?? ""), { type, category, subcategory });
      const title = note || subcategory || category || type;
      const tags = Array.isArray(obj.tags)
        ? obj.tags.map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean)
        : [];

      const finance: TransactionDraft["finance"] = (currency !== baseCurrency || typeof nativeAmountIn === "number")
        ? {
          currency,
          baseCurrency,
          nativeAmount: roundMoney(nativeAmount),
          rate,
          rateDate: date,
          rateSource: "manual",
          ...(typeof nativeAmountIn === "number" ? { nativeAmountIn, rateIn: store.rateOf(inCur) } : {})
        }
        : undefined;

      drafts.push({
        date,
        time,
        type,
        necessity: "非必需",
        category,
        subcategory,
        member: String(obj.member ?? ""),
        store: String(obj.store ?? ""),
        project: String(obj.project ?? ""),
        account,
        targetAccount,
        title,
        amount: roundMoney(nativeAmount),
        expression: "",
        currency,
        rate,
        baseAmount,
        note,
        tags,
        attachments: [],
        customValues: {},
        finance
      });
      okLines.push(line);
    } catch (error) {
      errorLines.push(`[${new Date().toISOString()}] Line ${i + 1}: ${error instanceof Error ? error.message : String(error)} | RAW: ${line}`);
    }
  }

  if (drafts.length) {
    await store.createMany(drafts);
  }

  // 归档已处理行，记录错误行，清空收件箱
  try {
    const backupDir = normalizePath(`${folder}/.backups`);
    if (adapter.mkdir && !(await adapter.exists(backupDir))) await adapter.mkdir(backupDir);
    if (okLines.length) {
      const processedPath = normalizePath(`${backupDir}/inbox-processed.jsonl`);
      const prev = (await adapter.exists(processedPath)) ? await adapter.read(processedPath) : "";
      await adapter.write(processedPath, `${prev}${prev && !prev.endsWith("\n") ? "\n" : ""}${okLines.join("\n")}\n`);
    }
    if (errorLines.length) {
      const errPath = normalizePath(`${folder}/inbox-errors.log`);
      const prevErr = (await adapter.exists(errPath)) ? await adapter.read(errPath) : "";
      await adapter.write(errPath, `${prevErr}${prevErr && !prevErr.endsWith("\n") ? "\n" : ""}${errorLines.join("\n")}\n`);
    }
    // 安全清理收件箱：仅移除本次已处理的快照行，保留并发窗口期内新追加的行
    let remaining: string[] = [];
    try {
      const latestRaw = (await adapter.exists(inboxPath)) ? await adapter.read(inboxPath) : "";
      const latestLines = latestRaw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const matchesPrefix = latestLines.length >= snapshotLines.length
        && snapshotLines.every((line, idx) => latestLines[idx] === line);
      if (matchesPrefix) {
        remaining = latestLines.slice(snapshotLines.length);
      } else if (latestLines.length) {
        const consumedCounts = new Map<string, number>();
        for (const s of snapshotLines) consumedCounts.set(s, (consumedCounts.get(s) ?? 0) + 1);
        for (const l of latestLines) {
          const left = consumedCounts.get(l) ?? 0;
          if (left > 0) consumedCounts.set(l, left - 1);
          else remaining.push(l);
        }
      }
    } catch {
      remaining = [];
    }
    await adapter.write(inboxPath, remaining.length ? `${remaining.join("\n")}\n` : "");
  } catch {
    // ignore archive error
  }

  return { ingested: drafts.length, failed: errorLines.length };
}

export type { Transaction };
