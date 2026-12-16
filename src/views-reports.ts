// 财务报表中心：10 类全图表化可下钻报表 + 统一 LedgerEngine 口径 + Markdown 财务复盘导出
import { App, Modal, Notice, TFile, normalizePath } from "obsidian";
import type BookkeepingPlugin from "./main";
import { ACCOUNT_GROUPS, type Transaction } from "./types";
import { currencySymbol, fmtMoney, fmtMoneyMasked, paletteColor } from "./ui-kit";
import { buildAreaLineChart, buildGroupedBarChart, buildInteractiveDonut, buildRankedHBars } from "./charts";
import { errorMessageZh, roundMoney, safeFolder, today } from "./utils";
import { LedgerEngine } from "./engine";

export type ReportKind = "daily" | "trend" | "cash" | "project" | "store" | "member" | "asset" | "netAssets" | "budget" | "compare";

const REPORT_TABS: Array<[ReportKind, string]> = [
  ["daily", "日常收支表"],
  ["trend", "收支趋势图"],
  ["cash", "资金流动表"],
  ["project", "项目汇总表"],
  ["store", "商家支出表"],
  ["member", "成员收支表"],
  ["asset", "资产负债表"],
  ["netAssets", "净资产趋势图"],
  ["budget", "收支预算表"],
  ["compare", "对账报表"]
];

interface ReportFilters {
  from: string;
  to: string;
  category: string;
  accounts: Set<string>;
  members: Set<string>;
  stores: Set<string>;
  projects: Set<string>;
}

export interface ReportsViewState {
  kind: ReportKind;
  filters: ReportFilters;
}

export class ReportsComponent {
  private kind: ReportKind = "daily";
  private filters: ReportFilters;
  private items: Transaction[] = [];
  private engine!: LedgerEngine;
  private tabsEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;

  constructor(private readonly plugin: BookkeepingPlugin, private readonly container: HTMLElement) {
    const month = today().slice(0, 7);
    this.filters = { from: `${month}-01`, to: today(), category: "", accounts: new Set(), members: new Set(), stores: new Set(), projects: new Set() };
  }

  exportState(): ReportsViewState {
    const f = this.filters;
    return {
      kind: this.kind,
      filters: {
        ...f,
        accounts: new Set(f.accounts),
        members: new Set(f.members),
        stores: new Set(f.stores),
        projects: new Set(f.projects)
      }
    };
  }

  restoreState(state: ReportsViewState): void {
    this.kind = state.kind;
    const f = state.filters;
    this.filters = {
      ...f,
      accounts: new Set(f.accounts),
      members: new Set(f.members),
      stores: new Set(f.stores),
      projects: new Set(f.projects)
    };
  }

  private get masked(): boolean {
    return Boolean(this.plugin.settings.privacyMode);
  }

  async render(): Promise<void> {
    try {
      this.items = await this.plugin.store.list();
      this.engine = await this.plugin.store.engine();
    } catch (error) {
      console.error("[suiji-reports] list error", error);
      return;
    }
    this.container.empty();
    this.container.addClass("suiji-reports");

    this.tabsEl = this.container.createDiv({ cls: "suiji-manage-tabs" });
    for (const [kind, label] of REPORT_TABS) {
      const button = this.tabsEl.createEl("button", { text: label });
      button.setAttribute("data-kind", kind);
      if (kind === this.kind) button.addClass("is-active");
      button.addEventListener("click", () => {
        this.kind = kind;
        this.refreshTabActive();
        this.renderBody();
      });
    }

    const bar = this.container.createDiv({ cls: "suiji-report-filterbar" });
    const primary = bar.createDiv({ cls: "suiji-report-filter-primary" });
    const preset = primary.createEl("select");
    for (const [value, label] of [["this-month", "本月"], ["last-month", "上月"], ["this-year", "本年"], ["last-year", "去年"], ["all", "全部时间"]] as const) {
      preset.createEl("option", { text: label, value });
    }
    const toggleBtn = primary.createEl("button", {
      cls: "suiji-filter-btn suiji-report-filter-toggle",
      attr: { type: "button" }
    });

    const from = primary.createEl("input", { type: "date", value: this.filters.from === "0000-01-01" ? "" : this.filters.from });
    from.addEventListener("change", () => { this.filters.from = from.value || "0000-01-01"; this.renderBody(); });
    primary.createSpan({ text: "~" });
    const to = primary.createEl("input", { type: "date", value: this.filters.to === "9999-12-31" ? "" : this.filters.to });
    to.addEventListener("change", () => { this.filters.to = to.value || today(); this.renderBody(); });

    const more = bar.createDiv({ cls: "suiji-report-filter-more" });

    const category = more.createEl("select");
    category.createEl("option", { text: "全部分类", value: "" });
    for (const parent of [...this.plugin.settings.categories, ...this.plugin.settings.incomeCategories]) {
      category.createEl("option", { text: parent, value: parent });
    }
    category.value = this.filters.category;
    category.addEventListener("change", () => { this.filters.category = category.value; this.renderBody(); });

    const account = more.createEl("select");
    account.createEl("option", { text: "全部账户", value: "" });
    for (const group of ACCOUNT_GROUPS) {
      const list = this.plugin.settings.accounts.filter((a) => (a.group ?? "现金账户") === group);
      if (!list.length) continue;
      const optgroup = account.createEl("optgroup", { attr: { label: group } });
      for (const item of list) optgroup.createEl("option", { text: item.name, value: item.name });
    }
    account.value = [...this.filters.accounts][0] ?? "";
    account.addEventListener("change", () => {
      this.filters.accounts = account.value ? new Set([account.value]) : new Set();
      this.renderBody();
    });

    const member = more.createEl("select");
    member.createEl("option", { text: "全部成员", value: "" });
    for (const m of this.plugin.settings.members) member.createEl("option", { text: m, value: m });
    member.value = [...this.filters.members][0] ?? "";
    member.addEventListener("change", () => { this.filters.members = member.value ? new Set([member.value]) : new Set(); this.renderBody(); });

    const store = more.createEl("select");
    store.createEl("option", { text: "全部商家", value: "" });
    for (const s of this.plugin.settings.stores) store.createEl("option", { text: s, value: s });
    store.value = [...this.filters.stores][0] ?? "";
    store.addEventListener("change", () => { this.filters.stores = store.value ? new Set([store.value]) : new Set(); this.renderBody(); });

    const project = more.createEl("select");
    project.createEl("option", { text: "全部项目", value: "" });
    for (const p of this.plugin.settings.projects) project.createEl("option", { text: p, value: p });
    project.value = [...this.filters.projects][0] ?? "";
    project.addEventListener("change", () => { this.filters.projects = project.value ? new Set([project.value]) : new Set(); this.renderBody(); });

    const hasMoreActive = Boolean(
      this.filters.category || this.filters.accounts.size || this.filters.members.size ||
      this.filters.stores.size || this.filters.projects.size
    );
    let moreOpen = hasMoreActive;
    const syncMoreState = (): void => {
      more.toggleClass("is-open", moreOpen);
      toggleBtn.toggleClass("is-active", moreOpen || hasMoreActive);
      toggleBtn.setText(moreOpen ? "收起 ▴" : "筛选 ▾");
    };
    syncMoreState();
    toggleBtn.addEventListener("click", () => {
      moreOpen = !moreOpen;
      syncMoreState();
    });

    preset.addEventListener("change", () => {
      if (preset.value === "all") {
        this.filters.from = "0000-01-01";
        this.filters.to = today();
      } else {
        const [f, t] = this.engine.periodRange(preset.value as "this-month" | "last-month" | "this-year" | "last-year");
        this.filters.from = f;
        this.filters.to = t;
      }
      from.value = this.filters.from === "0000-01-01" ? "" : this.filters.from;
      to.value = this.filters.to === "9999-12-31" ? "" : this.filters.to;
      this.renderBody();
    });

    const headerRow = this.container.createDiv({ cls: "suiji-report-header-row" });
    this.summaryEl = headerRow.createDiv({ cls: "suiji-report-title" });
    headerRow.createEl("button", { cls: "suiji-btn-pill", text: "📝 导出 Markdown 复盘" }).addEventListener("click", () => void this.exportMarkdownReview());

    this.bodyEl = this.container.createDiv({ cls: "suiji-report-body" });
    try { this.renderBody(); } catch (error) { console.error("[suiji-reports] body error", error); }
  }

  private refreshTabActive(): void {
    this.tabsEl?.querySelectorAll("button").forEach((btn) => {
      btn.toggleClass("is-active", btn.getAttribute("data-kind") === this.kind);
    });
  }

  private filtered(): Transaction[] {
    const filters = this.filters;
    return this.items.filter((item) => {
      if (item.date < filters.from || item.date > filters.to) return false;
      if (filters.category && item.category !== filters.category) return false;
      if (filters.accounts.size && !filters.accounts.has(item.account) && !filters.accounts.has(item.targetAccount)) return false;
      if (filters.members.size && !filters.members.has(item.member)) return false;
      if (filters.stores.size && !filters.stores.has(item.store)) return false;
      if (filters.projects.size && !filters.projects.has(item.project)) return false;
      return true;
    });
  }

  private renderBody(): void {
    if (!this.bodyEl || !this.summaryEl) return;
    this.bodyEl.empty();
    const items = this.filtered();
    const label = REPORT_TABS.find(([kind]) => kind === this.kind)?.[1] ?? "";
    const fromLabel = this.filters.from === "0000-01-01" ? "建账起" : this.filters.from;
    this.summaryEl.setText(`${label} ${fromLabel} ～ ${this.filters.to}（本位币：${this.engine.baseCurrency} · ${items.length} 笔）`);
    switch (this.kind) {
      case "daily": this.renderDaily(items); break;
      case "trend": this.renderTrend(items); break;
      case "cash": this.renderCash(items); break;
      case "project": this.renderProject(items); break;
      case "store": this.renderStore(items); break;
      case "member": this.renderMember(items); break;
      case "asset": this.renderAsset(); break;
      case "netAssets": this.renderNetAssets(); break;
      case "budget": this.renderBudget(items); break;
      case "compare": this.renderCompare(); break;
    }
  }

  // ================= 通用表格（支持右对齐数字、合计高亮与点击下钻） =================

  private table(
    headers: Array<{ label: string; num?: boolean } | string>,
    rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void } | string[]>,
    target: HTMLElement = this.bodyEl!
  ): HTMLElement {
    const wrap = target.createDiv({ cls: "suiji-table-scroll" });
    const table = wrap.createEl("table", { cls: "suiji-report-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    const colIsNum: boolean[] = [];
    for (const h of headers) {
      const obj = typeof h === "string" ? { label: h, num: false } : h;
      colIsNum.push(Boolean(obj.num));
      headRow.createEl("th", { cls: obj.num ? "is-num" : "", text: obj.label });
    }
    const tbody = table.createEl("tbody");
    for (const r of rows) {
      const obj = Array.isArray(r) ? { cells: r, total: false } : r;
      const tr = tbody.createEl("tr", {
        cls: [obj.total ? "is-total" : "", obj.onClick ? "is-clickable" : ""].filter(Boolean).join(" ")
      });
      obj.cells.forEach((cell, idx) => {
        tr.createEl("td", { cls: colIsNum[idx] ? "is-num" : "", text: cell });
      });
      if (obj.onClick) tr.addEventListener("click", obj.onClick);
    }
    return table;
  }

  private effect(item: Transaction): "positive" | "negative" | "neutral" {
    return this.plugin.store.typeEffect(item.type);
  }

  // ================= 1. 日常收支表（修复二级分类列为空 + 双环形图 + 下钻） =================

  private renderDaily(items: Transaction[]): void {
    const m = this.masked;
    const expenses = items.filter((item) => this.effect(item) === "negative");
    const incomes = items.filter((item) => this.effect(item) === "positive");

    const chartRow = this.bodyEl!.createDiv({ cls: "suiji-chart-row" });
    const c1 = chartRow.createDiv({ cls: "suiji-card suiji-chart-half" });
    c1.createDiv({ cls: "suiji-card-title", text: "支出分类占比" });
    const expCatMap = new Map<string, number>();
    for (const item of expenses) expCatMap.set(item.category || "未分类", roundMoney((expCatMap.get(item.category || "未分类") ?? 0) + item.amount));
    const expTotal = roundMoney(expenses.reduce((s, x) => s + x.amount, 0));
    buildInteractiveDonut(
      c1.createDiv(),
      [...expCatMap.entries()].sort((a, b) => b[1] - a[1]).map(([label, value], i) => ({ label, value, color: paletteColor(i) })),
      "总支出", fmtMoney(expTotal),
      { masked: m, onSelect: (cat) => void this.plugin.drillToLedger({ category: cat, from: this.filters.from, to: this.filters.to, preset: "custom" }) }
    );

    const c2 = chartRow.createDiv({ cls: "suiji-card suiji-chart-half" });
    c2.createDiv({ cls: "suiji-card-title", text: "收入分类占比" });
    const incCatMap = new Map<string, number>();
    for (const item of incomes) incCatMap.set(item.category || "其他收入", roundMoney((incCatMap.get(item.category || "其他收入") ?? 0) + item.amount));
    const incTotal = roundMoney(incomes.reduce((s, x) => s + x.amount, 0));
    buildInteractiveDonut(
      c2.createDiv(),
      [...incCatMap.entries()].sort((a, b) => b[1] - a[1]).map(([label, value], i) => ({ label, value, color: paletteColor(i + 4) })),
      "总收入", fmtMoney(incTotal),
      { masked: m, onSelect: (cat) => void this.plugin.drillToLedger({ category: cat, from: this.filters.from, to: this.filters.to, preset: "custom" }) }
    );

    this.renderStackTable("支出明细（点击行下钻流水）", expenses, "支出总计", expTotal);
    this.renderStackTable("收入明细（点击行下钻流水）", incomes, "收入总计", incTotal);
  }

  private renderStackTable(title: string, items: Transaction[], totalLabel: string, total: number): void {
    const m = this.masked;
    const card = this.bodyEl!.createDiv({ cls: "suiji-card" });
    card.createDiv({ cls: "suiji-card-title", text: title });
    const bySub = new Map<string, { parent: string; sub: string; value: number; count: number }>();
    for (const item of items) {
      const parent = item.category || "未分类";
      const sub = item.subcategory || "—";
      const key = `${parent}|${sub}`;
      const entry = bySub.get(key) ?? { parent, sub, value: 0, count: 0 };
      entry.value = roundMoney(entry.value + item.amount);
      entry.count += 1;
      bySub.set(key, entry);
    }
    const rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void }> = [...bySub.values()]
      .sort((a, b) => b.value - a.value)
      .map((entry) => ({
        cells: [
          entry.parent,
          entry.sub,
          String(entry.count),
          fmtMoneyMasked(entry.value, m),
          total > 0 ? `${((entry.value / total) * 100).toFixed(1)}%` : "0%"
        ],
        onClick: () => void this.plugin.drillToLedger({
          category: entry.parent,
          subcategory: entry.sub === "—" ? "" : entry.sub,
          from: this.filters.from,
          to: this.filters.to,
          preset: "custom"
        })
      }));
    rows.push({
      cells: [totalLabel, "", String(items.length), fmtMoneyMasked(total, m), "100%"],
      total: true
    });
    this.table(
      ["一级分类", "二级分类", { label: "笔数", num: true }, { label: "金额", num: true }, { label: "占比", num: true }],
      rows,
      card
    );
  }

  // ================= 2. 收支趋势图（自动扩展单月为近12个月连续趋势） =================

  private renderTrend(items: Transaction[]): void {
    const m = this.masked;
    const endYm = (this.filters.to || today()).slice(0, 7);
    let startYm = this.filters.from === "0000-01-01" ? "" : this.filters.from.slice(0, 7);
    let expandedHint = false;
    if (!startYm || startYm === endYm) {
      const [ey, em] = endYm.split("-").map(Number) as [number, number];
      const d = new Date(ey, em - 12, 1);
      startYm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      expandedHint = true;
    }

    const months = LedgerEngine.continuousMonths(startYm, endYm);
    const hasCustomDim = Boolean(this.filters.category || this.filters.accounts.size || this.filters.members.size || this.filters.stores.size || this.filters.projects.size);
    const sourceItems = expandedHint && !hasCustomDim ? this.items : items;

    const byMonth = new Map<string, { income: number; expense: number }>();
    for (const ym of months) byMonth.set(ym, { income: 0, expense: 0 });
    for (const item of sourceItems) {
      const month = item.date.slice(0, 7);
      const entry = byMonth.get(month);
      if (!entry) continue;
      const eff = this.effect(item);
      const val = this.engine.exactBaseAmount(item);
      if (eff === "positive") entry.income += val;
      else if (eff === "negative") entry.expense += val;
    }

    const chartCard = this.bodyEl!.createDiv({ cls: "suiji-card" });
    chartCard.createDiv({
      cls: "suiji-card-title",
      text: expandedHint ? `月度收支趋势对比（已自动展开近12个月 ${startYm} ~ ${endYm}）` : `月度收支趋势对比（${startYm} ~ ${endYm}）`
    });
    const recentMonths = months.slice(-24);
    buildGroupedBarChart(
      chartCard.createDiv(),
      recentMonths.map((month) => ({
        label: month.slice(2),
        subLabel: month,
        income: roundMoney(byMonth.get(month)!.income),
        expense: roundMoney(byMonth.get(month)!.expense)
      })),
      { masked: m }
    );

    const rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void }> = [];
    let totalIncomeRaw = 0; let totalExpenseRaw = 0;
    for (const month of [...months].reverse()) {
      const entry = byMonth.get(month)!;
      const inc = roundMoney(entry.income);
      const exp = roundMoney(entry.expense);
      totalIncomeRaw += entry.income;
      totalExpenseRaw += entry.expense;
      const net = roundMoney(inc - exp);
      const sr = inc > 0.01 ? `${((net / inc) * 100).toFixed(1)}%` : "—";
      rows.push({
        cells: [month, fmtMoneyMasked(inc, m), fmtMoneyMasked(exp, m), m ? "****" : `${net >= 0 ? "+" : ""}${fmtMoney(net)}`, sr],
        onClick: () => void this.plugin.drillToLedger({ from: `${month}-01`, to: `${month}-31`, preset: "custom" })
      });
    }
    const totalIncome = roundMoney(totalIncomeRaw);
    const totalExpense = roundMoney(totalExpenseRaw);
    const totNet = roundMoney(totalIncome - totalExpense);
    const totSr = totalIncome > 0.01 ? `${((totNet / totalIncome) * 100).toFixed(1)}%` : "—";
    rows.push({
      cells: ["总计", fmtMoneyMasked(totalIncome, m), fmtMoneyMasked(totalExpense, m), m ? "****" : `${totNet >= 0 ? "+" : ""}${fmtMoney(totNet)}`, totSr],
      total: true
    });
    this.table(
      ["时间", { label: "收入", num: true }, { label: "支出", num: true }, { label: "结余", num: true }, { label: "储蓄率", num: true }],
      rows
    );
  }

  // ================= 3. 资金流动表（修复重复列） =================

  private renderCash(items: Transaction[]): void {
    const m = this.masked;
    const byAccount = new Map<string, { inflow: number; outflow: number; rows: Array<{ category: string; inflow: number; outflow: number }> }>();
    const touch = (account: string, item: Transaction, inflow: number, outflow: number): void => {
      if (!account) return;
      if (this.filters.accounts.size > 0 && !this.filters.accounts.has(account)) return;
      const entry = byAccount.get(account) ?? { inflow: 0, outflow: 0, rows: [] };
      entry.inflow = roundMoney(entry.inflow + inflow);
      entry.outflow = roundMoney(entry.outflow + outflow);
      const key = item.type === "转账" ? (inflow > 0 ? "转入" : "转出") : (item.category || item.type);
      let row = entry.rows.find((r) => r.category === key);
      if (!row) { row = { category: key, inflow: 0, outflow: 0 }; entry.rows.push(row); }
      row.inflow = roundMoney(row.inflow + inflow);
      row.outflow = roundMoney(row.outflow + outflow);
      byAccount.set(account, entry);
    };
    for (const item of items) {
      const eff = this.effect(item);
      if (item.type === "转账") {
        const inNative = this.engine.transferInNative(item);
        const inCur = item.targetAccount ? this.engine.accountCurrency(item.targetAccount) : this.engine.baseCurrency;
        const inBase = roundMoney(inNative * this.engine.rateOf(inCur));
        if (item.amount >= 0) touch(item.account, item, 0, item.amount);
        else touch(item.account, item, Math.abs(item.amount), 0);
        if (inBase >= 0) touch(item.targetAccount, item, inBase, 0);
        else touch(item.targetAccount, item, 0, Math.abs(inBase));
      } else if (eff === "positive") {
        if (item.amount >= 0) touch(item.account, item, item.amount, 0);
        else touch(item.account, item, 0, Math.abs(item.amount));
      } else if (eff === "negative") {
        if (item.amount >= 0) touch(item.account, item, 0, item.amount);
        else touch(item.account, item, Math.abs(item.amount), 0);
      } else if (item.type === "余额变更" || item.type === "债权变更") {
        if (item.amount >= 0) touch(item.account, item, item.amount, 0);
        else touch(item.account, item, 0, Math.abs(item.amount));
      }
    }

    const rows: Array<{ cells: string[]; onClick?: () => void }> = [];
    for (const [account, entry] of [...byAccount.entries()].sort((a, b) => (b[1].inflow + b[1].outflow) - (a[1].inflow + a[1].outflow))) {
      const net = roundMoney(entry.inflow - entry.outflow);
      rows.push({
        cells: [account, fmtMoneyMasked(entry.inflow, m), fmtMoneyMasked(entry.outflow, m), m ? "****" : `${net >= 0 ? "+" : ""}${fmtMoney(net)}`],
        onClick: () => void this.plugin.drillToLedger({ account, from: this.filters.from, to: this.filters.to, preset: "custom" })
      });
      for (const r of entry.rows.sort((a, b) => (b.inflow + b.outflow) - (a.inflow + a.outflow))) {
        const subNet = roundMoney(r.inflow - r.outflow);
        rows.push({
          cells: ["　├ " + r.category, fmtMoneyMasked(r.inflow, m), fmtMoneyMasked(r.outflow, m), m ? "****" : `${subNet >= 0 ? "+" : ""}${fmtMoney(subNet)}`]
        });
      }
    }
    this.table(
      ["账户 / 明细", { label: "流入资金 (CNY)", num: true }, { label: "流出资金 (CNY)", num: true }, { label: "净流动 (CNY)", num: true }],
      rows
    );
  }

  // ================= 4. 项目汇总表 =================

  private renderProject(items: Transaction[]): void {
    const m = this.masked;
    const byProject = new Map<string, { inflow: number; outflow: number; transfer: number; count: number }>();
    for (const item of items) {
      if (!item.project) continue;
      const entry = byProject.get(item.project) ?? { inflow: 0, outflow: 0, transfer: 0, count: 0 };
      entry.count += 1;
      if (item.type === "转账") entry.transfer = roundMoney(entry.transfer + item.amount);
      else if (this.effect(item) === "positive") entry.inflow = roundMoney(entry.inflow + item.amount);
      else if (this.effect(item) === "negative") entry.outflow = roundMoney(entry.outflow + item.amount);
      byProject.set(item.project, entry);
    }
    const sorted = [...byProject.entries()].sort((a, b) => (b[1].inflow + b[1].outflow) - (a[1].inflow + a[1].outflow));
    const card = this.bodyEl!.createDiv({ cls: "suiji-card" });
    card.createDiv({ cls: "suiji-card-title", text: "项目支出对比（点击下钻）" });
    buildRankedHBars(
      card.createDiv(),
      sorted.slice(0, 10).map(([p, e], i) => ({ label: p, value: e.outflow, color: paletteColor(i), display: fmtMoney(e.outflow), subDisplay: `${e.count} 笔` })),
      { masked: m, onSelect: (proj) => void this.plugin.drillToLedger({ project: proj, from: this.filters.from, to: this.filters.to, preset: "custom" }) }
    );

    const rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void }> = sorted.map(([proj, entry]) => {
      const net = roundMoney(entry.inflow - entry.outflow);
      return {
        cells: [proj, String(entry.count), fmtMoneyMasked(entry.inflow, m), fmtMoneyMasked(entry.outflow, m), fmtMoneyMasked(entry.transfer, m), m ? "****" : `${net >= 0 ? "+" : ""}${fmtMoney(net)}`],
        onClick: () => void this.plugin.drillToLedger({ project: proj, from: this.filters.from, to: this.filters.to, preset: "custom" })
      };
    });
    const totIn = roundMoney(sorted.reduce((s, [, e]) => s + e.inflow, 0));
    const totOut = roundMoney(sorted.reduce((s, [, e]) => s + e.outflow, 0));
    const totTr = roundMoney(sorted.reduce((s, [, e]) => s + e.transfer, 0));
    const totCnt = sorted.reduce((s, [, e]) => s + e.count, 0);
    const totNet = roundMoney(totIn - totOut);
    rows.push({
      cells: ["总计", String(totCnt), fmtMoneyMasked(totIn, m), fmtMoneyMasked(totOut, m), fmtMoneyMasked(totTr, m), m ? "****" : `${totNet >= 0 ? "+" : ""}${fmtMoney(totNet)}`],
      total: true
    });
    this.table(
      ["项目", { label: "笔数", num: true }, { label: "流入", num: true }, { label: "流出", num: true }, { label: "转账", num: true }, { label: "净合计", num: true }],
      rows
    );
  }

  // ================= 5. 商家支出表 =================

  private renderStore(items: Transaction[]): void {
    const m = this.masked;
    const expenses = items.filter((item) => this.effect(item) === "negative");
    const byStore = new Map<string, { amount: number; count: number }>();
    for (const item of expenses) {
      const store = item.store || "无商家";
      const cur = byStore.get(store) ?? { amount: 0, count: 0 };
      cur.amount = roundMoney(cur.amount + item.amount);
      cur.count += 1;
      byStore.set(store, cur);
    }
    const sorted = [...byStore.entries()].sort((a, b) => b[1].amount - a[1].amount);
    const total = roundMoney(sorted.reduce((s, [, v]) => s + v.amount, 0));

    const card = this.bodyEl!.createDiv({ cls: "suiji-card" });
    card.createDiv({ cls: "suiji-card-title", text: `商家支出排行 · 总支出 ${this.plugin.currencySymbol()}${fmtMoneyMasked(total, m)}` });
    buildRankedHBars(
      card.createDiv(),
      sorted.slice(0, 10).map(([st, v], i) => ({
        label: st, value: v.amount, color: paletteColor(i),
        display: `${fmtMoney(v.amount)}（${total > 0 ? ((v.amount / total) * 100).toFixed(1) : 0}%）`
      })),
      { masked: m, perceptualScale: true, onSelect: (st) => { if (st !== "无商家") void this.plugin.drillToLedger({ store: st, from: this.filters.from, to: this.filters.to, preset: "custom" }); } }
    );

    const rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void }> = sorted.map(([store, v]) => ({
      cells: [store, String(v.count), fmtMoneyMasked(v.amount, m), total > 0 ? `${((v.amount / total) * 100).toFixed(1)}%` : "0%"],
      onClick: store !== "无商家" ? () => void this.plugin.drillToLedger({ store, from: this.filters.from, to: this.filters.to, preset: "custom" }) : undefined
    }));
    rows.push({ cells: ["总计", String(expenses.length), fmtMoneyMasked(total, m), "100%"], total: true });
    this.table(["商家", { label: "笔数", num: true }, { label: "金额", num: true }, { label: "占比", num: true }], rows);
  }

  // ================= 6. 成员收支表 =================

  private renderMember(items: Transaction[]): void {
    const m = this.masked;
    const byMember = new Map<string, { income: number; expense: number; count: number }>();
    for (const item of items) {
      const member = item.member || "未指定成员";
      const entry = byMember.get(member) ?? { income: 0, expense: 0, count: 0 };
      entry.count += 1;
      const eff = this.effect(item);
      if (eff === "positive") entry.income = roundMoney(entry.income + item.amount);
      else if (eff === "negative") entry.expense = roundMoney(entry.expense + item.amount);
      byMember.set(member, entry);
    }
    const sorted = [...byMember.entries()].sort((a, b) => (b[1].income + b[1].expense) - (a[1].income + a[1].expense));
    const card = this.bodyEl!.createDiv({ cls: "suiji-card" });
    card.createDiv({ cls: "suiji-card-title", text: "成员支出对比" });
    buildRankedHBars(
      card.createDiv(),
      sorted.map(([mem, v], i) => ({ label: mem, value: v.expense, color: paletteColor(i), display: fmtMoney(v.expense), subDisplay: `${v.count} 笔` })),
      { masked: m, perceptualScale: true, onSelect: (mem) => { if (mem !== "未指定成员") void this.plugin.drillToLedger({ member: mem, from: this.filters.from, to: this.filters.to, preset: "custom" }); } }
    );

    const rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void }> = sorted.map(([member, entry]) => {
      const net = roundMoney(entry.income - entry.expense);
      return {
        cells: [member, String(entry.count), fmtMoneyMasked(entry.income, m), fmtMoneyMasked(entry.expense, m), m ? "****" : `${net >= 0 ? "+" : ""}${fmtMoney(net)}`],
        onClick: member !== "未指定成员" ? () => void this.plugin.drillToLedger({ member, from: this.filters.from, to: this.filters.to, preset: "custom" }) : undefined
      };
    });
    const totInc = roundMoney(sorted.reduce((s, [, e]) => s + e.income, 0));
    const totExp = roundMoney(sorted.reduce((s, [, e]) => s + e.expense, 0));
    const totCnt = sorted.reduce((s, [, e]) => s + e.count, 0);
    const totNet = roundMoney(totInc - totExp);
    rows.push({
      cells: ["总计", String(totCnt), fmtMoneyMasked(totInc, m), fmtMoneyMasked(totExp, m), m ? "****" : `${totNet >= 0 ? "+" : ""}${fmtMoney(totNet)}`],
      total: true
    });
    this.table(["成员", { label: "笔数", num: true }, { label: "收入", num: true }, { label: "支出", num: true }, { label: "结余", num: true }], rows);
  }

  // ================= 7. 资产负债表（支持历史截止日） =================

  private renderAsset(): void {
    const m = this.masked;
    const asOfDate = this.filters.to || today();
    const summary = this.engine.assetSummary(asOfDate);
    this.bodyEl!.createDiv({ cls: "suiji-card-hint", text: `资产快照截止日期：${asOfDate}` });
    const rows: Array<{ cells: string[]; total?: boolean; onClick?: () => void }> = [];

    for (const group of ACCOUNT_GROUPS) {
      const accs = [...summary.accounts.values()].filter((a) => a.group === group);
      if (!accs.length) continue;
      const groupSum = summary.byGroup.get(group) ?? 0;
      const pct = summary.totalAssets > 0 && group !== "负债账户" && group !== "信用账户"
        ? `${((groupSum / summary.totalAssets) * 100).toFixed(1)}%`
        : "—";
      rows.push({
        cells: [`【${group}】`, "", "", fmtMoneyMasked(groupSum, m), pct],
        total: true
      });
      for (const a of accs.sort((x, y) => Math.abs(y.base) - Math.abs(x.base))) {
        rows.push({
          cells: [
            `  ├ ${a.name}`,
            m ? "****" : `${currencySymbol(a.currency)}${fmtMoney(a.native)}`,
            a.currency === this.engine.baseCurrency ? "1" : String(a.rate),
            fmtMoneyMasked(a.base, m),
            summary.totalAssets > 0 ? `${((a.base / summary.totalAssets) * 100).toFixed(1)}%` : "—"
          ],
          onClick: () => void this.plugin.drillToLedger({ account: a.name })
        });
      }
    }
    rows.push({ cells: ["总资产合计", "", "", fmtMoneyMasked(summary.totalAssets, m), "100%"], total: true });
    rows.push({ cells: ["负债合计", "", "", fmtMoneyMasked(summary.liability, m), "—"], total: true });
    rows.push({ cells: ["净资产", "", "", fmtMoneyMasked(summary.netWorth, m), "—"], total: true });

    this.table(
      ["账户组 / 账户", { label: "原币余额", num: true }, { label: "汇率", num: true }, { label: `折合${this.engine.baseCurrency}`, num: true }, { label: "占比", num: true }],
      rows
    );
  }

  // ================= 8. 净资产趋势图（连续月份 + 自动扩展单月为近12个月） =================

  private renderNetAssets(): void {
    const m = this.masked;
    const toMonth = (this.filters.to || today()).slice(0, 7);
    let fromMonth = this.filters.from === "0000-01-01" ? "" : this.filters.from.slice(0, 7);
    let expandedHint = false;
    if (!fromMonth || fromMonth === toMonth) {
      const [ty, tm] = toMonth.split("-").map(Number) as [number, number];
      const d = new Date(ty, tm - 12, 1);
      fromMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      expandedHint = true;
    }
    if (this.filters.from === "0000-01-01") {
      const firstDate = this.items.map((i) => i.date).sort()[0];
      fromMonth = firstDate ? firstDate.slice(0, 7) : toMonth;
      expandedHint = false;
    }
    const ordered = LedgerEngine.continuousMonths(fromMonth, toMonth);
    const series = this.engine.netAssetSeries(ordered, this.filters.to || today());

    const chartCard = this.bodyEl!.createDiv({ cls: "suiji-card" });
    chartCard.createDiv({
      cls: "suiji-card-title",
      text: expandedHint
        ? `净资产走势（已自动展开近12个月 ${fromMonth} ~ ${toMonth} · 按原币余额折算）`
        : "净资产走势（按原币余额累计 × 权威汇率）"
    });
    buildAreaLineChart(
      chartCard.createDiv(),
      series.map((p) => ({ label: p.month.slice(2), subLabel: p.month, value: p.netWorth })),
      { color: "#0284c7", unitLabel: "净资产", masked: m }
    );

    const rows = [...series].reverse().map((p) => ({
      cells: [p.month, fmtMoneyMasked(p.assets, m), fmtMoneyMasked(p.liabilities, m), fmtMoneyMasked(p.netWorth, m)]
    }));
    this.table(
      ["时间", { label: "总资产", num: true }, { label: "负债", num: true }, { label: "净资产", num: true }],
      rows
    );
  }

  // ================= 9. 收支预算表（无预算时友好引导） =================

  private renderBudget(_items: Transaction[]): void {
    const m = this.masked;
    const startDay = Math.min(28, Math.max(1, this.plugin.settings.monthStartDay || 1));
    const targetMonth = (startDay > 1 && this.filters.from !== "0000-01-01" ? this.filters.from.slice(0, 7) : this.filters.to.slice(0, 7)) || today().slice(0, 7);
    const bases = this.plugin.settings.planning.budgetBases;
    const budget = bases[targetMonth] ?? {};
    const [cycleFrom, cycleTo] = this.engine.cycleRangeForMonth(targetMonth);
    const f = this.filters;
    const monthItems = this.items.filter((item) => {
      if (item.date < cycleFrom || item.date > cycleTo || this.effect(item) !== "negative") return false;
      if (f.category && item.category !== f.category) return false;
      if (f.accounts.size && !f.accounts.has(item.account) && !f.accounts.has(item.targetAccount)) return false;
      if (f.members.size && !f.members.has(item.member)) return false;
      if (f.stores.size && !f.stores.has(item.store)) return false;
      if (f.projects.size && !f.projects.has(item.project)) return false;
      return true;
    });

    const byCategory = new Map<string, number>();
    for (const item of monthItems) {
      const cat = item.category || "未分类";
      byCategory.set(cat, roundMoney((byCategory.get(cat) ?? 0) + item.amount));
    }

    const hasBudget = Object.keys(budget).length > 0;
    if (!hasBudget) {
      const guide = this.bodyEl!.createDiv({ cls: "suiji-card" });
      guide.createDiv({ cls: "suiji-card-title", text: `${targetMonth} 尚未配置分类预算` });
      guide.createDiv({ cls: "suiji-card-hint", text: "配置预算后可在此查看各分类预算使用率与超支预警。以下为本月实际支出统计：" });
      guide.createEl("button", { cls: "mod-cta", text: "⚙ 去设置本月预算" }).addEventListener("click", () => this.plugin.openManage("budget"));
    }

    const rows: Array<{ cells: string[]; total?: boolean }> = [];
    let totalBudget = 0; let totalUsed = 0;
    for (const [category, amount] of Object.entries(budget)) {
      const used = byCategory.get(category) ?? 0;
      totalBudget = roundMoney(totalBudget + amount);
      totalUsed = roundMoney(totalUsed + used);
      const pct = amount > 0 ? Math.round((used / amount) * 100) : 0;
      rows.push({
        cells: [category, fmtMoneyMasked(amount, m), fmtMoneyMasked(used, m), fmtMoneyMasked(amount - used, m), `${pct}%`]
      });
    }
    for (const [category, used] of byCategory) {
      if (budget[category] === undefined) {
        totalUsed = roundMoney(totalUsed + used);
        rows.push({ cells: [category, "—", fmtMoneyMasked(used, m), "—", "未设预算"] });
      }
    }
    rows.push({
      cells: [`${targetMonth} 合计`, hasBudget ? fmtMoneyMasked(totalBudget, m) : "—", fmtMoneyMasked(totalUsed, m), hasBudget ? fmtMoneyMasked(totalBudget - totalUsed, m) : "—", totalBudget > 0 ? `${Math.round((totalUsed / totalBudget) * 100)}%` : "—"],
      total: true
    });
    this.table(["分类", { label: "预算", num: true }, { label: "已用", num: true }, { label: "剩余", num: true }, { label: "进度", num: true }], rows);
  }

  // ================= 10. 对账报表（使用 LedgerEngine，修复期初日期与跨币种转入） =================

  private renderCompare(): void {
    const m = this.masked;
    const picker = this.bodyEl!.createDiv({ cls: "suiji-compare-picker" });
    const accountSelect = picker.createEl("select");
    for (const account of this.plugin.settings.accounts) accountSelect.createEl("option", { text: `${account.name} (${account.currency ?? this.engine.baseCurrency})`, value: account.name });
    if (this.filters.accounts.size === 1) {
      const only = [...this.filters.accounts][0];
      if (only) accountSelect.value = only;
    }
    if (!this.plugin.settings.accounts.length) { picker.createEl("p", { text: "暂无账户" }); return; }

    picker.createEl("button", { text: "⚖ 去校准余额" }).addEventListener("click", () => this.plugin.openManage("accounts"));

    const tableContainer = this.bodyEl!.createDiv({ cls: "suiji-compare-table" });
    const draw = (): void => {
      tableContainer.empty();
      const from = this.filters.from === "0000-01-01" ? "1900-01-01" : this.filters.from;
      const res = this.engine.reconcileAccount(accountSelect.value, from, this.filters.to);
      const head = tableContainer.createDiv({ cls: "suiji-compare-head" });
      head.createSpan({ text: `${res.account}（原币 ${res.currency}）` });
      head.createSpan({ text: `期初 ${fmtMoneyMasked(res.opening, m)}` });
      head.createSpan({ cls: "suiji-positive", text: `期间流入 +${fmtMoneyMasked(res.totalInflow, m)}` });
      head.createSpan({ cls: "suiji-negative", text: `期间流出 -${fmtMoneyMasked(res.totalOutflow, m)}` });
      head.createSpan({ text: `期末 ${fmtMoneyMasked(res.closing, m)}` });

      const rows = res.rows.map((r) => ({
        cells: [r.date, String(r.count), fmtMoneyMasked(r.inflow, m), fmtMoneyMasked(r.outflow, m), fmtMoneyMasked(r.balance, m)],
        onClick: () => void this.plugin.drillToLedger({ account: res.account, from: r.date, to: r.date, preset: "custom" })
      }));
      this.table(
        ["日期", { label: "笔数", num: true }, { label: `流入 (${res.currency})`, num: true }, { label: `流出 (${res.currency})`, num: true }, { label: `日终余额 (${res.currency})`, num: true }],
        rows,
        tableContainer
      );
    };
    accountSelect.addEventListener("change", draw);
    draw();
  }

  // ================= 导出 Markdown 财务复盘到 Obsidian =================

  private async exportMarkdownReview(): Promise<void> {
    try {
      const from = this.filters.from === "0000-01-01" ? "2000-01-01" : this.filters.from;
      const to = this.filters.to;
      const summary = this.engine.summarizeRange(from, to);
      const assets = this.engine.assetSummary(today());
      const topExp = [...summary.byCategory.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
      const topInc = [...summary.byIncomeCategory.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      const sr = summary.income > 0.01 ? `${((summary.balance / summary.income) * 100).toFixed(1)}%` : "—";

      const md = [
        `# 财务复盘报告（${this.filters.from === "0000-01-01" ? "全量" : from} ~ ${to}）`,
        ``,
        `> 账本：${this.plugin.activeLedger()?.name ?? "主账本"} | 生成时间：${new Date().toLocaleString("zh-CN")}`,
        ``,
        `## 一、收支与储蓄概览`,
        `- **总收入**：${fmtMoney(summary.income)} ${this.engine.baseCurrency}（${summary.incomeCount} 笔）`,
        `- **总支出**：${fmtMoney(summary.expense)} ${this.engine.baseCurrency}（${summary.expenseCount} 笔）`,
        `- **期间结余**：${fmtMoney(summary.balance)} ${this.engine.baseCurrency}（储蓄率 ${sr}）`,
        ``,
        `## 二、当前资产负债快照（截至 ${today()}）`,
        `- **总资产**：${fmtMoney(assets.totalAssets)}`,
        `- **负债**：${fmtMoney(assets.liability)}`,
        `- **净资产**：${fmtMoney(assets.netWorth)}`,
        ``,
        `## 三、支出分类 Top 10`,
        `| 分类 | 金额 (${this.engine.baseCurrency}) | 占比 |`,
        `|---|---:|---:|`,
        ...topExp.map(([c, v]) => `| ${c} | ${fmtMoney(v)} | ${summary.expense > 0 ? ((v / summary.expense) * 100).toFixed(1) : "0"}% |`),
        ``,
        `## 四、收入来源`,
        `| 分类 | 金额 (${this.engine.baseCurrency}) | 占比 |`,
        `|---|---:|---:|`,
        ...topInc.map(([c, v]) => `| ${c} | ${fmtMoney(v)} | ${summary.income > 0 ? ((v / summary.income) * 100).toFixed(1) : "0"}% |`),
        ``,
        `## 五、自动内嵌明细`,
        "```suiji",
        `from: ${from}`,
        `to: ${to}`,
        `limit: 30`,
        "```",
        ``
      ].join("\n");

      const folder = safeFolder(`${this.plugin.store.folder}/复盘`);
      let cur = "";
      for (const part of folder.split("/")) {
        cur = cur ? `${cur}/${part}` : part;
        if (!this.plugin.app.vault.getAbstractFileByPath(cur)) await this.plugin.app.vault.createFolder(cur);
      }
      const fileName = `财务复盘-${this.filters.from === "0000-01-01" ? "全部" : from}_${to}.md`;
      const path = normalizePath(`${folder}/${fileName}`);
      const existing = this.plugin.app.vault.getAbstractFileByPath(path);
      let file: TFile;
      if (existing instanceof TFile) {
        await this.plugin.app.vault.modify(existing, md);
        file = existing;
      } else {
        file = await this.plugin.app.vault.create(path, md);
      }
      new Notice(`已生成复盘笔记：${path}`);
      await this.plugin.app.workspace.getLeaf(false).openFile(file);
    } catch (error) {
      new Notice(errorMessageZh(error));
    }
  }
}

export class SuiJiReportsModal extends Modal {
  private component: ReportsComponent;
  constructor(app: App, plugin: BookkeepingPlugin, initial?: ReportKind) {
    super(app);
    this.component = new ReportsComponent(plugin, this.contentEl);
    if (initial) this.component["kind"] = initial;
  }
  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-reports-modal"]);
    this.setTitle("财务报表");
    void this.component.render();
  }
  onClose(): void {
    this.contentEl.empty();
  }
}
