// 日历视图：支持周起始设置、支出热力色阶、点击日期快捷补记与外币双显
import type BookkeepingPlugin from "./main";
import type { Transaction } from "./types";
import { fmtCompactCN, fmtMoney, fmtMoneyMasked, typeBadge, weekdayZh } from "./ui-kit";
import { categoryColor, categoryIcon } from "./icons";
import { LedgerEngine } from "./engine";
import { today } from "./utils";

export interface CalendarViewState {
  year: number;
  month: number;
  selected: string;
}

export class CalendarComponent {
  private year: number;
  private month: number; // 0-based
  private selected = "";
  private all: Transaction[] = [];
  private engine!: LedgerEngine;
  private gridEl: HTMLElement | null = null;
  private dayEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private monthSummaryEl: HTMLElement | null = null;

  constructor(private readonly plugin: BookkeepingPlugin, private readonly container: HTMLElement) {
    const now = new Date();
    this.year = now.getFullYear();
    this.month = now.getMonth();
    this.selected = today();
  }

  exportState(): CalendarViewState {
    return { year: this.year, month: this.month, selected: this.selected };
  }

  restoreState(state: CalendarViewState): void {
    this.year = state.year;
    this.month = state.month;
    this.selected = state.selected;
  }

  private get masked(): boolean {
    return Boolean(this.plugin.settings.privacyMode);
  }

  async render(): Promise<void> {
    try {
      this.all = await this.plugin.store.list();
      this.engine = await this.plugin.store.engine();
    } catch (error) {
      console.error("[suiji-calendar] list error", error);
      return;
    }
    this.container.empty();
    this.container.addClass("suiji-calendar");
    this.renderHeader();
    this.gridEl = this.container.createDiv({ cls: "suiji-calendar-grid" });
    this.dayEl = this.container.createDiv({ cls: "suiji-calendar-detail" });
    this.renderGrid();
    this.renderDayDetail();
  }

  private monthKey(): string {
    return `${this.year}-${String(this.month + 1).padStart(2, "0")}`;
  }

  private renderHeader(): void {
    const header = this.container.createDiv({ cls: "suiji-calendar-header" });
    header.createEl("button", { text: "◀ 上月", cls: "suiji-calendar-nav" }).addEventListener("click", () => this.shiftMonth(-1));
    this.titleEl = header.createDiv({ cls: "suiji-calendar-title" });
    header.createEl("button", { text: "下月 ▶", cls: "suiji-calendar-nav" }).addEventListener("click", () => this.shiftMonth(1));
    header.createEl("button", { text: "今天", cls: "suiji-calendar-nav" }).addEventListener("click", () => {
      const now = new Date();
      this.year = now.getFullYear();
      this.month = now.getMonth();
      this.selected = today();
      this.renderAll();
    });
    this.monthSummaryEl = header.createDiv({ cls: "suiji-calendar-month-summary" });
    this.refreshTitleAndSummary();
  }

  private shiftMonth(delta: number): void {
    this.month += delta;
    if (this.month < 0) { this.month = 11; this.year--; }
    if (this.month > 11) { this.month = 0; this.year++; }
    this.renderAll();
  }

  private refreshTitleAndSummary(): void {
    const m = this.masked;
    if (this.titleEl) this.titleEl.setText(`${this.year}年 ${this.month + 1}月`);
    if (this.monthSummaryEl) {
      this.monthSummaryEl.empty();
      const monthKey = this.monthKey();
      const s = this.engine.summarizeRange(`${monthKey}-01`, `${monthKey}-31`);
      this.monthSummaryEl.createSpan({ cls: "suiji-positive", text: `收 +${fmtMoneyMasked(s.income, m)}` });
      this.monthSummaryEl.createSpan({ cls: "suiji-negative", text: `支 -${fmtMoneyMasked(s.expense, m)}` });
      this.monthSummaryEl.createSpan({ text: `结余 ${m ? "****" : `${s.balance >= 0 ? "+" : ""}${fmtMoney(s.balance)}`} · ${s.count} 笔` });
    }
  }

  private renderAll(): void {
    this.refreshTitleAndSummary();
    this.renderGrid();
    this.renderDayDetail();
  }

  private renderGrid(): void {
    if (!this.gridEl) return;
    const m = this.masked;
    this.gridEl.empty();
    const mondayFirst = this.plugin.settings.calendarWeekStart === "monday";
    const weekdays = mondayFirst ? ["一", "二", "三", "四", "五", "六", "日"] : ["日", "一", "二", "三", "四", "五", "六"];
    for (const weekday of weekdays) {
      this.gridEl.createDiv({ cls: "suiji-calendar-weekday", text: weekday });
    }

    const monthKey = this.monthKey();
    const byDay = new Map<string, Transaction[]>();
    for (const item of this.all) {
      if (!item.date.startsWith(monthKey)) continue;
      const list = byDay.get(item.date) ?? [];
      list.push(item);
      byDay.set(item.date, list);
    }

    const dayTotals = new Map<string, { income: number; expense: number; transfer: number }>();
    for (const [date, list] of byDay) {
      const s = this.engine.summarizeItems(list);
      const trAmt = list.filter((i) => i.type === "转账" || i.type === "余额变更" || i.type === "债权变更")
        .reduce((acc, i) => acc + Math.abs(i.amount), 0);
      dayTotals.set(date, { income: s.income, expense: s.expense, transfer: trAmt });
    }

    const rawStart = new Date(this.year, this.month, 1).getDay();
    const offset = mondayFirst ? (rawStart + 6) % 7 : rawStart;
    const daysInMonth = new Date(this.year, this.month + 1, 0).getDate();

    for (let i = 0; i < offset; i++) this.gridEl.createDiv({ cls: "suiji-calendar-cell is-empty" });

    for (let day = 1; day <= daysInMonth; day++) {
      const date = `${monthKey}-${String(day).padStart(2, "0")}`;
      const items = byDay.get(date) ?? [];
      const totals = dayTotals.get(date) ?? { income: 0, expense: 0, transfer: 0 };
      const isSelected = date === this.selected;
      const isToday = date === today();

      const cell = this.gridEl.createDiv({
        cls: `suiji-calendar-cell${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}`
      });

      cell.createDiv({ cls: "suiji-calendar-day", text: String(day) });
      if (items.length) {
        cell.createDiv({ cls: "suiji-calendar-count", text: `${items.length}笔` });
        if (totals.expense > 0) cell.createDiv({ cls: "suiji-calendar-amount suiji-negative", text: `-${fmtMoneyMasked(totals.expense, m)}` });
        if (totals.income > 0) cell.createDiv({ cls: "suiji-calendar-amount suiji-positive", text: `+${fmtMoneyMasked(totals.income, m)}` });
        if (totals.expense === 0 && totals.income === 0 && totals.transfer > 0) {
          cell.createDiv({ cls: "suiji-calendar-transfer", text: m ? "转 ****" : `转 ${fmtCompactCN(totals.transfer)}` });
        }
      }
      cell.addEventListener("click", () => {
        this.selected = date;
        this.renderGrid();
        this.renderDayDetail();
      });
    }
  }

  private renderDayDetail(): void {
    if (!this.dayEl) return;
    const m = this.masked;
    this.dayEl.empty();
    const header = this.dayEl.createDiv({ cls: "suiji-calendar-day-header" });
    const left = header.createDiv();
    left.createSpan({ cls: "suiji-calendar-day-title", text: `${this.selected} ${weekdayZh(this.selected)}` });

    const items = this.all.filter((item) => item.date === this.selected).sort((a, b) => a.time.localeCompare(b.time));
    const s = this.engine.summarizeItems(items);
    left.createSpan({
      cls: "suiji-calendar-day-stats",
      text: ` 共 ${items.length} 笔 · 收 ${fmtMoneyMasked(s.income, m)} · 支 ${fmtMoneyMasked(s.expense, m)}`
    });

    header.createEl("button", { cls: "mod-cta", text: "＋ 记该日一笔" })
      .addEventListener("click", () => this.plugin.openEntry(false, null, { date: this.selected }));

    for (const item of items) this.renderDayRow(item);
    if (!items.length) {
      this.dayEl.createDiv({ cls: "suiji-calendar-empty", text: "当天没有账目，点击右上角「＋ 记该日一笔」即可记录" });
    }
  }

  private renderDayRow(item: Transaction): void {
    const m = this.masked;
    const effect = this.plugin.store.typeEffect(item.type);
    const toneCls = item.type === "转账" || item.type === "余额变更" || item.type === "债权变更"
      ? "is-transfer"
      : effect === "positive"
        ? "is-income"
        : "is-expense";
    const row = this.dayEl!.createDiv({ cls: `suiji-row suiji-calendar-row ${toneCls}` });

    const icon = row.createDiv({ cls: "suiji-row-icon" });
    icon.style.setProperty("--cat-color", categoryColor(item));
    icon.append(categoryIcon(item));

    const main = row.createDiv({ cls: "suiji-row-main" });
    const titleRow = main.createDiv({ cls: "suiji-row-title" });
    if (!["支出", "收入", "转账"].includes(item.type)) {
      const badge = typeBadge(item.type);
      titleRow.createSpan({ cls: `suiji-type-badge ${badge.cls}`, text: badge.text });
    }

    let primaryTitle = item.subcategory || item.category || item.type;
    if (item.type === "转账") {
      primaryTitle = `${item.account || "?"} → ${item.targetAccount || "?"}`;
    } else if (item.type === "余额变更" || item.type === "债权变更") {
      primaryTitle = `${item.account || ""} · ${item.type}`;
    }
    titleRow.createSpan({ cls: "suiji-row-category", text: primaryTitle });

    const rawDesc = item.note === "无" ? "" : (item.note || "").trim();
    if (rawDesc && rawDesc !== "转账" && rawDesc !== "余额变更") {
      titleRow.createSpan({ cls: "suiji-row-note", text: rawDesc });
    }

    const subRow = main.createDiv({ cls: "suiji-row-sub" });
    if (item.type !== "转账" && item.type !== "余额变更" && item.type !== "债权变更" && item.account) {
      subRow.createSpan({ cls: "suiji-meta-pill", text: item.account });
    }
    if (item.member) subRow.createSpan({ cls: "suiji-meta-pill", text: item.member });
    if (item.store) subRow.createSpan({ cls: "suiji-meta-pill", text: item.store });
    if (item.project) subRow.createSpan({ cls: "suiji-meta-pill", text: item.project });
    if (item.time) subRow.createSpan({ cls: "suiji-meta-time", text: item.time });

    const amtWrap = row.createDiv({ cls: "suiji-row-amount-wrap" });
    let amountCls = effect === "positive" ? "suiji-positive" : effect === "negative" ? "suiji-negative" : "";
    let prefix = "";
    if (effect === "positive") {
      prefix = item.amount >= 0 ? "+" : "-";
    } else if (effect === "negative") {
      prefix = item.amount >= 0 ? "-" : "+";
    } else if (item.type === "余额变更" || item.type === "债权变更") {
      prefix = item.amount >= 0 ? "+" : "-";
      amountCls = item.amount >= 0 ? "suiji-positive" : "suiji-negative";
    } else if (item.amount < 0) {
      prefix = "-";
    }

    amtWrap.createDiv({
      cls: `suiji-row-amount ${amountCls}`.trim(),
      text: m ? "****" : `${prefix}${fmtMoney(Math.abs(item.amount))}`
    });
    const baseCur = this.engine.baseCurrency;
    const cur = item.currency || baseCur;
    const native = this.engine.nativeAmount(item);
    if (!m && cur !== baseCur) {
      amtWrap.createDiv({
        cls: "suiji-row-amount-sub",
        text: `${fmtMoney(native)} ${cur} · @${item.rate ?? 1}`
      });
    }

    row.addEventListener("click", () => this.plugin.openEntry(false, item));
  }
}
