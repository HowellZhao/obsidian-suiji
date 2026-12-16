// 统一核算引擎：全插件唯一口径真相源（单次 O(N) 扫描，支持大数据量毫秒级计算）
import type { AccountConfig, AccountGroup, BookkeepingSettings, Transaction, TransactionDraft, TypeEffect } from "./types";
import { ACCOUNT_GROUPS } from "./types";
import { roundMoney, today } from "./utils";

export interface AccountBalanceInfo {
  name: string;
  group: AccountGroup;
  currency: string;
  rate: number;
  native: number;
  base: number;
  hidden: boolean;
}

export interface AssetSummary {
  totalAssets: number;
  liability: number;
  netWorth: number;
  cash: number;
  invest: number;
  domestic: number;
  overseas: number;
  byGroup: Map<AccountGroup, number>;
  accounts: Map<string, AccountBalanceInfo>;
}

export interface NetAssetPoint {
  month: string;
  assets: number;
  liabilities: number;
  netWorth: number;
}

export interface ReconcileRow {
  date: string;
  inflow: number;
  outflow: number;
  net: number;
  balance: number;
  count: number;
}

export interface ReconcileResult {
  account: string;
  currency: string;
  opening: number;
  closing: number;
  totalInflow: number;
  totalOutflow: number;
  rows: ReconcileRow[];
}

export interface RangeSummary {
  income: number;
  expense: number;
  balance: number;
  count: number;
  incomeCount: number;
  expenseCount: number;
  transferCount: number;
  byCategory: Map<string, number>;
  byIncomeCategory: Map<string, number>;
  bySubcategory: Map<string, { category: string; subcategory: string; amount: number; count: number }>;
  byIncomeSubcategory: Map<string, { category: string; subcategory: string; amount: number; count: number }>;
  byAccount: Map<string, { inflow: number; outflow: number; count: number }>;
  byMember: Map<string, { income: number; expense: number; count: number }>;
  byStore: Map<string, { expense: number; count: number }>;
  byProject: Map<string, { inflow: number; outflow: number; transfer: number; count: number }>;
  byDay: Map<string, { income: number; expense: number; net: number; count: number }>;
}

export interface CurrencyExposure {
  currency: string;
  nativeTotal: number;
  baseTotal: number;
  rate: number;
  accounts: string[];
}

export interface FinancialInsights {
  monthRange: [string, string];
  lastMonthRange: [string, string];
  thisMonth: { income: number; expense: number; balance: number; count: number };
  lastMonth: { income: number; expense: number; balance: number; count: number };
  lastMonthSamePeriod: { from: string; to: string; income: number; expense: number; balance: number };
  thisYear: { income: number; expense: number; balance: number; count: number };
  lastYearSamePeriod: { income: number; expense: number; balance: number };
  expenseMoMPct: number | null;
  incomeMoMPct: number | null;
  savingRateYear: number | null;
  dailyAvgExpenseMonth: number;
  budgetTotal: number;
  budgetUsed: number;
  budgetRemaining: number;
  dailyAllowance: number | null;
  exposures: CurrencyExposure[];
}

export interface FrequencyRanks {
  expenseCategories: string[];
  incomeCategories: string[];
  subcategories: Record<string, string[]>;
  accounts: string[];
  members: string[];
  stores: string[];
  projects: string[];
}

function dateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseLocalDate(iso: string): Date {
  const [y = 2026, m = 1, d = 1] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export class LedgerEngine {
  readonly baseCurrency: string;
  private readonly sorted: Transaction[];
  private readonly accountMap = new Map<string, AccountConfig>();

  constructor(
    transactions: Transaction[],
    private readonly settings: BookkeepingSettings
  ) {
    this.baseCurrency = settings.finance?.baseCurrency || "CNY";
    this.sorted = [...transactions].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    for (const acc of settings.accounts) {
      this.accountMap.set(acc.name, acc);
    }
  }

  typeEffect(type: string): TypeEffect {
    return this.settings.typeEffects[type] ?? "negative";
  }

  rateOf(currency: string): number {
    if (!currency || currency === this.baseCurrency) return 1;
    const rate = this.settings.finance?.rates?.[currency]?.rate;
    return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  accountCurrency(accountName: string): string {
    return this.accountMap.get(accountName)?.currency ?? this.baseCurrency;
  }

  nativeAmount(item: Transaction): number {
    return item.finance?.nativeAmount ?? item.amount;
  }

  /** 精确未舍入本位币金额（消除逐行四舍五入累加的 0.01 分钱偏差） */
  exactBaseAmount(item: Transaction): number {
    const cur = item.finance?.currency ?? item.currency ?? this.baseCurrency;
    if (cur && cur !== this.baseCurrency) {
      const native = this.nativeAmount(item);
      const rate = item.finance?.rate ?? item.rate ?? 1;
      const exact = native * rate;
      if (Math.abs(roundMoney(exact) - item.amount) <= 0.02) {
        return exact;
      }
    }
    return item.amount;
  }

  /** 生成连续不跳月的 YYYY-MM 序列 */
  static continuousMonths(fromMonth: string, toMonth: string): string[] {
    if (!/^\d{4}-\d{2}$/.test(fromMonth) || !/^\d{4}-\d{2}$/.test(toMonth) || fromMonth > toMonth) return [];
    let [y, m] = fromMonth.split("-").map(Number) as [number, number];
    const [endY, endM] = toMonth.split("-").map(Number) as [number, number];
    const result: string[] = [];
    for (let guard = 0; guard < 600; guard++) {
      result.push(`${y}-${String(m).padStart(2, "0")}`);
      if (y === endY && m === endM) break;
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return result;
  }

  transferInNative(item: Transaction): number {
    const explicit = item.finance?.nativeAmountIn ?? this.settings.transferIns?.[item.id];
    if (typeof explicit === "number" && Number.isFinite(explicit)) return explicit;
    const outNative = this.nativeAmount(item);
    const outCur = item.finance?.currency ?? item.currency ?? this.baseCurrency;
    const inCur = item.targetAccount ? this.accountCurrency(item.targetAccount) : this.baseCurrency;
    if (outCur === inCur) return outNative;
    return roundMoney(outNative * this.rateOf(outCur) / (this.rateOf(inCur) || 1));
  }

  /** 单次 O(N) 扫描计算截至指定日期的全部已配置账户余额 */
  accountBalancesAt(upToDate = today()): Map<string, AccountBalanceInfo> {
    const nativeMap = new Map<string, number>();
    for (const acc of this.settings.accounts) {
      nativeMap.set(acc.name, Number(acc.initialBalance) || 0);
    }
    for (const item of this.sorted) {
      if (item.date > upToDate) break;
      const native = this.nativeAmount(item);
      if (item.type === "转账") {
        if (nativeMap.has(item.account)) {
          nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) - native);
        }
        if (item.targetAccount && nativeMap.has(item.targetAccount)) {
          nativeMap.set(item.targetAccount, (nativeMap.get(item.targetAccount) ?? 0) + this.transferInNative(item));
        }
      } else if (item.type === "余额变更" || item.type === "债权变更") {
        if (nativeMap.has(item.account)) {
          nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) + native);
        }
      } else if (nativeMap.has(item.account)) {
        const eff = this.typeEffect(item.type);
        if (eff === "positive") nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) + native);
        else if (eff === "negative") nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) - native);
      }
    }
    const result = new Map<string, AccountBalanceInfo>();
    for (const acc of this.settings.accounts) {
      const currency = acc.currency ?? this.baseCurrency;
      const rate = this.rateOf(currency);
      const native = roundMoney(nativeMap.get(acc.name) ?? 0);
      const base = roundMoney(native * rate);
      result.set(acc.name, {
        name: acc.name,
        group: acc.group ?? "现金账户",
        currency,
        rate,
        native,
        base,
        hidden: Boolean(acc.hidden)
      });
    }
    return result;
  }

  /** 截至指定日期的资产负债汇总（与随手记网页版零差异） */
  assetSummary(upToDate = today()): AssetSummary {
    const accounts = this.accountBalancesAt(upToDate);
    let cash = 0;
    let invest = 0;
    let liability = 0;
    let domestic = 0;
    let overseas = 0;
    const byGroup = new Map<AccountGroup, number>();
    for (const g of ACCOUNT_GROUPS) byGroup.set(g, 0);

    for (const info of accounts.values()) {
      byGroup.set(info.group, roundMoney((byGroup.get(info.group) ?? 0) + info.base));
      if (info.group === "负债账户" || info.group === "信用账户") {
        if (info.base <= 0) {
          liability = roundMoney(liability + Math.abs(info.base));
        } else {
          cash = roundMoney(cash + info.base);
          if (info.currency === this.baseCurrency) domestic = roundMoney(domestic + info.base);
          else overseas = roundMoney(overseas + info.base);
        }
      } else {
        if (info.group === "投资账户" || info.group === "保险账户") invest = roundMoney(invest + info.base);
        else cash = roundMoney(cash + info.base);
        if (info.currency === this.baseCurrency) domestic = roundMoney(domestic + info.base);
        else overseas = roundMoney(overseas + info.base);
      }
    }

    const totalAssets = roundMoney(cash + invest);
    const netWorth = roundMoney(totalAssets - liability);
    return { totalAssets, liability, netWorth, cash, invest, domestic, overseas, byGroup, accounts };
  }

  /** 单次 O(N) 正向游标计算逐月净资产走势（含期初余额，按原币累计×汇率折本币） */
  netAssetSeries(months: string[], maxDate = today()): NetAssetPoint[] {
    const ordered = [...months].sort();
    const nativeMap = new Map<string, number>();
    for (const acc of this.settings.accounts) {
      nativeMap.set(acc.name, Number(acc.initialBalance) || 0);
    }

    let cursor = 0;
    const points: NetAssetPoint[] = [];
    const currentMonthKey = maxDate.slice(0, 7);

    for (const month of ordered) {
      const capDate = month === currentMonthKey ? maxDate : `${month}-31`;
      while (cursor < this.sorted.length) {
        const item = this.sorted[cursor]!;
        if (item.date > maxDate || item.date > capDate || item.date.slice(0, 7) > month) break;
        cursor++;
        const native = this.nativeAmount(item);
        if (item.type === "转账") {
          if (nativeMap.has(item.account)) nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) - native);
          if (item.targetAccount && nativeMap.has(item.targetAccount)) {
            nativeMap.set(item.targetAccount, (nativeMap.get(item.targetAccount) ?? 0) + this.transferInNative(item));
          }
        } else if (item.type === "余额变更" || item.type === "债权变更") {
          if (nativeMap.has(item.account)) nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) + native);
        } else if (nativeMap.has(item.account)) {
          const eff = this.typeEffect(item.type);
          if (eff === "positive") nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) + native);
          else if (eff === "negative") nativeMap.set(item.account, (nativeMap.get(item.account) ?? 0) - native);
        }
      }

      let assets = 0;
      let liabilities = 0;
      for (const acc of this.settings.accounts) {
        const native = roundMoney(nativeMap.get(acc.name) ?? 0);
        const base = roundMoney(native * this.rateOf(acc.currency ?? this.baseCurrency));
        const group = acc.group ?? "现金账户";
        if (group === "负债账户" || group === "信用账户") {
          if (base <= 0) liabilities = roundMoney(liabilities + Math.abs(base));
          else assets = roundMoney(assets + base);
        } else {
          assets = roundMoney(assets + base);
        }
      }
      points.push({ month, assets, liabilities, netWorth: roundMoney(assets - liabilities) });
    }
    return points;
  }

  /** 单账户精准对账（原币口径，修复期初日期包含当天与跨币种转入 Bug） */
  reconcileAccount(account: string, from: string, to: string): ReconcileResult {
    const acc = this.accountMap.get(account);
    const currency = acc?.currency ?? this.baseCurrency;
    let running = roundMoney(Number(acc?.initialBalance) || 0);
    let opening = running;
    let openingCaptured = false;
    let totalInflow = 0;
    let totalOutflow = 0;
    const byDay = new Map<string, { inflow: number; outflow: number; count: number }>();

    for (const item of this.sorted) {
      if (item.date > to) break;
      const involves = item.account === account || (item.type === "转账" && item.targetAccount === account);
      if (!involves) continue;

      if (!openingCaptured && item.date >= from) {
        opening = roundMoney(running);
        openingCaptured = true;
      }

      let inflow = 0;
      let outflow = 0;
      const native = this.nativeAmount(item);
      if (item.type === "转账") {
        if (item.account === account) {
          if (native >= 0) outflow += native;
          else inflow += Math.abs(native);
        }
        if (item.targetAccount === account) {
          const tIn = this.transferInNative(item);
          if (tIn >= 0) inflow += tIn;
          else outflow += Math.abs(tIn);
        }
      } else if (item.type === "余额变更" || item.type === "债权变更") {
        if (native >= 0) inflow += native;
        else outflow += Math.abs(native);
      } else {
        const eff = this.typeEffect(item.type);
        if (eff === "positive") {
          if (native >= 0) inflow += native;
          else outflow += Math.abs(native);
        } else if (eff === "negative") {
          if (native >= 0) outflow += native;
          else inflow += Math.abs(native);
        }
      }

      running = roundMoney(running + inflow - outflow);

      if (item.date >= from) {
        totalInflow = roundMoney(totalInflow + inflow);
        totalOutflow = roundMoney(totalOutflow + outflow);
        const day = byDay.get(item.date) ?? { inflow: 0, outflow: 0, count: 0 };
        day.inflow = roundMoney(day.inflow + inflow);
        day.outflow = roundMoney(day.outflow + outflow);
        day.count += 1;
        byDay.set(item.date, day);
      }
    }
    if (!openingCaptured) opening = roundMoney(running);

    const rows: ReconcileRow[] = [];
    let bal = opening;
    for (const day of [...byDay.keys()].sort()) {
      const entry = byDay.get(day)!;
      const net = roundMoney(entry.inflow - entry.outflow);
      bal = roundMoney(bal + net);
      rows.push({
        date: day,
        inflow: entry.inflow,
        outflow: entry.outflow,
        net,
        balance: bal,
        count: entry.count
      });
    }
    return {
      account,
      currency,
      opening,
      closing: rows.length ? rows[rows.length - 1]!.balance : opening,
      totalInflow,
      totalOutflow,
      rows
    };
  }

  /** 尊重 monthStartDay 与 calendarWeekStart 的周期计算 */
  periodRange(kind: "today" | "this-week" | "this-month" | "last-month" | "this-year" | "last-year", refDate = today()): [string, string] {
    const ref = parseLocalDate(refDate);
    if (kind === "today") return [refDate, refDate];
    if (kind === "this-week") {
      const weekStart = this.settings.calendarWeekStart === "monday" ? 1 : 0;
      const diff = (ref.getDay() - weekStart + 7) % 7;
      const start = new Date(ref);
      start.setDate(ref.getDate() - diff);
      return [dateStr(start), refDate];
    }
    if (kind === "this-year") return [`${ref.getFullYear()}-01-01`, refDate];
    if (kind === "last-year") return [`${ref.getFullYear() - 1}-01-01`, `${ref.getFullYear() - 1}-12-31`];

    const startDay = Math.min(28, Math.max(1, this.settings.monthStartDay || 1));
    if (startDay === 1) {
      if (kind === "this-month") return [`${refDate.slice(0, 7)}-01`, refDate];
      const prev = new Date(ref.getFullYear(), ref.getMonth() - 1, 1);
      const prevEnd = new Date(ref.getFullYear(), ref.getMonth(), 0);
      return [dateStr(prev), dateStr(prevEnd)];
    }

    // 自定义月起始日（如每月 10 号发薪日）
    let cycleStartYear = ref.getFullYear();
    let cycleStartMonth = ref.getMonth();
    if (ref.getDate() < startDay) {
      cycleStartMonth -= 1;
      if (cycleStartMonth < 0) { cycleStartMonth = 11; cycleStartYear -= 1; }
    }
    const thisStart = new Date(cycleStartYear, cycleStartMonth, startDay);
    if (kind === "this-month") {
      return [dateStr(thisStart), refDate];
    }
    const lastStart = new Date(cycleStartYear, cycleStartMonth - 1, startDay);
    const lastEnd = new Date(thisStart);
    lastEnd.setDate(lastEnd.getDate() - 1);
    return [dateStr(lastStart), dateStr(lastEnd)];
  }

  /** 按给定月份 (YYYY-MM) 返回尊重 monthStartDay 的预算周期起止日期 */
  cycleRangeForMonth(ym: string): [string, string] {
    const match = /^(\d{4})-(\d{2})$/.exec(ym);
    if (!match) return [`${ym}-01`, `${ym}-31`];
    const year = Number(match[1]);
    const month = Number(match[2]);
    const startDay = Math.min(28, Math.max(1, this.settings.monthStartDay || 1));
    if (startDay <= 1) {
      const lastDay = new Date(year, month, 0).getDate();
      return [`${ym}-01`, `${ym}-${String(lastDay).padStart(2, "0")}`];
    }
    const start = new Date(year, month - 1, startDay);
    const end = new Date(year, month, startDay - 1);
    return [dateStr(start), dateStr(end)];
  }

  /** 按日期范围与可选过滤器聚合统计（本位币精确累加后出口舍入，保留负值冲销语义） */
  summarizeRange(from: string, to: string, predicate?: (item: Transaction) => boolean): RangeSummary {
    let incomeRaw = 0;
    let expenseRaw = 0;
    let count = 0;
    let incomeCount = 0;
    let expenseCount = 0;
    let transferCount = 0;

    const byCategory = new Map<string, number>();
    const byIncomeCategory = new Map<string, number>();
    const bySubcategory = new Map<string, { category: string; subcategory: string; amount: number; count: number }>();
    const byIncomeSubcategory = new Map<string, { category: string; subcategory: string; amount: number; count: number }>();
    const byAccount = new Map<string, { inflow: number; outflow: number; count: number }>();
    const byMember = new Map<string, { income: number; expense: number; count: number }>();
    const byStore = new Map<string, { expense: number; count: number }>();
    const byProject = new Map<string, { inflow: number; outflow: number; transfer: number; count: number }>();
    const byDay = new Map<string, { income: number; expense: number; net: number; count: number }>();

    const touchAccount = (acc: string, inflow: number, outflow: number): void => {
      if (!acc) return;
      const entry = byAccount.get(acc) ?? { inflow: 0, outflow: 0, count: 0 };
      entry.inflow += inflow;
      entry.outflow += outflow;
      entry.count += 1;
      byAccount.set(acc, entry);
    };

    for (const item of this.sorted) {
      if (item.date < from) continue;
      if (item.date > to) break;
      if (predicate && !predicate(item)) continue;

      count += 1;
      const eff = this.typeEffect(item.type);
      const amt = this.exactBaseAmount(item);
      const dayEntry = byDay.get(item.date) ?? { income: 0, expense: 0, net: 0, count: 0 };
      dayEntry.count += 1;

      const memberKey = item.member || "未指定成员";
      const memberEntry = byMember.get(memberKey) ?? { income: 0, expense: 0, count: 0 };
      memberEntry.count += 1;

      if (item.type === "转账") {
        transferCount += 1;
        const inNative = this.transferInNative(item);
        const inCur = item.targetAccount ? this.accountCurrency(item.targetAccount) : this.baseCurrency;
        const inBase = inNative * this.rateOf(inCur);
        if (amt >= 0) touchAccount(item.account, 0, amt);
        else touchAccount(item.account, Math.abs(amt), 0);
        if (item.targetAccount) {
          if (inBase >= 0) touchAccount(item.targetAccount, inBase, 0);
          else touchAccount(item.targetAccount, 0, Math.abs(inBase));
        }
        if (item.project) {
          const proj = byProject.get(item.project) ?? { inflow: 0, outflow: 0, transfer: 0, count: 0 };
          proj.transfer += amt;
          proj.count += 1;
          byProject.set(item.project, proj);
        }
      } else if (eff === "positive") {
        incomeRaw += amt;
        incomeCount += 1;
        dayEntry.income += amt;
        dayEntry.net += amt;
        const cat = item.category || "其他收入";
        byIncomeCategory.set(cat, (byIncomeCategory.get(cat) ?? 0) + amt);
        const subKey = `${cat}|${item.subcategory || ""}`;
        const subEntry = byIncomeSubcategory.get(subKey) ?? { category: cat, subcategory: item.subcategory || "", amount: 0, count: 0 };
        subEntry.amount += amt;
        subEntry.count += 1;
        byIncomeSubcategory.set(subKey, subEntry);
        if (amt >= 0) touchAccount(item.account, amt, 0);
        else touchAccount(item.account, 0, Math.abs(amt));
        memberEntry.income += amt;
        if (item.project) {
          const proj = byProject.get(item.project) ?? { inflow: 0, outflow: 0, transfer: 0, count: 0 };
          proj.inflow += amt;
          proj.count += 1;
          byProject.set(item.project, proj);
        }
      } else if (eff === "negative") {
        expenseRaw += amt;
        expenseCount += 1;
        dayEntry.expense += amt;
        dayEntry.net -= amt;
        const cat = item.category || "未分类";
        byCategory.set(cat, (byCategory.get(cat) ?? 0) + amt);
        const subKey = `${cat}|${item.subcategory || ""}`;
        const subEntry = bySubcategory.get(subKey) ?? { category: cat, subcategory: item.subcategory || "", amount: 0, count: 0 };
        subEntry.amount += amt;
        subEntry.count += 1;
        bySubcategory.set(subKey, subEntry);
        if (amt >= 0) touchAccount(item.account, 0, amt);
        else touchAccount(item.account, Math.abs(amt), 0);
        memberEntry.expense += amt;
        const storeKey = item.store || "无商家";
        const storeEntry = byStore.get(storeKey) ?? { expense: 0, count: 0 };
        storeEntry.expense += amt;
        storeEntry.count += 1;
        byStore.set(storeKey, storeEntry);
        if (item.project) {
          const proj = byProject.get(item.project) ?? { inflow: 0, outflow: 0, transfer: 0, count: 0 };
          proj.outflow += amt;
          proj.count += 1;
          byProject.set(item.project, proj);
        }
      } else if (item.type === "余额变更" || item.type === "债权变更") {
        if (amt >= 0) touchAccount(item.account, amt, 0);
        else touchAccount(item.account, 0, Math.abs(amt));
      }

      byMember.set(memberKey, memberEntry);
      byDay.set(item.date, dayEntry);
    }

    for (const [k, v] of byCategory) byCategory.set(k, roundMoney(v));
    for (const [k, v] of byIncomeCategory) byIncomeCategory.set(k, roundMoney(v));
    for (const v of bySubcategory.values()) v.amount = roundMoney(v.amount);
    for (const v of byIncomeSubcategory.values()) v.amount = roundMoney(v.amount);
    for (const v of byAccount.values()) { v.inflow = roundMoney(v.inflow); v.outflow = roundMoney(v.outflow); }
    for (const v of byMember.values()) { v.income = roundMoney(v.income); v.expense = roundMoney(v.expense); }
    for (const v of byStore.values()) v.expense = roundMoney(v.expense);
    for (const v of byProject.values()) { v.inflow = roundMoney(v.inflow); v.outflow = roundMoney(v.outflow); v.transfer = roundMoney(v.transfer); }
    for (const v of byDay.values()) { v.income = roundMoney(v.income); v.expense = roundMoney(v.expense); v.net = roundMoney(v.net); }

    return {
      income: roundMoney(incomeRaw),
      expense: roundMoney(expenseRaw),
      balance: roundMoney(incomeRaw - expenseRaw),
      count,
      incomeCount,
      expenseCount,
      transferCount,
      byCategory,
      byIncomeCategory,
      bySubcategory,
      byIncomeSubcategory,
      byAccount,
      byMember,
      byStore,
      byProject,
      byDay
    };
  }

  /** 统计给定集合（已筛选流水）的收支汇总（精确累加后舍入，支持负数冲销） */
  summarizeItems(items: Transaction[]): { income: number; expense: number; balance: number; count: number; incomeCount: number; expenseCount: number } {
    let incomeRaw = 0;
    let expenseRaw = 0;
    let incomeCount = 0;
    let expenseCount = 0;
    for (const item of items) {
      const eff = this.typeEffect(item.type);
      const val = this.exactBaseAmount(item);
      if (eff === "positive") {
        incomeRaw += val;
        incomeCount++;
      } else if (eff === "negative") {
        expenseRaw += val;
        expenseCount++;
      }
    }
    return {
      income: roundMoney(incomeRaw),
      expense: roundMoney(expenseRaw),
      balance: roundMoney(incomeRaw - expenseRaw),
      count: items.length,
      incomeCount,
      expenseCount
    };
  }

  /** 计算本月总预算（优先本月分类预算合计，兼容 monthlyBudgets） */
  monthBudgetTotal(month = today().slice(0, 7)): number {
    const bases = this.settings.planning?.budgetBases ?? {};
    const catMap = bases[month] ?? {};
    const catSum = Object.values(catMap).reduce((sum, v) => sum + (Number(v) || 0), 0);
    if (catSum > 0) return roundMoney(catSum);
    return roundMoney(Number(this.settings.monthlyBudgets?.[month]) || 0);
  }

  /** 计算健康度与洞察指标（同进度同期环比、储蓄率、自定义月起始日剩余天数、外币敞口） */
  computeInsights(refDate = today()): FinancialInsights {
    const monthRange = this.periodRange("this-month", refDate);
    const lastMonthRange = this.periodRange("last-month", refDate);
    const yearRange = this.periodRange("this-year", refDate);
    const yearNum = Number(refDate.slice(0, 4));
    const lastYearSame: [string, string] = [`${yearNum - 1}-01-01`, `${yearNum - 1}${refDate.slice(4)}`];

    const tm = this.summarizeRange(monthRange[0], monthRange[1]);
    const lm = this.summarizeRange(lastMonthRange[0], lastMonthRange[1]);
    const ty = this.summarizeRange(yearRange[0], yearRange[1]);
    const lys = this.summarizeRange(lastYearSame[0], lastYearSame[1]);

    const ref = parseLocalDate(refDate);
    const monthStart = parseLocalDate(monthRange[0]);
    const daysElapsed = Math.max(1, Math.floor((ref.getTime() - monthStart.getTime()) / 86400000) + 1);

    // 上月同期（前 daysElapsed 天，避免月中拿 10 天和 30 天整月直接比对）
    const lmStart = parseLocalDate(lastMonthRange[0]);
    const lmSameEndDate = new Date(lmStart);
    lmSameEndDate.setDate(lmStart.getDate() + daysElapsed - 1);
    const lmSameEnd = dateStr(lmSameEndDate) <= lastMonthRange[1] ? dateStr(lmSameEndDate) : lastMonthRange[1];
    const lmSame = this.summarizeRange(lastMonthRange[0], lmSameEnd);

    const pct = (curr: number, prev: number): number | null => {
      if (prev <= 0.01) return null;
      return roundMoney(((curr - prev) / prev) * 100);
    };

    const startDay = Math.min(28, Math.max(1, this.settings.monthStartDay || 1));
    const nextCycleStart = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, startDay === 1 ? 1 : startDay);
    const cycleEnd = new Date(nextCycleStart);
    cycleEnd.setDate(nextCycleStart.getDate() - 1);
    const daysLeft = Math.max(1, Math.floor((cycleEnd.getTime() - ref.getTime()) / 86400000) + 1);

    const budgetTotal = this.monthBudgetTotal(refDate.slice(0, 7));
    const budgetUsed = tm.expense;
    const budgetRemaining = roundMoney(budgetTotal - budgetUsed);
    const dailyAllowance = budgetTotal > 0 ? roundMoney(Math.max(0, budgetRemaining) / daysLeft) : null;

    const assets = this.assetSummary(refDate);
    const expMap = new Map<string, CurrencyExposure>();
    for (const info of assets.accounts.values()) {
      if (info.currency === this.baseCurrency || Math.abs(info.native) < 0.01) continue;
      const existing = expMap.get(info.currency) ?? {
        currency: info.currency,
        nativeTotal: 0,
        baseTotal: 0,
        rate: info.rate,
        accounts: []
      };
      existing.nativeTotal = roundMoney(existing.nativeTotal + info.native);
      existing.baseTotal = roundMoney(existing.baseTotal + info.base);
      existing.accounts.push(info.name);
      expMap.set(info.currency, existing);
    }

    return {
      monthRange,
      lastMonthRange,
      thisMonth: { income: tm.income, expense: tm.expense, balance: tm.balance, count: tm.count },
      lastMonth: { income: lm.income, expense: lm.expense, balance: lm.balance, count: lm.count },
      lastMonthSamePeriod: { from: lastMonthRange[0], to: lmSameEnd, income: lmSame.income, expense: lmSame.expense, balance: lmSame.balance },
      thisYear: { income: ty.income, expense: ty.expense, balance: ty.balance, count: ty.count },
      lastYearSamePeriod: { income: lys.income, expense: lys.expense, balance: lys.balance },
      expenseMoMPct: pct(tm.expense, lmSame.expense),
      incomeMoMPct: pct(tm.income, lmSame.income),
      savingRateYear: ty.income > 0.01 ? roundMoney(((ty.income - ty.expense) / ty.income) * 100) : null,
      dailyAvgExpenseMonth: roundMoney(tm.expense / daysElapsed),
      budgetTotal,
      budgetUsed,
      budgetRemaining,
      dailyAllowance,
      exposures: [...expMap.values()].sort((a, b) => Math.abs(b.baseTotal) - Math.abs(a.baseTotal))
    };
  }

  /** 计算分类、二级分类、账户、成员、商家、项目按近180天加权使用频率排序 */
  frequencyRank(refDate = today()): FrequencyRanks {
    const cutoffDate = parseLocalDate(refDate);
    cutoffDate.setDate(cutoffDate.getDate() - 180);
    const cutoff = dateStr(cutoffDate);

    const expScore = new Map<string, number>();
    const incScore = new Map<string, number>();
    const subScore = new Map<string, Map<string, number>>();
    const accScore = new Map<string, number>();
    const memScore = new Map<string, number>();
    const storeScore = new Map<string, number>();
    const projScore = new Map<string, number>();

    const bump = (map: Map<string, number>, key: string, w: number): void => {
      if (!key) return;
      map.set(key, (map.get(key) ?? 0) + w);
    };

    for (const item of this.sorted) {
      const w = item.date >= cutoff ? 3 : 1;
      const eff = this.typeEffect(item.type);
      bump(accScore, item.account, w);
      if (item.targetAccount) bump(accScore, item.targetAccount, w);
      bump(memScore, item.member, w);
      bump(storeScore, item.store, w);
      bump(projScore, item.project, w);

      if (eff === "negative" && item.category) {
        bump(expScore, item.category, w);
        if (item.subcategory) {
          const k = `expense:${item.category}`;
          const m = subScore.get(k) ?? new Map<string, number>();
          bump(m, item.subcategory, w);
          subScore.set(k, m);
        }
      } else if (eff === "positive" && item.category) {
        bump(incScore, item.category, w);
        if (item.subcategory) {
          const k = `income:${item.category}`;
          const m = subScore.get(k) ?? new Map<string, number>();
          bump(m, item.subcategory, w);
          subScore.set(k, m);
        }
      }
    }

    const rankList = (base: string[], scores: Map<string, number>): string[] =>
      [...base].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));

    const subcategories: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(this.settings.subcategories ?? {})) {
      subcategories[k] = rankList(list, subScore.get(k) ?? new Map<string, number>());
    }

    return {
      expenseCategories: rankList(this.settings.categories, expScore),
      incomeCategories: rankList(this.settings.incomeCategories, incScore),
      subcategories,
      accounts: rankList(this.settings.accounts.filter((a) => !a.hidden).map((a) => a.name), accScore),
      members: rankList(this.settings.members, memScore),
      stores: rankList(this.settings.stores, storeScore),
      projects: rankList(this.settings.projects, projScore)
    };
  }

  /** 基于近期高频交易推荐智能快捷模板（不含余额变更/债权变更） */
  recommendTemplates(limit = 4): Array<{ name: string; draft: TransactionDraft }> {
    const recent = this.sorted.slice(-300).reverse();
    const groups = new Map<string, { count: number; sample: Transaction; amounts: number[] }>();
    for (const item of recent) {
      if (item.type !== "支出" && item.type !== "收入" && item.type !== "转账") continue;
      if (item.type !== "转账" && !item.category) continue;
      const key = `${item.type}|${item.category}|${item.subcategory}|${item.account}|${item.targetAccount}`;
      const existing = groups.get(key);
      const native = Math.abs(this.nativeAmount(item));
      if (existing) {
        existing.count++;
        existing.amounts.push(native);
      } else {
        groups.set(key, { count: 1, sample: item, amounts: [native] });
      }
    }

    const candidates = [...groups.values()]
      .filter((g) => g.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);

    return candidates.map(({ sample, amounts }) => {
      const firstAmt = amounts[0] ?? 0;
      const allSameAmt = amounts.every((a) => Math.abs(a - firstAmt) < 0.01);
      const cur = sample.currency || this.accountCurrency(sample.account);
      const rate = cur === this.baseCurrency ? 1 : (sample.finance?.rate ?? sample.rate ?? this.rateOf(cur));
      const amt = allSameAmt ? firstAmt : 0;
      const catLabel = sample.type === "转账"
        ? `${sample.account}→${sample.targetAccount}`
        : (sample.subcategory || sample.category);
      const name = sample.type === "转账" ? catLabel : `${catLabel}·${sample.account}`;
      return {
        name,
        draft: {
          date: today(),
          time: "12:00",
          type: sample.type,
          necessity: sample.necessity,
          category: sample.category,
          subcategory: sample.subcategory,
          member: sample.member,
          store: sample.store,
          project: sample.project,
          account: sample.account,
          targetAccount: sample.targetAccount,
          title: sample.title && sample.title !== sample.type ? sample.title : catLabel,
          amount: amt,
          expression: amt > 0 ? String(amt) : "",
          currency: cur,
          rate,
          baseAmount: roundMoney(amt * rate),
          note: sample.note === "无" ? "" : sample.note,
          tags: [...sample.tags],
          attachments: [],
          customValues: {},
          ...(cur !== this.baseCurrency ? {
            finance: { currency: cur, baseCurrency: this.baseCurrency, nativeAmount: amt, rate, rateDate: today(), rateSource: "manual" as const }
          } : {})
        }
      };
    });
  }

  /** 指定年份 12 个月的汇总摘要（按 12月 -> 1月倒序，供 PC 月度侧边栏展示） */
  yearMonthSummaries(year: number): Array<{ month: string; monthNum: number; income: number; expense: number; balance: number; count: number }> {
    const rows: Array<{ month: string; monthNum: number; income: number; expense: number; balance: number; count: number }> = [];
    for (let m = 12; m >= 1; m--) {
      const month = `${year}-${String(m).padStart(2, "0")}`;
      const s = this.summarizeRange(`${month}-01`, `${month}-31`);
      rows.push({ month, monthNum: m, income: s.income, expense: s.expense, balance: s.balance, count: s.count });
    }
    return rows;
  }

  /** 指定区间内最大单笔支出 */
  maxExpenseInRange(from: string, to: string): { amount: number; category: string; title: string; date: string } | null {
    let best: { amount: number; category: string; title: string; date: string } | null = null;
    for (const item of this.sorted) {
      if (item.date < from || item.date > to) continue;
      if (this.typeEffect(item.type) !== "negative") continue;
      if (item.amount > 0 && (!best || item.amount > best.amount)) {
        best = {
          amount: item.amount,
          category: item.subcategory || item.category || item.type,
          title: item.title || (item.note && item.note !== "无" ? item.note : "") || item.category || item.type,
          date: item.date
        };
      }
    }
    return best;
  }

  /** 净资产较上月月末变动额 */
  netWorthDeltaFromLastMonth(refDate = today()): number {
    const [y, m] = refDate.slice(0, 7).split("-").map(Number) as [number, number];
    const prevEndDate = new Date(y, m - 1, 0);
    const prevEnd = dateStr(prevEndDate);
    return roundMoney(this.assetSummary(refDate).netWorth - this.assetSummary(prevEnd).netWorth);
  }
}
