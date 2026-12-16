// 概览页：Apple × Material 3 可自定义对称 Bento 仪表盘（自选 KPI/卡片、半宽/全宽排版、自动补齐对称、点击下钻）
import { App, Modal } from "obsidian";
import type BookkeepingPlugin from "./main";
import {
  ACCOUNT_GROUPS,
  DEFAULT_OVERVIEW_LAYOUT,
  type OverviewCardId,
  type OverviewCardLayout,
  type OverviewKpiId,
  type OverviewLayoutConfig,
  type Transaction
} from "./types";
import { today } from "./utils";
import { currencySymbol, fmtMoney, fmtMoneyMasked, paletteColor } from "./ui-kit";
import { buildAreaLineChart, buildDailyBars, buildGroupedBarChart, buildInteractiveDonut, buildRankedHBars } from "./charts";
import type { FinancialInsights, LedgerEngine } from "./engine";

type CatScope = "month" | "year" | "all";

const KPI_META: Record<OverviewKpiId, { label: string; desc: string; tone: string }> = {
  monthBalance: { label: "本月结余与环比", desc: "本月净结余 + 较上月同期支出对比", tone: "is-tone-balance" },
  monthIO: { label: "本月总收支", desc: "本月累计收入与支出双项对比", tone: "is-tone-saving" },
  yearSummary: { label: "本年累计收支", desc: "本年至今总收入、总支出与结余", tone: "is-tone-balance" },
  dailyExpense: { label: "日均支出 / 预算可用", desc: "本月日均开销或预算日均可用额度", tone: "is-tone-daily" },
  netWorthDelta: { label: "净资产月度变动", desc: "当前净资产较上月月末增减额", tone: "is-tone-saving" },
  maxExpenseMonth: { label: "本月最大单笔支出", desc: "本月最高消费记录与分类明细", tone: "is-tone-fx" },
  savingRateYear: { label: "本年储蓄率", desc: "（本年收入 - 支出）/ 本年收入（默认关闭）", tone: "is-tone-saving" },
  fxExposure: { label: "外币资产敞口", desc: "非本位币账户合计折算金额（默认关闭）", tone: "is-tone-fx" }
};

const ALL_KPI_IDS = Object.keys(KPI_META) as OverviewKpiId[];

const CARD_META: Record<OverviewCardId, { label: string; allowHalf: boolean }> = {
  hero: { label: "净资产主卡（总资产/负债/本外币分布）", allowHalf: false },
  assetDonut: { label: "资产构成环形图（八大账户组）", allowHalf: true },
  topAccounts: { label: "账户余额分布 Top 10", allowHalf: true },
  periodTable: { label: "周期收支汇总（本周/本月/上月/本年）", allowHalf: true },
  trend12m: { label: "近 12 个月收支趋势柱图", allowHalf: true },
  netWorth12m: { label: "净资产走势图（近 12 个月）", allowHalf: true },
  dailyRhythm: { label: "本月每日支出节奏柱图", allowHalf: true },
  categoryDonut: { label: "分类收支结构双环形图", allowHalf: false },
  brief: { label: "账本运行简报", allowHalf: false }
};

export function resolveOverviewLayout(saved?: Partial<OverviewLayoutConfig>): OverviewLayoutConfig {
  const kpis = saved?.kpis;
  const validKpis = Array.isArray(kpis)
    ? kpis.filter((k): k is OverviewKpiId => k in KPI_META)
    : [...DEFAULT_OVERVIEW_LAYOUT.kpis];

  const baseCards = DEFAULT_OVERVIEW_LAYOUT.cards.map((c) => ({ ...c }));
  const cards = saved?.cards;
  if (!Array.isArray(cards)) {
    return { kpis: validKpis, cards: baseCards };
  }
  const seen = new Set<OverviewCardId>();
  const mergedCards: OverviewCardLayout[] = [];
  for (const c of cards) {
    if (!c || !(c.id in CARD_META) || seen.has(c.id)) continue;
    seen.add(c.id);
    const meta = CARD_META[c.id];
    mergedCards.push({
      id: c.id,
      visible: c.visible !== false,
      span: meta.allowHalf ? (c.span === "half" ? "half" : "full") : "full"
    });
  }
  for (const def of baseCards) {
    if (!seen.has(def.id)) mergedCards.push(def);
  }
  return { kpis: validKpis, cards: mergedCards };
}

export class OverviewComponent {
  private catScope: CatScope = "month";

  constructor(private readonly plugin: BookkeepingPlugin, private readonly container: HTMLElement) {}

  private get masked(): boolean {
    return Boolean(this.plugin.settings.privacyMode);
  }

  async render(): Promise<void> {
    this.container.empty();
    this.container.addClass("suiji-overview");
    const items = await this.plugin.store.list();
    const engine = await this.plugin.store.engine();
    const refDate = today();
    const insights = engine.computeInsights(refDate);
    const layout = resolveOverviewLayout(this.plugin.settings.overviewLayout);

    // 顶部自定义按钮条
    const topbar = this.container.createDiv({ cls: "suiji-overview-topbar" });
    topbar.createSpan({ cls: "suiji-overview-subtitle", text: `${this.plugin.activeLedger()?.name ?? "主账本"} · ${refDate}` });
    topbar.createEl("button", { cls: "suiji-btn-pill", text: "⚙ 自定义概览" }).addEventListener("click", () => {
      new OverviewCustomizeModal(this.plugin.app, this.plugin, () => { void this.render(); }).open();
    });

    if (layout.kpis.length > 0) {
      this.renderCustomKpis(layout.kpis, engine, insights, refDate);
    }

    // 对称 Bento 卡片网格：自动侦测落单的半宽卡并铺满整行，杜绝残缺空白
    const visibleCards = layout.cards.filter((c) => c.visible);
    const autoFullIdx = new Set<number>();
    let halfRun = 0;
    visibleCards.forEach((c, idx) => {
      if (c.span === "half") {
        halfRun++;
      } else {
        if (halfRun % 2 === 1 && idx > 0) autoFullIdx.add(idx - 1);
        halfRun = 0;
      }
    });
    if (halfRun % 2 === 1 && visibleCards.length > 0) {
      autoFullIdx.add(visibleCards.length - 1);
    }

    const bento = this.container.createDiv({ cls: "suiji-bento-grid" });
    visibleCards.forEach((cardCfg, idx) => {
      const isFull = cardCfg.span === "full" || autoFullIdx.has(idx);
      const slot = bento.createDiv({
        cls: `suiji-bento-item${isFull ? " is-full" : " is-half"}${autoFullIdx.has(idx) ? " is-auto-full" : ""}`
      });
      this.renderCardModule(slot, cardCfg.id, items, engine, insights, refDate);
    });
  }

  // ================= 自定义对称 KPI 网格 =================

  private renderCustomKpis(kpis: OverviewKpiId[], engine: LedgerEngine, insights: FinancialInsights, refDate: string): void {
    const m = this.masked;
    const cols = kpis.length === 1 ? 1 : kpis.length === 2 ? 2 : kpis.length === 3 ? 3 : kpis.length === 6 || kpis.length === 5 ? 3 : 4;
    const grid = this.container.createDiv({ cls: "suiji-kpi-grid" });
    grid.setAttribute("data-cols", String(cols));

    kpis.forEach((id, idx) => {
      const meta = KPI_META[id];
      const isTrailingOdd = (kpis.length === 5 && idx >= 3) || (kpis.length === 7 && idx === 6);
      const card = grid.createDiv({ cls: `suiji-kpi-card ${meta.tone}${isTrailingOdd ? " is-kpi-balance-fill" : ""}` });

      switch (id) {
        case "monthBalance": {
          card.createDiv({ cls: "suiji-kpi-label", text: "本月结余" });
          card.createDiv({
            cls: `suiji-kpi-val ${insights.thisMonth.balance >= 0 ? "suiji-positive" : "suiji-negative"}`,
            text: fmtMoneyMasked(insights.thisMonth.balance, m)
          });
          const sub = card.createDiv({ cls: "suiji-kpi-sub" });
          sub.createSpan({ text: `支出 ${fmtMoneyMasked(insights.thisMonth.expense, m)}` });
          if (insights.expenseMoMPct !== null) {
            const up = insights.expenseMoMPct > 0;
            sub.createSpan({
              cls: `suiji-delta-pill ${up ? "is-up" : "is-down"}`,
              text: `较上月同期 ${up ? "↑" : "↓"}${Math.abs(insights.expenseMoMPct).toFixed(1)}%`
            });
          }
          break;
        }
        case "monthIO": {
          card.createDiv({ cls: "suiji-kpi-label", text: "本月总收支" });
          card.createDiv({
            cls: "suiji-kpi-val suiji-positive",
            text: `+${fmtMoneyMasked(insights.thisMonth.income, m)}`
          });
          const sub = card.createDiv({ cls: "suiji-kpi-sub" });
          sub.createSpan({ cls: "suiji-negative", text: `支出 -${fmtMoneyMasked(insights.thisMonth.expense, m)}` });
          sub.createSpan({ text: `· ${insights.thisMonth.count} 笔` });
          break;
        }
        case "yearSummary": {
          card.createDiv({ cls: "suiji-kpi-label", text: "本年累计结余" });
          card.createDiv({
            cls: `suiji-kpi-val ${insights.thisYear.balance >= 0 ? "suiji-positive" : "suiji-negative"}`,
            text: fmtMoneyMasked(insights.thisYear.balance, m)
          });
          card.createDiv({
            cls: "suiji-kpi-sub",
            text: `收 +${fmtMoneyMasked(insights.thisYear.income, m)} · 支 -${fmtMoneyMasked(insights.thisYear.expense, m)}`
          });
          break;
        }
        case "dailyExpense": {
          if (insights.budgetTotal > 0) {
            card.createDiv({ cls: "suiji-kpi-label", text: "本月日均可用预算" });
            card.createDiv({
              cls: `suiji-kpi-val ${insights.budgetRemaining < 0 ? "suiji-negative" : ""}`,
              text: fmtMoneyMasked(insights.dailyAllowance ?? 0, m)
            });
            card.createDiv({
              cls: "suiji-kpi-sub",
              text: `预算剩余 ${fmtMoneyMasked(insights.budgetRemaining, m)}（已花日均 ${fmtMoneyMasked(insights.dailyAvgExpenseMonth, m)}）`
            });
          } else {
            card.createDiv({ cls: "suiji-kpi-label", text: "本月日均支出" });
            card.createDiv({ cls: "suiji-kpi-val", text: fmtMoneyMasked(insights.dailyAvgExpenseMonth, m) });
            card.createDiv({ cls: "suiji-kpi-sub", text: `本月共 ${insights.thisMonth.count} 笔账目` });
          }
          break;
        }
        case "netWorthDelta": {
          const delta = engine.netWorthDeltaFromLastMonth(refDate);
          card.createDiv({ cls: "suiji-kpi-label", text: "净资产较上月末" });
          card.createDiv({
            cls: `suiji-kpi-val ${delta >= 0 ? "suiji-positive" : "suiji-negative"}`,
            text: m ? "****" : `${delta >= 0 ? "+" : ""}${fmtMoney(delta)}`
          });
          card.createDiv({ cls: "suiji-kpi-sub", text: delta >= 0 ? "资产净增长" : "资产净回撤" });
          break;
        }
        case "maxExpenseMonth": {
          const maxExp = engine.maxExpenseInRange(insights.monthRange[0], insights.monthRange[1]);
          card.createDiv({ cls: "suiji-kpi-label", text: "本月最大单笔支出" });
          card.createDiv({
            cls: "suiji-kpi-val suiji-negative",
            text: maxExp ? `-${fmtMoneyMasked(maxExp.amount, m)}` : "—"
          });
          card.createDiv({
            cls: "suiji-kpi-sub",
            text: maxExp ? `${maxExp.title} · ${maxExp.date.slice(5)}` : "本月暂无支出"
          });
          break;
        }
        case "savingRateYear": {
          card.createDiv({ cls: "suiji-kpi-label", text: "本年储蓄率" });
          card.createDiv({
            cls: "suiji-kpi-val",
            text: insights.savingRateYear !== null ? `${insights.savingRateYear.toFixed(1)}%` : "—"
          });
          card.createDiv({ cls: "suiji-kpi-sub", text: `本年结余 ${fmtMoneyMasked(insights.thisYear.balance, m)}` });
          break;
        }
        case "fxExposure": {
          card.createDiv({ cls: "suiji-kpi-label", text: "外币资产敞口" });
          const fxTotal = insights.exposures.reduce((s, e) => s + e.baseTotal, 0);
          card.createDiv({ cls: "suiji-kpi-val", text: fmtMoneyMasked(fxTotal, m) });
          const topFx = insights.exposures.slice(0, 2).map((e) => `${e.currency} ${m ? "****" : fmtMoney(e.nativeTotal)}`).join(" · ");
          card.createDiv({ cls: "suiji-kpi-sub", text: topFx || "全部为本位币账户" });
          break;
        }
      }
    });
  }

  // ================= 模块分发器 =================

  private renderCardModule(
    slot: HTMLElement,
    id: OverviewCardId,
    items: Transaction[],
    engine: LedgerEngine,
    insights: FinancialInsights,
    refDate: string
  ): void {
    switch (id) {
      case "hero": this.renderAssetsHero(slot, engine, refDate); break;
      case "assetDonut": this.renderAssetDonutCard(slot, engine, refDate); break;
      case "topAccounts": this.renderTopAccountsCard(slot, engine, refDate); break;
      case "periodTable": this.renderIncomeExpense(slot, engine, insights, refDate); break;
      case "trend12m": this.renderTrend12mCard(slot, engine); break;
      case "netWorth12m": this.renderNetWorth12mCard(slot, engine, refDate); break;
      case "dailyRhythm": this.renderDailyRhythmCard(slot, engine, refDate); break;
      case "categoryDonut": this.renderCategoryBreakdown(slot, engine, refDate); break;
      case "brief": this.renderBrief(slot, items); break;
    }
  }

  // ================= 1. 资产主卡 =================

  private renderAssetsHero(parent: HTMLElement, engine: LedgerEngine, refDate: string): void {
    const m = this.masked;
    const summary = engine.assetSummary(refDate);
    const hero = parent.createDiv({ cls: "suiji-hero-card" });

    const top = hero.createDiv({ cls: "suiji-hero-top" });
    const netBox = top.createDiv({ cls: "suiji-hero-net-box" });
    netBox.createDiv({ cls: "suiji-hero-net-label", text: `净资产（${engine.baseCurrency} · ${refDate}）` });
    netBox.createDiv({ cls: "suiji-hero-net-val", text: fmtMoneyMasked(summary.netWorth, m, this.plugin.currencySymbol()) });

    const grid = top.createDiv({ cls: "suiji-hero-metrics" });
    const cell = (label: string, value: number, cls: string): void => {
      const box = grid.createDiv({ cls: `suiji-asset-cell ${cls}` });
      box.createDiv({ cls: "suiji-asset-label", text: label });
      box.createDiv({ cls: "suiji-asset-value", text: fmtMoneyMasked(value, m) });
    };
    cell("总资产", summary.totalAssets, "is-asset");
    cell("负债", summary.liability, "is-debt");
    cell("净资产", summary.netWorth, "is-net");

    const sub = hero.createDiv({ cls: "suiji-asset-sub" });
    sub.createSpan({ text: `现金及等价物 ${fmtMoneyMasked(summary.cash, m)}` });
    sub.createSpan({ text: `投资与保险 ${fmtMoneyMasked(summary.invest, m)}` });
    sub.createSpan({ text: `待还负债 ${fmtMoneyMasked(summary.liability, m)}` });

    if (summary.domestic > 0.005 || summary.overseas > 0.005) {
      const split = hero.createDiv({ cls: "suiji-asset-split" });
      const total = summary.domestic + summary.overseas;
      const domesticPct = total > 0 ? Math.round((summary.domestic / total) * 100) : 0;
      const track = split.createDiv({ cls: "suiji-split-track" });
      track.createDiv({ cls: "suiji-split-domestic" }).style.width = `${domesticPct}%`;
      track.createDiv({ cls: "suiji-split-overseas" }).style.width = `${100 - domesticPct}%`;
      const legend = split.createDiv({ cls: "suiji-split-legend" });
      legend.createSpan({ cls: "suiji-negative", text: `本币账户 ${fmtMoneyMasked(summary.domestic, m)}（${domesticPct}%）` });
      legend.createSpan({ cls: "suiji-accent", text: `外币账户 ${fmtMoneyMasked(summary.overseas, m)}（${100 - domesticPct}%）` });
    }
  }

  // ================= 2. 资产构成 & 账户 Top10 =================

  private renderAssetDonutCard(parent: HTMLElement, engine: LedgerEngine, refDate: string): void {
    const m = this.masked;
    const summary = engine.assetSummary(refDate);
    const c1 = parent.createDiv({ cls: "suiji-card suiji-chart-half" });
    c1.createDiv({ cls: "suiji-card-head" }).createDiv({ cls: "suiji-card-title", text: "资产构成（账户组）" });
    const groupSlices = ACCOUNT_GROUPS
      .filter((g) => g !== "负债账户" && g !== "信用账户")
      .map((g, idx) => ({ label: g, value: summary.byGroup.get(g) ?? 0, color: paletteColor(idx) }))
      .filter((d) => d.value > 0.005)
      .sort((a, b) => b.value - a.value);
    buildInteractiveDonut(c1.createDiv({ cls: "suiji-card-body" }), groupSlices, "总资产", fmtMoney(summary.totalAssets), {
      masked: m,
      onSelect: () => this.plugin.openManage("accounts")
    });
  }

  private renderTopAccountsCard(parent: HTMLElement, engine: LedgerEngine, refDate: string): void {
    const m = this.masked;
    const summary = engine.assetSummary(refDate);
    const c2 = parent.createDiv({ cls: "suiji-card suiji-chart-half" });
    const head2 = c2.createDiv({ cls: "suiji-card-head" });
    head2.createDiv({ cls: "suiji-card-title", text: "账户余额分布 Top 10（点击查流水）" });
    const ranked = [...summary.accounts.values()]
      .filter((a) => Math.abs(a.base) > 0.005)
      .sort((a, b) => Math.abs(b.base) - Math.abs(a.base))
      .slice(0, 10);
    buildRankedHBars(
      c2.createDiv({ cls: "suiji-card-body" }),
      ranked.map((item, index) => ({
        label: item.name,
        value: item.base,
        color: item.base >= 0 ? paletteColor(index) : "var(--color-red)",
        display: fmtMoney(item.base),
        subDisplay: item.currency !== engine.baseCurrency ? `${currencySymbol(item.currency)}${fmtMoney(item.native)}` : undefined
      })),
      {
        masked: m,
        perceptualScale: true,
        onSelect: (accName) => void this.plugin.drillToLedger({ account: accName })
      }
    );
  }

  // ================= 3. 收支周期对比表 & 预算进度 =================

  private renderIncomeExpense(parent: HTMLElement, engine: LedgerEngine, insights: FinancialInsights, refDate: string): void {
    const m = this.masked;
    const card = parent.createDiv({ cls: "suiji-card" });
    card.createDiv({ cls: "suiji-card-head" }).createDiv({ cls: "suiji-card-title", text: "周期收支汇总（点击行查看对应流水）" });

    const weekRange = engine.periodRange("this-week", refDate);
    const week = engine.summarizeRange(weekRange[0], weekRange[1]);

    const table = card.createDiv({ cls: "suiji-ie-table" });
    const header = table.createDiv({ cls: "suiji-ie-row is-header" });
    header.createDiv({ text: "周期" });
    header.createDiv({ cls: "suiji-positive", text: "收入" });
    header.createDiv({ cls: "suiji-negative", text: "支出" });
    header.createDiv({ text: "结余" });

    const addRow = (label: string, income: number, expense: number, range: [string, string]): void => {
      const row = table.createDiv({ cls: "suiji-ie-row is-clickable" });
      row.createDiv({ text: label });
      row.createDiv({ cls: "suiji-positive", text: fmtMoneyMasked(income, m) });
      row.createDiv({ cls: "suiji-negative", text: fmtMoneyMasked(expense, m) });
      const net = income - expense;
      row.createDiv({
        cls: net >= 0 ? "suiji-positive" : "suiji-negative",
        text: m ? "****" : `${net >= 0 ? "+" : ""}${fmtMoney(net)}`
      });
      row.addEventListener("click", () => void this.plugin.drillToLedger({ from: range[0], to: range[1], preset: "custom" }));
    };

    addRow("本周", week.income, week.expense, weekRange);
    addRow("本月", insights.thisMonth.income, insights.thisMonth.expense, insights.monthRange);
    addRow("上月", insights.lastMonth.income, insights.lastMonth.expense, insights.lastMonthRange);
    addRow("本年", insights.thisYear.income, insights.thisYear.expense, engine.periodRange("this-year", refDate));

    const budget = insights.budgetTotal;
    if (budget > 0) {
      const bar = card.createDiv({ cls: "suiji-budget" });
      const info = bar.createDiv({ cls: "suiji-budget-info" });
      const used = insights.budgetUsed;
      const pct = Math.min(100, Math.round((used / budget) * 100));
      info.createSpan({ text: `本月预算 ${fmtMoneyMasked(budget, m)}` });
      info.createSpan({ cls: pct >= 100 ? "suiji-negative" : "suiji-positive", text: `已用 ${fmtMoneyMasked(used, m)}（${pct}%）` });
      info.createSpan({ text: `剩余 ${fmtMoneyMasked(Math.max(0, budget - used), m)}` });
      const track = bar.createDiv({ cls: "suiji-budget-track" });
      const fill = track.createDiv({ cls: "suiji-budget-fill" });
      fill.style.width = `${pct}%`;
      fill.style.background = pct >= 100 ? "#ef4444" : pct >= 80 ? "#f59e0b" : "var(--suiji-expense)";
    } else {
      card.createDiv({ cls: "suiji-card-hint", text: "提示：尚未设置本月预算，可在右上角 ⚙ 管理 → 预算 中按分类配置" });
    }
  }

  // ================= 4. 近12个月收支对比 & 净资产走势 =================

  private recent12Months(): string[] {
    const now = new Date();
    const months: string[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
    return months;
  }

  private renderTrend12mCard(parent: HTMLElement, engine: LedgerEngine): void {
    const m = this.masked;
    const months = this.recent12Months();
    const c1 = parent.createDiv({ cls: "suiji-card" });
    c1.createDiv({ cls: "suiji-card-head" }).createDiv({ cls: "suiji-card-title", text: "近 12 个月收支趋势（悬停查看月结余与储蓄率）" });
    const barItems = months.map((key) => {
      const s = engine.summarizeRange(`${key}-01`, `${key}-31`);
      return {
        label: `${Number(key.slice(5, 7))}月`,
        subLabel: key,
        income: s.income,
        expense: s.expense
      };
    });
    buildGroupedBarChart(c1.createDiv({ cls: "suiji-card-body" }), barItems, { masked: m });
  }

  private renderNetWorth12mCard(parent: HTMLElement, engine: LedgerEngine, refDate: string): void {
    const m = this.masked;
    const months = this.recent12Months();
    const c2 = parent.createDiv({ cls: "suiji-card" });
    c2.createDiv({ cls: "suiji-card-head" }).createDiv({ cls: "suiji-card-title", text: "净资产走势（近 12 个月 · 按原币余额折算）" });
    const series = engine.netAssetSeries(months, refDate);
    buildAreaLineChart(
      c2.createDiv({ cls: "suiji-card-body" }),
      series.map((p) => ({ label: `${Number(p.month.slice(5, 7))}月`, subLabel: p.month, value: p.netWorth })),
      { color: "#3b82f6", unitLabel: "净资产", masked: m }
    );
  }

  // ================= 5. 本月每日支出 & 分类占比 =================

  private renderDailyRhythmCard(parent: HTMLElement, engine: LedgerEngine, refDate: string): void {
    const m = this.masked;
    const month = refDate.slice(0, 7);
    const monthSummary = engine.summarizeRange(`${month}-01`, `${month}-31`);

    const dailyCard = parent.createDiv({ cls: "suiji-card" });
    dailyCard.createDiv({ cls: "suiji-card-head" }).createDiv({ cls: "suiji-card-title", text: `本月每日支出节奏（${month}，虚线为日均）` });
    const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    const dayData: Array<{ label: string; value: number; color: string; title?: string }> = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${month}-${String(day).padStart(2, "0")}`;
      const val = monthSummary.byDay.get(key)?.expense ?? 0;
      dayData.push({ label: String(day), value: val, color: "var(--suiji-expense)", title: key });
    }
    buildDailyBars(dailyCard.createDiv({ cls: "suiji-card-body" }), dayData, { masked: m });
  }

  private renderCategoryBreakdown(parent: HTMLElement, engine: LedgerEngine, refDate: string): void {
    const m = this.masked;
    const catWrap = parent.createDiv({ cls: "suiji-card" });
    const head = catWrap.createDiv({ cls: "suiji-card-head" });
    head.createDiv({ cls: "suiji-card-title", text: "分类收支结构（点击分类下钻流水）" });
    const seg = head.createDiv({ cls: "suiji-seg-mini" });
    const body = catWrap.createDiv();

    const drawScope = (): void => {
      seg.empty();
      for (const [key, label] of [["month", "本月"], ["year", "本年"], ["all", "累计"]] as const) {
        const btn = seg.createEl("button", { text: label });
        if (this.catScope === key) btn.addClass("is-active");
        btn.addEventListener("click", () => { this.catScope = key; drawScope(); });
      }
      body.empty();
      const [from, to]: [string, string] = this.catScope === "month"
        ? engine.periodRange("this-month", refDate)
        : this.catScope === "year"
          ? engine.periodRange("this-year", refDate)
          : ["0000-01-01", "9999-12-31"];
      const s = engine.summarizeRange(from, to);

      const pair = body.createDiv({ cls: "suiji-chart-row" });

      const expCard = pair.createDiv({ cls: "suiji-chart-half" });
      expCard.createDiv({ cls: "suiji-card-subtitle", text: `支出分类（共 ${fmtMoneyMasked(s.expense, m)}）` });
      const expSlices = [...s.byCategory.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([label, value], i) => ({ label, value, color: paletteColor(i) }));
      buildInteractiveDonut(expCard.createDiv(), expSlices, "总支出", fmtMoney(s.expense), {
        masked: m,
        onSelect: (cat) => void this.plugin.drillToLedger({
          category: cat,
          ...(this.catScope !== "all" ? { from, to, preset: "custom" } : {})
        })
      });

      const incCard = pair.createDiv({ cls: "suiji-chart-half" });
      incCard.createDiv({ cls: "suiji-card-subtitle", text: `收入分类（共 ${fmtMoneyMasked(s.income, m)}）` });
      const incSlices = [...s.byIncomeCategory.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([label, value], i) => ({ label, value, color: paletteColor(i + 4) }));
      buildInteractiveDonut(incCard.createDiv(), incSlices, "总收入", fmtMoney(s.income), {
        masked: m,
        onSelect: (cat) => void this.plugin.drillToLedger({
          category: cat,
          ...(this.catScope !== "all" ? { from, to, preset: "custom" } : {})
        })
      });
    };
    drawScope();
  }

  // ================= 6. 财务简报 =================

  private renderBrief(parent: HTMLElement, items: Transaction[]): void {
    const brief = parent.createDiv({ cls: "suiji-brief" });
    const firstDate = items.length ? (items.map((item) => item.date).sort()[0] ?? today()) : today();
    const days = Math.max(1, Math.round((new Date(`${today()}T00:00:00`).getTime() - new Date(`${firstDate}T00:00:00`).getTime()) / 86400000) + 1);
    const activeAccounts = new Set(items.map((item) => item.account || item.targetAccount)).size;
    const transfers = items.filter((item) => item.type === "转账").length;
    const withAttachments = items.filter((item) => item.attachments.length > 0).length;
    const briefItems: Array<[string, string]> = [
      ["记账天数", `${days} 天`],
      ["账目总数", `${items.length} 笔`],
      ["转账笔数", `${transfers} 笔`],
      ["活跃账户", `${activeAccounts} / ${this.plugin.settings.accounts.length} 个`],
      ["凭证附件", `${withAttachments} 笔`],
      ["AI 接口", this.plugin.settings.aiBridgeEnabled !== false ? "已开启 (summary.json)" : "已关闭"]
    ];
    for (const [label, value] of briefItems) {
      const cell = brief.createDiv({ cls: "suiji-brief-cell" });
      cell.createDiv({ cls: "suiji-brief-label", text: label });
      cell.createDiv({ cls: "suiji-brief-value", text: value });
    }
  }
}

// ================= 自定义概览排版弹窗 =================

export class OverviewCustomizeModal extends Modal {
  private layout: OverviewLayoutConfig;

  constructor(app: App, private readonly plugin: BookkeepingPlugin, private readonly onUpdated: () => void) {
    super(app);
    this.layout = resolveOverviewLayout(plugin.settings.overviewLayout);
  }

  onOpen(): void {
    this.modalEl.addClass("bookkeeping-modal", "suiji-manage-modal", "suiji-customize-modal");
    this.setTitle("自定义概览指标与对称排版");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async persist(): Promise<void> {
    this.plugin.settings.overviewLayout = JSON.parse(JSON.stringify(this.layout)) as OverviewLayoutConfig;
    await this.plugin.saveSettingsQuietly();
    this.onUpdated();
    this.render();
  }

  private render(): void {
    const content = this.contentEl;
    content.empty();

    const presetBar = content.createDiv({ cls: "suiji-manage-form" });
    presetBar.createSpan({ cls: "suiji-muted", text: "快速排版预设：" });
    presetBar.createEl("button", { text: "精简核心" }).addEventListener("click", () => {
      this.layout = {
        kpis: ["monthBalance", "monthIO"],
        cards: [
          { id: "hero", visible: true, span: "full" },
          { id: "periodTable", visible: true, span: "half" },
          { id: "trend12m", visible: true, span: "half" },
          { id: "categoryDonut", visible: true, span: "full" },
          { id: "assetDonut", visible: false, span: "half" },
          { id: "topAccounts", visible: false, span: "half" },
          { id: "netWorth12m", visible: false, span: "half" },
          { id: "dailyRhythm", visible: false, span: "full" },
          { id: "brief", visible: false, span: "full" }
        ]
      };
      void this.persist();
    });
    presetBar.createEl("button", { cls: "mod-cta", text: "默认均衡" }).addEventListener("click", () => {
      this.layout = resolveOverviewLayout(DEFAULT_OVERVIEW_LAYOUT);
      void this.persist();
    });
    presetBar.createEl("button", { text: "全面分析" }).addEventListener("click", () => {
      this.layout = {
        kpis: [...ALL_KPI_IDS],
        cards: DEFAULT_OVERVIEW_LAYOUT.cards.map((c) => ({ ...c, visible: true }))
      };
      void this.persist();
    });

    const body = content.createDiv({ cls: "suiji-manage-body" });

    // 1. 顶部 KPI 指标卡
    body.createEl("h3", { text: `顶部 KPI 指标卡（已选 ${this.layout.kpis.length} 项 · 自动对称排列）` });
    const orderedKpis: OverviewKpiId[] = [
      ...this.layout.kpis,
      ...ALL_KPI_IDS.filter((id) => !this.layout.kpis.includes(id))
    ];
    for (const id of orderedKpis) {
      const enabled = this.layout.kpis.includes(id);
      const idx = this.layout.kpis.indexOf(id);
      const row = body.createDiv({ cls: "suiji-customize-row" });
      const left = row.createEl("label", { cls: "suiji-customize-check" });
      const box = left.createEl("input", { type: "checkbox" });
      box.checked = enabled;
      box.addEventListener("change", () => {
        if (box.checked) this.layout.kpis.push(id);
        else this.layout.kpis = this.layout.kpis.filter((k) => k !== id);
        void this.persist();
      });
      const textWrap = left.createDiv();
      textWrap.createDiv({ cls: "suiji-customize-name", text: KPI_META[id].label });
      textWrap.createDiv({ cls: "suiji-customize-desc", text: KPI_META[id].desc });

      const ctrls = row.createDiv({ cls: "suiji-customize-ctrls" });
      if (enabled) {
        const up = ctrls.createEl("button", { text: "↑", attr: { type: "button" } });
        up.disabled = idx <= 0;
        up.addEventListener("click", () => {
          [this.layout.kpis[idx - 1], this.layout.kpis[idx]] = [this.layout.kpis[idx]!, this.layout.kpis[idx - 1]!];
          void this.persist();
        });
        const down = ctrls.createEl("button", { text: "↓", attr: { type: "button" } });
        down.disabled = idx >= this.layout.kpis.length - 1;
        down.addEventListener("click", () => {
          [this.layout.kpis[idx + 1], this.layout.kpis[idx]] = [this.layout.kpis[idx]!, this.layout.kpis[idx + 1]!];
          void this.persist();
        });
      }
    }

    // 2. 图表与模块
    body.createEl("h3", { text: "图表与模块（支持显示开关、上下排序、半宽/全宽排版，系统自动补齐孤单半宽）" });
    this.layout.cards.forEach((card, idx) => {
      const meta = CARD_META[card.id];
      const row = body.createDiv({ cls: "suiji-customize-row" });
      const left = row.createEl("label", { cls: "suiji-customize-check" });
      const box = left.createEl("input", { type: "checkbox" });
      box.checked = card.visible;
      box.addEventListener("change", () => {
        card.visible = box.checked;
        void this.persist();
      });
      left.createSpan({ cls: "suiji-customize-name", text: meta.label });

      const ctrls = row.createDiv({ cls: "suiji-customize-ctrls" });
      if (meta.allowHalf) {
        const spanBtn = ctrls.createEl("button", {
          cls: card.span === "half" ? "is-active" : "",
          text: card.span === "half" ? "半宽并排" : "全宽通栏",
          attr: { type: "button" }
        });
        spanBtn.addEventListener("click", () => {
          card.span = card.span === "half" ? "full" : "half";
          void this.persist();
        });
      }
      const up = ctrls.createEl("button", { text: "↑", attr: { type: "button" } });
      up.disabled = idx <= 0;
      up.addEventListener("click", () => {
        [this.layout.cards[idx - 1], this.layout.cards[idx]] = [this.layout.cards[idx]!, this.layout.cards[idx - 1]!];
        void this.persist();
      });
      const down = ctrls.createEl("button", { text: "↓", attr: { type: "button" } });
      down.disabled = idx >= this.layout.cards.length - 1;
      down.addEventListener("click", () => {
        [this.layout.cards[idx + 1], this.layout.cards[idx]] = [this.layout.cards[idx]!, this.layout.cards[idx + 1]!];
        void this.persist();
      });
    });
  }
}

export const OVERVIEW_NOTE = "概览页：可定制对称 Bento 总览 + LedgerEngine 单一口径 + 交互图表下钻";
