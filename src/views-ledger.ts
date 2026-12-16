// 流水视图：两层清爽工作台 + 4格微汇总 + 960px居中流 + 双边按账户转账 + 实时高亮搜索 + 点击弹出完整详情弹窗
import { Notice } from "obsidian";
import type BookkeepingPlugin from "./main";
import type { LedgerDrillFilter } from "./dashboard-view";
import { ACCOUNT_GROUPS, type LedgerDimensionKey, type Transaction, type TransactionType } from "./types";
import { errorMessageZh, roundMoney, today } from "./utils";
import {
  appendHighlightedText,
  bindDropdownGlobalClose,
  ConfirmModal,
  createDropdown,
  emptyState,
  fmtMoney,
  fmtMoneyMasked,
  setDropdownLabel,
  typeBadge,
  weekdayZh
} from "./ui-kit";
import { categoryColor, categoryIcon } from "./icons";
import { LedgerEngine } from "./engine";

type Dimension = "none" | "account" | "category" | "project" | "store" | "member";
type TimeScale = "all" | "year" | "month" | "week" | "day";

interface LedgerFilters {
  preset: "today" | "this-week" | "this-month" | "this-year" | "all" | "custom";
  from: string;
  to: string;
  types: Set<TransactionType>;
  category: string;
  subcategory: string;
  accounts: Set<string>;
  stores: Set<string>;
  projects: Set<string>;
  members: Set<string>;
  tags: Set<string>;
  minAmount: string;
  maxAmount: string;
  keyword: string;
  dimension: Dimension;
  scale: TimeScale;
  scaleAnchor: string;
}

function monthBounds(monthKey: string): [string, string] {
  const [y, m] = monthKey.split("-").map(Number) as [number, number];
  const lastDay = new Date(y, m, 0).getDate();
  return [`${monthKey}-01`, `${monthKey}-${String(lastDay).padStart(2, "0")}`];
}

function defaultFilters(): LedgerFilters {
  const curMonth = today().slice(0, 7);
  const [from, to] = monthBounds(curMonth);
  return {
    preset: "this-month", from, to, types: new Set(),
    category: "", subcategory: "", accounts: new Set(), stores: new Set(), projects: new Set(), members: new Set(),
    tags: new Set(), minAmount: "", maxAmount: "", keyword: "", dimension: "none",
    scale: "all", scaleAnchor: today()
  };
}

function dateOf(day: Date): string {
  const year = day.getFullYear();
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");
  return `${year}-${month}-${date}`;
}

export interface LedgerViewState {
  filters: LedgerFilters;
  showMoreFilters: boolean;
  batchMode: boolean;
  sidebarYear: number;
  sidebarScope: "month" | "year" | "all";
  sidebarMonth: string;
  sidebarAutoDefault: boolean;
  expandedGroups: string[];
  shown: number;
}

export class LedgerListComponent {
  private filters: LedgerFilters = defaultFilters();
  private shown = 200;
  private all: Transaction[] = [];
  private engine!: LedgerEngine;
  private showMoreFilters = false;
  private activeFilterChips: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private summaryEl: HTMLElement | null = null;
  private batchMode = false;
  private selectedIds = new Set<string>();
  private batchHostEl: HTMLElement | null = null;
  private viewTabsEl: HTMLElement | null = null;
  private timeButtonEl: HTMLElement | null = null;
  private scaleButtonEl: HTMLElement | null = null;
  private moreDrawerEl: HTMLElement | null = null;
  private sidebarEl: HTMLElement | null = null;
  private observer: IntersectionObserver | null = null;
  private searchTimer = 0;
  private sidebarYear = Number(today().slice(0, 4));
  private sidebarScope: "month" | "year" | "all" = "month";
  private sidebarMonth = today().slice(0, 7);
  private sidebarAutoDefault = true;
  private expandedGroups = new Set<string>();

  constructor(private readonly plugin: BookkeepingPlugin, private readonly container: HTMLElement) {}

  exportState(): LedgerViewState {
    const f = this.filters;
    return {
      filters: {
        ...f,
        types: new Set(f.types),
        accounts: new Set(f.accounts),
        stores: new Set(f.stores),
        projects: new Set(f.projects),
        members: new Set(f.members),
        tags: new Set(f.tags)
      },
      showMoreFilters: this.showMoreFilters,
      batchMode: this.batchMode,
      sidebarYear: this.sidebarYear,
      sidebarScope: this.sidebarScope,
      sidebarMonth: this.sidebarMonth,
      sidebarAutoDefault: this.sidebarAutoDefault,
      expandedGroups: [...this.expandedGroups],
      shown: this.shown
    };
  }

  restoreState(state: LedgerViewState): void {
    const f = state.filters;
    this.filters = {
      ...f,
      types: new Set(f.types),
      accounts: new Set(f.accounts),
      stores: new Set(f.stores),
      projects: new Set(f.projects),
      members: new Set(f.members),
      tags: new Set(f.tags)
    };
    this.showMoreFilters = state.showMoreFilters;
    this.batchMode = state.batchMode;
    this.sidebarYear = state.sidebarYear;
    this.sidebarScope = state.sidebarScope;
    this.sidebarMonth = state.sidebarMonth;
    this.sidebarAutoDefault = state.sidebarAutoDefault;
    this.expandedGroups = new Set(state.expandedGroups);
    this.shown = state.shown;
  }

  destroy(): void {
    this.observer?.disconnect();
    this.observer = null;
    window.clearTimeout(this.searchTimer);
    this.searchTimer = 0;
  }

  setExternalFilter(drill: LedgerDrillFilter): void {
    this.filters = defaultFilters();
    this.expandedGroups.clear();
    this.sidebarAutoDefault = false;
    if (drill.dimension) this.filters.dimension = drill.dimension;
    if (drill.category) this.filters.category = drill.category;
    if (drill.subcategory) this.filters.subcategory = drill.subcategory;
    if (drill.account) this.filters.accounts.add(drill.account);
    if (drill.project) this.filters.projects.add(drill.project);
    if (drill.store) this.filters.stores.add(drill.store);
    if (drill.member) this.filters.members.add(drill.member);
    if (drill.from && drill.to) {
      this.filters.preset = drill.preset ?? "custom";
      this.filters.from = drill.from;
      this.filters.to = drill.to;
      if (drill.from.slice(0, 7) === drill.to.slice(0, 7)) {
        this.sidebarScope = "month";
        this.sidebarMonth = drill.from.slice(0, 7);
        this.sidebarYear = Number(this.sidebarMonth.slice(0, 4));
      } else if (drill.from.endsWith("-01-01") && drill.to.endsWith("-12-31") && drill.from.slice(0, 4) === drill.to.slice(0, 4)) {
        this.sidebarScope = "year";
        this.sidebarYear = Number(drill.from.slice(0, 4));
      } else {
        this.sidebarScope = "all";
      }
    } else if (drill.preset) {
      this.applyTimePreset(drill.preset, false);
    } else {
      // 下钻某个账户/分类时默认看全部时间
      this.filters.preset = "all";
      this.filters.from = "0000-01-01";
      this.filters.to = "9999-12-31";
      this.sidebarScope = "all";
    }
  }

  async render(): Promise<void> {
    try {
      this.all = await this.plugin.store.list();
      this.engine = await this.plugin.store.engine();
    } catch (error) {
      console.error("[suiji-ledger] list error", error);
      new Notice(`流水加载失败：${errorMessageZh(error)}`, 10000);
      return;
    }
    this.container.empty();
    const layout = this.container.createDiv({ cls: "suiji-ledger-layout" });
    this.sidebarEl = layout.createDiv({ cls: "suiji-ledger-sidebar" });
    const root = layout.createDiv({ cls: "suiji-ledger suiji-ledger-main" });
    bindDropdownGlobalClose(layout);

    this.renderSidebar();
    this.renderWorkbenchControls(root);
    this.summaryEl = root.createDiv({ cls: "suiji-ledger-summary" });
    this.batchHostEl = root.createDiv();
    if (this.batchMode) this.renderBatchBar();
    this.listEl = root.createDiv({ cls: "suiji-ledger-list" });
    try { this.renderList(); } catch (error) { console.error("[suiji-ledger] list error", error); }
  }

  // ================= PC 月度收支速览侧边栏（手机端自动变为横向胶囊条） =================

  private renderSidebar(): void {
    if (!this.sidebarEl || !this.engine) return;
    const host = this.sidebarEl;
    host.empty();
    const m = this.masked;

    const topBox = host.createDiv({ cls: "suiji-sidebar-top" });
    const yearBar = topBox.createDiv({ cls: "suiji-sidebar-yearbar" });
    yearBar.createEl("button", { text: "◀", attr: { type: "button", "aria-label": "上一年" } }).addEventListener("click", () => {
      this.sidebarYear -= 1;
      this.renderSidebar();
    });
    const yearBtn = yearBar.createEl("button", {
      cls: `suiji-sidebar-year-btn${this.sidebarScope === "year" && this.filters.from.startsWith(String(this.sidebarYear)) ? " is-active" : ""}`,
      text: `${this.sidebarYear}年`,
      attr: { type: "button", title: `查看 ${this.sidebarYear} 年全年按月分组流水` }
    });
    yearBtn.addEventListener("click", () => {
      this.sidebarScope = "year";
      this.sidebarAutoDefault = false;
      this.filters.scale = "all";
      this.filters.preset = this.sidebarYear === Number(today().slice(0, 4)) ? "this-year" : "custom";
      this.filters.from = `${this.sidebarYear}-01-01`;
      this.filters.to = `${this.sidebarYear}-12-31`;
      this.resetPagination();
      this.renderSidebar();
      this.renderList();
      this.renderChips();
      this.updateTimeButton();
      this.updateScaleButton();
    });
    yearBar.createEl("button", { text: "▶", attr: { type: "button", "aria-label": "下一年" } }).addEventListener("click", () => {
      this.sidebarYear += 1;
      this.renderSidebar();
    });

    const allBtn = topBox.createEl("button", {
      cls: `suiji-sidebar-all-btn${this.sidebarScope === "all" && this.filters.preset === "all" ? " is-active" : ""}`,
      attr: { type: "button" }
    });
    allBtn.createSpan({ cls: "suiji-all-label-full", text: "全部时间 · 按月瀑布" });
    allBtn.createSpan({ cls: "suiji-all-label-short", text: "全部时间" });
    allBtn.addEventListener("click", () => {
      this.sidebarScope = "all";
      this.sidebarAutoDefault = false;
      this.filters.scale = "all";
      this.filters.preset = "all";
      this.filters.from = "0000-01-01";
      this.filters.to = "9999-12-31";
      this.resetPagination();
      this.renderSidebar();
      this.renderList();
      this.renderChips();
      this.updateTimeButton();
      this.updateScaleButton();
    });

    const listWrap = host.createDiv({ cls: "suiji-sidebar-months" });
    const curMonth = today().slice(0, 7);
    const summaries = this.engine.yearMonthSummaries(this.sidebarYear);
    for (const row of summaries) {
      const active = this.sidebarScope === "month" && this.sidebarMonth === row.month && this.filters.scale === "all";
      const item = listWrap.createDiv({
        cls: `suiji-sidebar-month${active ? " is-active" : ""}${row.count === 0 ? " is-empty" : ""}`
      });
      const left = item.createDiv({ cls: "suiji-sidebar-month-left" });
      left.createSpan({ cls: "suiji-sidebar-month-num", text: `${row.monthNum}月` });
      if (row.month === curMonth) {
        left.createSpan({ cls: "suiji-sidebar-cur-tag", text: "本月" });
      }
      const nums = item.createDiv({ cls: "suiji-sidebar-month-nums" });
      nums.createDiv({
        cls: "suiji-positive",
        text: m ? "****" : (row.income > 0 ? `+${fmtMoney(row.income)}` : "0")
      });
      nums.createDiv({
        cls: "suiji-negative",
        text: m ? "****" : (row.expense > 0 ? `-${fmtMoney(row.expense)}` : "0")
      });

      item.addEventListener("click", () => {
        const [f, t] = monthBounds(row.month);
        this.sidebarScope = "month";
        this.sidebarMonth = row.month;
        this.sidebarAutoDefault = false;
        this.filters.scale = "all";
        this.filters.from = f;
        this.filters.to = t;
        this.filters.preset = row.month === curMonth ? "this-month" : "custom";
        this.resetPagination();
        this.renderSidebar();
        this.renderList();
        this.renderChips();
        this.updateTimeButton();
        this.updateScaleButton();
      });
    }
  }

  refresh(): void {
    void this.render();
  }

  private get masked(): boolean {
    return Boolean(this.plugin.settings.privacyMode);
  }

  // ================= 两层式工作台控制栏 =================

  private renderWorkbenchControls(root: HTMLElement): void {
    // 第一行：视图分段切换 + 搜索/批量/导出
    const row1 = root.createDiv({ cls: "suiji-workbench-row1" });
    this.viewTabsEl = row1.createDiv({ cls: "suiji-view-tabs" });
    const options: Array<[Dimension, string]> = [
      ["none", "日流水"], ["account", "按账户"], ["category", "按分类"],
      ["project", "按项目"], ["store", "按商家"], ["member", "按成员"]
    ];
    for (const [value, label] of options) {
      const button = this.viewTabsEl.createEl("button", { text: label });
      button.setAttribute("data-dimension", value);
      if (this.filters.dimension === value) button.addClass("is-active");
      button.addEventListener("click", () => {
        if (this.filters.dimension === value) return;
        this.filters.dimension = value;
        this.expandedGroups.clear();
        if (this.sidebarAutoDefault) {
          if (value !== "none") {
            this.sidebarScope = "all";
            this.filters.preset = "all";
            this.filters.from = "0000-01-01";
            this.filters.to = "9999-12-31";
          } else {
            const curM = today().slice(0, 7);
            const [f, t] = monthBounds(curM);
            this.sidebarScope = "month";
            this.sidebarMonth = curM;
            this.filters.preset = "this-month";
            this.filters.from = f;
            this.filters.to = t;
          }
          this.renderSidebar();
          this.updateTimeButton();
        }
        this.resetPagination();
        this.refreshViewTabsActive();
        this.renderList();
        this.renderChips();
      });
    }

    const tools = row1.createDiv({ cls: "suiji-workbench-tools" });
    const search = tools.createDiv({ cls: "suiji-search" });
    const input = search.createEl("input", { type: "search", placeholder: "搜索备注 / 分类 / 账户 / 标签…", value: this.filters.keyword });
    const applyKeyword = (): void => {
      this.filters.keyword = input.value.trim();
      if (this.filters.keyword && this.sidebarAutoDefault) {
        this.sidebarScope = "all";
        this.sidebarAutoDefault = false;
        this.filters.preset = "all";
        this.filters.from = "0000-01-01";
        this.filters.to = "9999-12-31";
        this.renderSidebar();
        this.updateTimeButton();
      }
      this.resetPagination();
      this.renderList();
      this.renderChips();
    };
    input.addEventListener("input", () => {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(applyKeyword, 240);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        window.clearTimeout(this.searchTimer);
        applyKeyword();
      }
    });

    tools.createEl("button", {
      cls: `suiji-btn-pill${this.batchMode ? " is-active" : ""}`,
      text: this.batchMode ? "退出多选" : "批量"
    }).addEventListener("click", () => {
      this.batchMode = !this.batchMode;
      if (!this.batchMode) this.selectedIds.clear();
      void this.render();
    });
    tools.createEl("button", { cls: "suiji-btn-pill", text: "导出" }).addEventListener("click", () => void this.exportFiltered());

    // 第二行：高频筛选胶囊 + 更多筛选折叠抽屉 + 清空
    const row2 = root.createDiv({ cls: "suiji-workbench-row2" });
    const presetLabel = {
      "today": "今天", "this-week": "本周", "this-month": "本月", "this-year": "本年", "all": "全部时间", "custom": "自定义"
    }[this.filters.preset];
    this.timeButtonEl = createDropdown(row2, presetLabel, (panel) => this.renderTimePanel(panel), this.filters.preset !== "all");
    this.scaleButtonEl = createDropdown(row2, this.scaleButtonText(), (panel) => this.renderScalePanel(panel), this.filters.scale !== "all");
    createDropdown(row2, "类型", (panel) => this.renderTypesPanel(panel), this.filters.types.size > 0);
    createDropdown(row2, "分类", (panel) => this.renderCategoryPanel(panel), Boolean(this.filters.category));
    createDropdown(row2, "账户", (panel) => this.renderSetPanel(panel, "accounts"), this.filters.accounts.size > 0);

    const hasSecondary = Boolean(
      this.filters.stores.size || this.filters.projects.size || this.filters.members.size ||
      this.filters.tags.size || this.filters.minAmount || this.filters.maxAmount
    );
    if (hasSecondary) this.showMoreFilters = true;

    const moreBtn = row2.createEl("button", {
      cls: `suiji-filter-btn${this.showMoreFilters || hasSecondary ? " is-active" : ""}`,
      text: this.showMoreFilters ? "收起筛选 ▴" : "更多筛选 ▾"
    });
    moreBtn.addEventListener("click", () => {
      this.showMoreFilters = !this.showMoreFilters;
      moreBtn.setText(this.showMoreFilters ? "收起筛选 ▴" : "更多筛选 ▾");
      moreBtn.toggleClass("is-active", this.showMoreFilters || hasSecondary);
      if (this.moreDrawerEl) this.moreDrawerEl.toggleClass("suiji-is-hidden", !this.showMoreFilters);
    });

    row2.createEl("button", { cls: "suiji-filter-clear", text: "清空" }).addEventListener("click", () => {
      this.filters = defaultFilters();
      this.sidebarYear = Number(today().slice(0, 4));
      this.sidebarScope = "month";
      this.sidebarMonth = today().slice(0, 7);
      this.sidebarAutoDefault = true;
      this.expandedGroups.clear();
      this.showMoreFilters = false;
      void this.render();
    });

    this.moreDrawerEl = root.createDiv({ cls: "suiji-more-filters" });
    this.moreDrawerEl.toggleClass("suiji-is-hidden", !this.showMoreFilters);
    createDropdown(this.moreDrawerEl, "成员", (panel) => this.renderSetPanel(panel, "members"), this.filters.members.size > 0);
    createDropdown(this.moreDrawerEl, "商家", (panel) => this.renderSetPanel(panel, "stores"), this.filters.stores.size > 0);
    createDropdown(this.moreDrawerEl, "项目", (panel) => this.renderSetPanel(panel, "projects"), this.filters.projects.size > 0);
    createDropdown(this.moreDrawerEl, "金额", (panel) => this.renderAmountPanel(panel), Boolean(this.filters.minAmount || this.filters.maxAmount));
    createDropdown(this.moreDrawerEl, "标签", (panel) => this.renderSetPanel(panel, "tags"), this.filters.tags.size > 0);

    this.activeFilterChips = root.createDiv({ cls: "suiji-filter-chips" });
    this.renderChips();
  }

  /** 批量操作条 */
  private renderBatchBar(): void {
    if (!this.batchHostEl) return;
    this.batchHostEl.empty();
    const bar = this.batchHostEl.createDiv({ cls: "suiji-batch-bar" });
    bar.createSpan({ cls: "suiji-batch-count", text: `已选 ${this.selectedIds.size} 笔` });

    const apply = async (mutate: (item: Transaction) => void, done: string): Promise<void> => {
      if (!this.selectedIds.size) { new Notice("请先勾选账目", 5000); return; }
      try {
        const count = await this.plugin.store.batchPatch(this.selectedIds, mutate);
        this.selectedIds.clear();
        this.plugin.store.invalidate();
        new Notice(`${done}，已修改 ${count} 笔`, 5000);
        await this.render();
      } catch (error) { new Notice(`批量修改失败：${errorMessageZh(error)}`, 8000); }
    };

    const categorySelect = bar.createEl("select");
    categorySelect.createEl("option", { text: "改分类：不修改", value: "" });
    for (const parent of [...this.plugin.settings.categories, ...this.plugin.settings.incomeCategories]) {
      categorySelect.createEl("option", { text: parent, value: parent });
    }
    const subSelect = bar.createEl("select");
    subSelect.createEl("option", { text: "二级：不修改", value: "" });
    categorySelect.addEventListener("change", () => {
      subSelect.empty();
      subSelect.createEl("option", { text: "二级：不修改", value: "" });
      const subs = this.plugin.settings.subcategories?.[`expense:${categorySelect.value}`] ?? this.plugin.settings.subcategories?.[`income:${categorySelect.value}`] ?? [];
      for (const sub of subs) subSelect.createEl("option", { text: sub, value: sub });
    });
    bar.createEl("button", { text: "应用分类" }).addEventListener("click", () => {
      if (!categorySelect.value) { new Notice("请先选择分类", 5000); return; }
      void apply((item) => {
        if (item.type === "转账" || item.type === "余额变更" || item.type === "债权变更") return;
        item.category = categorySelect.value;
        if (subSelect.value) item.subcategory = subSelect.value;
      }, "分类已更新");
    });

    const accountSelect = bar.createEl("select");
    accountSelect.createEl("option", { text: "改账户：不修改", value: "" });
    for (const account of this.plugin.settings.accounts) accountSelect.createEl("option", { text: account.name, value: account.name });
    bar.createEl("button", { text: "应用账户" }).addEventListener("click", () => {
      if (!accountSelect.value) { new Notice("请先选择账户", 5000); return; }
      void (async () => {
        if (!this.selectedIds.size) { new Notice("请先勾选账目", 5000); return; }
        try {
          const count = await this.plugin.store.batchChangeAccount(this.selectedIds, accountSelect.value);
          this.selectedIds.clear();
          this.plugin.store.invalidate();
          new Notice(`账户及币种汇率已更新，共 ${count} 笔`, 5000);
          await this.render();
        } catch (error) { new Notice(`批量改账户失败：${errorMessageZh(error)}`, 8000); }
      })();
    });

    const memberSelect = bar.createEl("select");
    memberSelect.createEl("option", { text: "改成员：不修改", value: "" });
    for (const m of this.plugin.settings.members) memberSelect.createEl("option", { text: m, value: m });
    bar.createEl("button", { text: "应用成员" }).addEventListener("click", () => {
      if (!memberSelect.value) return;
      void apply((item) => { item.member = memberSelect.value; }, "成员已更新");
    });

    bar.createEl("button", { cls: "mod-warning", text: "批量删除" }).addEventListener("click", () => {
      if (!this.selectedIds.size) { new Notice("请先勾选账目", 5000); return; }
      new ConfirmModal(this.plugin.app, `确认删除选中的 ${this.selectedIds.size} 笔账目？删除前将自动备份到 .backups 目录。`, async () => {
        try {
          const count = await this.plugin.store.batchRemove(this.selectedIds);
          this.selectedIds.clear();
          this.plugin.store.invalidate();
          new Notice(`已删除 ${count} 笔`, 5000);
          await this.render();
        } catch (error) { new Notice(`批量删除失败：${errorMessageZh(error)}`, 8000); }
      }).open();
    });

    bar.createEl("button", { text: "全选当前筛选" }).addEventListener("click", () => {
      for (const item of this.filtered()) this.selectedIds.add(item.id);
      this.renderList();
      this.renderBatchBar();
    });
    bar.createEl("button", { text: "清空选择" }).addEventListener("click", () => {
      this.selectedIds.clear();
      this.renderList();
      this.renderBatchBar();
    });
  }

  private refreshViewTabsActive(): void {
    this.viewTabsEl?.querySelectorAll("button").forEach((button) => {
      button.toggleClass("is-active", button.getAttribute("data-dimension") === this.filters.dimension);
    });
  }

  private renderChips(): void {
    if (!this.activeFilterChips) return;
    this.activeFilterChips.empty();
    const chip = (text: string, remove: () => void): void => {
      const el = this.activeFilterChips!.createSpan({ cls: "suiji-filter-chip", text });
      el.createSpan({ cls: "suiji-filter-chip-x", text: "✕" }).addEventListener("click", () => { remove(); this.resetPagination(); this.renderSidebar(); this.renderList(); this.renderChips(); });
    };
    if (this.filters.preset === "custom") chip(`${this.filters.from} ~ ${this.filters.to}`, () => { this.filters.preset = "all"; this.filters.from = "0000-01-01"; this.filters.to = "9999-12-31"; this.sidebarScope = "all"; this.sidebarAutoDefault = false; this.updateTimeButton(); });
    if (this.filters.scale !== "all") chip(`刻度:${this.scaleTitle()}`, () => { this.filters.scale = "all"; this.filters.from = "0000-01-01"; this.filters.to = "9999-12-31"; this.sidebarScope = "all"; this.sidebarAutoDefault = false; this.updateScaleButton(); });
    for (const type of this.filters.types) chip(`类型:${type}`, () => { this.filters.types.delete(type); });
    if (this.filters.category) chip(`分类:${this.filters.category}`, () => { this.filters.category = ""; this.filters.subcategory = ""; });
    if (this.filters.subcategory) chip(`二级:${this.filters.subcategory}`, () => { this.filters.subcategory = ""; });
    for (const value of this.filters.accounts) chip(`账户:${value}`, () => { this.filters.accounts.delete(value); });
    for (const value of this.filters.stores) chip(`商家:${value}`, () => { this.filters.stores.delete(value); });
    for (const value of this.filters.projects) chip(`项目:${value}`, () => { this.filters.projects.delete(value); });
    for (const value of this.filters.members) chip(`成员:${value}`, () => { this.filters.members.delete(value); });
    for (const value of this.filters.tags) chip(`标签:${value}`, () => { this.filters.tags.delete(value); });
    if (this.filters.minAmount || this.filters.maxAmount) chip(`金额:${this.filters.minAmount || "0"}~${this.filters.maxAmount || "∞"}`, () => { this.filters.minAmount = ""; this.filters.maxAmount = ""; });
    if (this.filters.keyword) chip(`搜索:${this.filters.keyword}`, () => { this.filters.keyword = ""; });
    if (this.filters.dimension !== "none") chip(`视图:${({ account: "按账户", category: "按分类", project: "按项目", store: "按商家", member: "按成员" } as Record<Dimension, string>)[this.filters.dimension]}`, () => { this.filters.dimension = "none"; this.refreshViewTabsActive(); });
  }

  private applyTimePreset(value: LedgerFilters["preset"], rerender = true): void {
    this.filters.preset = value;
    this.sidebarAutoDefault = false;
    if (this.filters.scale !== "all") { this.filters.scale = "all"; this.updateScaleButton(); }
    if (value === "today") {
      this.filters.from = this.filters.to = today();
      this.sidebarScope = "month";
      this.sidebarMonth = today().slice(0, 7);
    } else if (value === "this-week") {
      const [from, to] = this.engine.periodRange("this-week");
      this.filters.from = from; this.filters.to = to;
      this.sidebarScope = "month";
      this.sidebarMonth = to.slice(0, 7);
    } else if (value === "this-month") {
      const [from, to] = this.engine.periodRange("this-month");
      this.filters.from = from; this.filters.to = to;
      this.sidebarScope = "month";
      this.sidebarMonth = today().slice(0, 7);
    } else if (value === "this-year") {
      this.filters.from = `${today().slice(0, 4)}-01-01`; this.filters.to = today();
      this.sidebarScope = "year";
      this.sidebarYear = Number(today().slice(0, 4));
    } else if (value === "all") {
      this.filters.from = "0000-01-01"; this.filters.to = "9999-12-31";
      this.sidebarScope = "all";
    }
    if (rerender) {
      this.resetPagination(); this.renderSidebar(); this.renderList(); this.renderChips(); this.updateTimeButton();
    }
  }

  private renderTimePanel(panel: HTMLElement): void {
    panel.addClass("suiji-panel");
    const presets: Array<[LedgerFilters["preset"], string]> = [["today", "今天"], ["this-week", "本周"], ["this-month", "本月"], ["this-year", "本年"], ["all", "全部时间"], ["custom", "自定义范围"]];
    for (const [value, label] of presets) {
      const item = panel.createDiv({ cls: `suiji-panel-item${this.filters.preset === value ? " is-selected" : ""}`, text: label });
      item.addEventListener("click", () => {
        this.applyTimePreset(value, true);
        this.rerenderPanel(panel, (p) => this.renderTimePanel(p));
      });
    }
    if (this.filters.preset === "custom") {
      const range = panel.createDiv({ cls: "suiji-panel-range" });
      const from = range.createEl("input", { type: "date", value: this.filters.from === "0000-01-01" ? today() : this.filters.from });
      range.createSpan({ text: "~" });
      const to = range.createEl("input", { type: "date", value: this.filters.to === "9999-12-31" ? today() : this.filters.to });
      range.createEl("button", { cls: "mod-cta", text: "确定" }).addEventListener("click", () => {
        this.filters.from = from.value; this.filters.to = to.value;
        this.resetPagination(); this.renderList(); this.renderChips();
      });
    }
  }

  private updateTimeButton(): void {
    const presetLabel = {
      "today": "今天", "this-week": "本周", "this-month": "本月", "this-year": "本年", "all": "全部时间", "custom": "自定义"
    }[this.filters.preset] ?? "时间";
    setDropdownLabel(this.timeButtonEl, presetLabel, this.filters.preset !== "all");
  }

  // ================= 时间刻度 =================

  private scaleButtonText(): string {
    switch (this.filters.scale) {
      case "year": return `▦ 按年·${this.filters.scaleAnchor}`;
      case "month": return `▦ 按月·${this.filters.scaleAnchor.slice(0, 7)}`;
      case "week": {
        const [from, to] = this.scaleRange();
        return `▦ 按周·${from.slice(5).replace("-", "/")}~${to.slice(5).replace("-", "/")}`;
      }
      case "day": return `▦ 按日·${this.filters.scaleAnchor.slice(5).replace("-", "/")}`;
      default: return "▦ 时间刻度";
    }
  }

  private updateScaleButton(): void {
    setDropdownLabel(this.scaleButtonEl, this.scaleButtonText(), this.filters.scale !== "all");
  }

  private scaleTitle(): string {
    const anchor = this.filters.scaleAnchor;
    switch (this.filters.scale) {
      case "year": return `${anchor}年`;
      case "month": return `${anchor.slice(0, 4)}年${Number(anchor.slice(5, 7))}月`;
      case "week": {
        const [from, to] = this.scaleRange();
        return `${from.slice(0, 4)}年 第${this.weekIndexOf(from)}周（${from.slice(5).replace("-", "/")}~${to.slice(5).replace("-", "/")}）`;
      }
      case "day": return `${anchor} ${weekdayZh(anchor)}`;
      default: return "";
    }
  }

  private weekIndexOf(date: string): number {
    const day = new Date(`${date}T00:00:00`);
    const jan1 = new Date(`${date.slice(0, 4)}-01-01T00:00:00`);
    const firstMonday = new Date(jan1);
    firstMonday.setDate(jan1.getDate() + ((8 - jan1.getDay()) % 7));
    if (day < firstMonday) return 1;
    return Math.floor((day.getTime() - firstMonday.getTime()) / (7 * 86400000)) + 2;
  }

  private scaleRange(): [string, string] {
    const anchor = this.filters.scaleAnchor;
    switch (this.filters.scale) {
      case "year": return [`${anchor}-01-01`, `${anchor}-12-31`];
      case "month": {
        const year = Number(anchor.slice(0, 4));
        const month = Number(anchor.slice(5, 7));
        const last = new Date(year, month, 0).getDate();
        return [`${anchor}-01`, `${anchor}-${String(last).padStart(2, "0")}`];
      }
      case "week": {
        const day = new Date(`${anchor}T00:00:00`);
        const start = new Date(day);
        start.setDate(day.getDate() - ((day.getDay() + 6) % 7));
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        return [dateOf(start), dateOf(end)];
      }
      case "day": return [anchor, anchor];
      default: return [this.filters.from, this.filters.to];
    }
  }

  private shiftScale(delta: number): void {
    const anchor = this.filters.scaleAnchor;
    switch (this.filters.scale) {
      case "year": this.filters.scaleAnchor = String(Number(anchor) + delta); break;
      case "month": {
        const day = new Date(`${anchor}-01T00:00:00`);
        day.setMonth(day.getMonth() + delta);
        this.filters.scaleAnchor = dateOf(day).slice(0, 7);
        break;
      }
      case "week": {
        const day = new Date(`${anchor}T00:00:00`);
        day.setDate(day.getDate() + delta * 7);
        this.filters.scaleAnchor = dateOf(day);
        break;
      }
      case "day": {
        const day = new Date(`${anchor}T00:00:00`);
        day.setDate(day.getDate() + delta);
        this.filters.scaleAnchor = dateOf(day);
        break;
      }
      default: break;
    }
  }

  private applyScale(): void {
    const [from, to] = this.scaleRange();
    this.filters.from = from;
    this.filters.to = to;
    this.resetPagination();
    this.renderList();
    this.renderChips();
    this.updateScaleButton();
  }

  private renderScalePanel(panel: HTMLElement): void {
    panel.addClass("suiji-panel");
    const scales: Array<[TimeScale, string]> = [
      ["all", "不分组（瀑布式）"], ["year", "按年（月归类）"], ["month", "按月（日归类）"],
      ["week", "按周（日归类）"], ["day", "按日（单日明细）"]
    ];
    for (const [value, label] of scales) {
      const item = panel.createDiv({ cls: `suiji-panel-item${this.filters.scale === value ? " is-selected" : ""}`, text: label });
      item.addEventListener("click", () => {
        this.filters.scale = value;
        const now = today();
        if (value === "year") this.filters.scaleAnchor = now.slice(0, 4);
        else if (value === "month") this.filters.scaleAnchor = now.slice(0, 7);
        else if (value === "week" || value === "day") this.filters.scaleAnchor = now;
        if (value === "all") {
          this.filters.from = "0000-01-01";
          this.filters.to = "9999-12-31";
          this.filters.preset = "all";
          this.sidebarScope = "all";
          this.sidebarAutoDefault = false;
          this.renderSidebar();
          this.updateTimeButton();
          this.resetPagination(); this.renderList(); this.renderChips(); this.updateScaleButton();
        } else {
          this.applyScale();
        }
        this.rerenderPanel(panel, (p) => this.renderScalePanel(p));
      });
    }
    if (this.filters.scale !== "all") {
      panel.createDiv({ cls: "suiji-panel-section", text: "刻度导航" });
      const nav = panel.createDiv({ cls: "suiji-panel-nav" });
      const prev = nav.createEl("button", { text: "◀" });
      const next = nav.createEl("button", { text: "▶" });
      const title = nav.createDiv({ cls: "suiji-panel-nav-title", text: this.scaleTitle() });
      prev.addEventListener("click", () => { this.shiftScale(-1); this.applyScale(); title.setText(this.scaleTitle()); });
      next.addEventListener("click", () => { this.shiftScale(1); this.applyScale(); title.setText(this.scaleTitle()); });
      panel.createDiv({ cls: "suiji-panel-item", text: "回到今天" }).addEventListener("click", () => {
        const now = today();
        if (this.filters.scale === "year") this.filters.scaleAnchor = now.slice(0, 4);
        else if (this.filters.scale === "month") this.filters.scaleAnchor = now.slice(0, 7);
        else this.filters.scaleAnchor = now;
        this.applyScale();
        this.rerenderPanel(panel, (p) => this.renderScalePanel(p));
      });
    }
  }

  private renderTypesPanel(panel: HTMLElement): void {
    panel.addClasses(["suiji-panel", "suiji-panel-checks"]);
    const types = this.plugin.settings.typeOrder;
    panel.createDiv({ cls: "suiji-panel-item", text: this.filters.types.size === 0 ? "全部类型（已选）" : "全部类型" }).addEventListener("click", () => {
      this.filters.types.clear();
      this.resetPagination(); this.renderList(); this.renderChips();
      this.rerenderPanel(panel, (p) => this.renderTypesPanel(p));
    });
    for (const type of types) {
      const checked = this.filters.types.has(type);
      panel.createDiv({ cls: `suiji-panel-item${checked ? " is-selected" : ""}`, text: `${checked ? "☑" : "☐"} ${type}` }).addEventListener("click", () => {
        if (checked) this.filters.types.delete(type); else this.filters.types.add(type);
        this.resetPagination(); this.renderList(); this.renderChips();
        this.rerenderPanel(panel, (p) => this.renderTypesPanel(p));
      });
    }
  }

  private renderCategoryPanel(panel: HTMLElement): void {
    panel.addClasses(["suiji-panel", "suiji-panel-checks"]);
    panel.createDiv({ cls: "suiji-panel-item", text: this.filters.category ? "全部分类" : "全部分类（已选）" }).addEventListener("click", () => {
      this.filters.category = ""; this.filters.subcategory = "";
      this.resetPagination(); this.renderList(); this.renderChips();
      this.rerenderPanel(panel, (p) => this.renderCategoryPanel(p));
    });
    const section = (title: string, parents: string[], key: "expense" | "income"): void => {
      panel.createDiv({ cls: "suiji-panel-section", text: title });
      for (const parent of parents) {
        panel.createDiv({ cls: `suiji-panel-item${this.filters.category === parent ? " is-selected" : ""}`, text: parent }).addEventListener("click", () => {
          if (this.filters.category === parent) { this.filters.category = ""; this.filters.subcategory = ""; }
          else { this.filters.category = parent; this.filters.subcategory = ""; }
          this.resetPagination(); this.renderList(); this.renderChips();
          this.rerenderPanel(panel, (p) => this.renderCategoryPanel(p));
        });
      }
      if (this.filters.category && parents.includes(this.filters.category)) {
        const subs = this.plugin.settings.subcategories?.[`${key}:${this.filters.category}`] ?? [];
        if (subs.length) {
          panel.createDiv({ cls: "suiji-panel-section", text: `二级分类（${this.filters.category}）` });
          panel.createDiv({ cls: `suiji-panel-item${!this.filters.subcategory ? " is-selected" : ""}`, text: "全部二级分类" }).addEventListener("click", () => {
            this.filters.subcategory = "";
            this.resetPagination(); this.renderList(); this.renderChips();
            this.rerenderPanel(panel, (p) => this.renderCategoryPanel(p));
          });
          for (const sub of subs) {
            panel.createDiv({ cls: `suiji-panel-item${this.filters.subcategory === sub ? " is-selected" : ""}`, text: sub }).addEventListener("click", () => {
              this.filters.subcategory = sub;
              this.resetPagination(); this.renderList(); this.renderChips();
              this.rerenderPanel(panel, (p) => this.renderCategoryPanel(p));
            });
          }
        }
      }
    };
    section("支出分类", this.plugin.settings.categories, "expense");
    section("收入分类", this.plugin.settings.incomeCategories, "income");
  }

  private rerenderPanel(panel: HTMLElement, render: (panel: HTMLElement) => void): void {
    const cls = Array.from(panel.classList);
    panel.empty();
    render.call(this, panel);
    for (const name of cls) if (name !== "suiji-panel" && name !== "suiji-panel-checks") panel.addClass(name);
  }

  private renderSetPanel(panel: HTMLElement, key: "accounts" | "stores" | "projects" | "members" | "tags"): void {
    panel.addClasses(["suiji-panel", "suiji-panel-checks"]);
    const set = this.filters[key];
    const labels = { accounts: "账户", stores: "商家", projects: "项目", members: "成员", tags: "标签" };
    panel.createDiv({ cls: `suiji-panel-item${set.size === 0 ? " is-selected" : ""}`, text: `全部${labels[key]}` }).addEventListener("click", () => {
      set.clear();
      this.resetPagination(); this.renderList(); this.renderChips();
      this.rerenderPanel(panel, (p) => this.renderSetPanel(p, key));
    });
    if (key === "accounts") {
      for (const group of ACCOUNT_GROUPS) {
        const accounts = this.plugin.settings.accounts.filter((account) => (account.group ?? "现金账户") === group);
        if (!accounts.length) continue;
        panel.createDiv({ cls: "suiji-panel-section", text: group });
        for (const account of accounts) this.renderCheckItem(panel, account.name, set, "accounts");
      }
      return;
    }
    const values = key === "tags"
      ? [...new Set(this.all.flatMap((item) => item.tags))].sort()
      : this.plugin.settings[key].slice();
    for (const value of values) this.renderCheckItem(panel, value, set, key);
  }

  private renderCheckItem(panel: HTMLElement, value: string, set: Set<string>, key: "accounts" | "stores" | "projects" | "members" | "tags"): void {
    const checked = set.has(value);
    panel.createDiv({ cls: `suiji-panel-item${checked ? " is-selected" : ""}`, text: `${checked ? "☑" : "☐"} ${value}` }).addEventListener("click", () => {
      if (checked) set.delete(value); else set.add(value);
      this.resetPagination(); this.renderList(); this.renderChips();
      this.rerenderPanel(panel, (p) => this.renderSetPanel(p, key));
    });
  }

  private renderAmountPanel(panel: HTMLElement): void {
    panel.addClass("suiji-panel");
    const range = panel.createDiv({ cls: "suiji-panel-range" });
    const min = range.createEl("input", { type: "number", placeholder: "最小金额", value: this.filters.minAmount });
    range.createSpan({ text: "~" });
    const max = range.createEl("input", { type: "number", placeholder: "最大金额", value: this.filters.maxAmount });
    range.createEl("button", { cls: "mod-cta", text: "确定" }).addEventListener("click", () => {
      this.filters.minAmount = min.value; this.filters.maxAmount = max.value;
      this.resetPagination(); this.renderList(); this.renderChips();
    });
    range.createEl("button", { text: "清除" }).addEventListener("click", () => {
      this.filters.minAmount = ""; this.filters.maxAmount = "";
      this.resetPagination(); this.renderList(); this.renderChips();
    });
  }

  // ================= 列表渲染 =================

  private resetPagination(): void {
    this.shown = 200;
  }

  private filtered(): Transaction[] {
    const filters = this.filters;
    let from = filters.from;
    let to = filters.to;
    if (filters.scale !== "all") [from, to] = this.scaleRange();
    const kw = filters.keyword.toLowerCase();
    return this.all.filter((item) => {
      if (item.date < from || item.date > to) return false;
      if (filters.types.size > 0 && !filters.types.has(item.type)) return false;
      if (filters.category && item.category !== filters.category) return false;
      if (filters.subcategory && item.subcategory !== filters.subcategory) return false;
      if (filters.accounts.size > 0 && !filters.accounts.has(item.account) && !filters.accounts.has(item.targetAccount)) return false;
      if (filters.stores.size > 0 && !filters.stores.has(item.store)) return false;
      if (filters.projects.size > 0 && !filters.projects.has(item.project)) return false;
      if (filters.members.size > 0 && !filters.members.has(item.member)) return false;
      if (filters.tags.size > 0 && !item.tags.some((tag) => filters.tags.has(tag))) return false;
      if (filters.minAmount && Math.abs(item.amount) < Number(filters.minAmount)) return false;
      if (filters.maxAmount && Math.abs(item.amount) > Number(filters.maxAmount)) return false;
      if (kw) {
        const haystack = [item.title, item.note, item.category, item.subcategory, item.account, item.targetAccount, item.member, item.store, item.project, ...item.tags].join(" ");
        if (!haystack.toLowerCase().includes(kw)) return false;
      }
      return true;
    });
  }

  private renderList(): void {
    if (!this.listEl) return;
    this.observer?.disconnect();
    this.observer = null;
    this.listEl.empty();
    const items = this.filtered().sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    const hiddenCount = this.filters.dimension !== "none"
      ? (this.plugin.settings.hiddenDimensionItems?.[this.filters.dimension]?.length ?? 0)
      : 0;
    this.renderSummary(items, hiddenCount);

    if (!items.length) {
      if (this.filters.dimension === "none" && this.filters.scale !== "all") {
        emptyState(this.listEl, "该时间刻度内没有账目");
        this.renderScaleStats([]);
        this.renderScaleTitlebar();
        const top = this.listEl.querySelector(".suiji-scale-titlebar");
        if (top) this.listEl.prepend(top);
      } else {
        emptyState(this.listEl, "本月/当前筛选暂无账目（可点击左侧「全部时间」或切换月份）");
      }
      return;
    }

    if (this.filters.dimension !== "none") {
      this.renderDimensionGroups(items);
      return;
    }

    const isScale = this.filters.scale !== "all";
    const visible = isScale ? items : items.slice(0, this.shown);
    if (isScale) {
      this.renderScaleGroups(visible);
    } else if (this.sidebarScope === "month" && !this.filters.keyword && this.filters.from.slice(0, 7) === this.filters.to.slice(0, 7)) {
      const mKey = this.filters.from.slice(0, 7);
      const banner = this.listEl.createDiv({ cls: "suiji-month-banner" });
      banner.createSpan({ cls: "suiji-month-banner-title", text: `${Number(mKey.slice(5, 7))}月 · ${mKey.slice(0, 4)}年` });
      banner.createSpan({ cls: "suiji-muted", text: `${this.filters.from} ~ ${this.filters.to} · 共 ${items.length} 笔` });
      this.renderDayGroups(visible);
    } else {
      this.renderMonthGroups(visible);
    }

    if (!isScale && items.length > this.shown) {
      const sentinel = this.listEl.createDiv({ cls: "suiji-load-more suiji-load-sentinel" });
      sentinel.createSpan({ text: `继续向下滚动加载更多（已显示 ${this.shown} / ${items.length} 笔）` });
      sentinel.createEl("button", { text: "手动加载下一页" }).addEventListener("click", () => {
        this.shown += 200;
        this.renderList();
      });
      if (typeof IntersectionObserver !== "undefined") {
        this.observer = new IntersectionObserver((entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            this.shown += 200;
            this.renderList();
          }
        }, { root: null, rootMargin: "800px" });
        this.observer.observe(sentinel);
      }
    } else if (items.length > 200 && !isScale) {
      this.listEl.createDiv({ cls: "suiji-list-end", text: `— 已显示全部 ${items.length} 笔 —` });
    }
  }

  private renderSummary(items: Transaction[], hiddenDimCount = 0): void {
    if (!this.summaryEl) return;
    this.summaryEl.empty();
    const s = this.engine.summarizeItems(items);
    const m = this.masked;

    const kpi = (label: string, value: string, cls = "", tone = "", sub = ""): void => {
      const cell = this.summaryEl!.createDiv({ cls: `suiji-micro-kpi${tone ? ` ${tone}` : ""}` });
      cell.createDiv({ cls: "suiji-micro-label", text: label });
      cell.createDiv({ cls: `suiji-micro-val ${cls}`.trim(), text: value });
      if (sub) cell.createDiv({ cls: "suiji-micro-sub", text: sub });
    };

    kpi("筛选笔数", `${s.count} 笔`, "", "is-tone-neutral", hiddenDimCount > 0 ? `列表已隐藏 ${hiddenDimCount} 项（含完整口径）` : "");
    kpi("期间收入", `+${fmtMoneyMasked(s.income, m)}`, "suiji-positive", "is-tone-income");
    kpi("期间支出", `-${fmtMoneyMasked(s.expense, m)}`, "suiji-negative", "is-tone-expense");
    kpi("净结余", m ? "****" : `${s.balance >= 0 ? "+" : ""}${fmtMoney(s.balance)}`, s.balance >= 0 ? "suiji-positive" : "suiji-negative", "is-tone-balance");
  }

  private dayGroups(items: Transaction[]): Array<{ date: string; items: Transaction[]; income: number; expense: number }> {
    const map = new Map<string, Transaction[]>();
    for (const item of items) {
      const group = map.get(item.date) ?? [];
      group.push(item);
      map.set(item.date, group);
    }
    return [...map.entries()].map(([date, list]) => {
      const s = this.engine.summarizeItems(list);
      return { date, items: list, income: s.income, expense: s.expense };
    });
  }

  private renderDayGroups(items: Transaction[]): void {
    const m = this.masked;
    for (const group of this.dayGroups(items)) {
      const day = this.listEl!.createDiv({ cls: "suiji-day" });
      const header = day.createDiv({ cls: "suiji-day-header" });
      const parts = group.date.split("-");
      header.createDiv({ cls: "suiji-day-date" }).append(
        createSpan({ cls: "suiji-day-day", text: String(Number(parts[2])) }),
        createSpan({ cls: "suiji-day-month", text: `${Number(parts[1])}月` }),
        createSpan({ cls: "suiji-day-weekday", text: weekdayZh(group.date) })
      );
      const stats = header.createDiv({ cls: "suiji-day-stats" });
      if (group.income > 0) {
        stats.createSpan({ text: "收 " });
        stats.createSpan({ cls: "suiji-positive", text: `+${fmtMoneyMasked(group.income, m)}` });
      }
      if (group.expense > 0) {
        stats.createSpan({ text: group.income > 0 ? " 支 " : "支 " });
        stats.createSpan({ cls: "suiji-negative", text: `-${fmtMoneyMasked(group.expense, m)}` });
      }
      if (group.income === 0 && group.expense === 0) {
        stats.createSpan({ text: `${group.items.length} 笔` });
      }
      for (const item of group.items) this.renderRow(day, item);
    }
  }

  // ================= 时间刻度视图 =================

  private renderScaleTitlebar(): void {
    const titlebar = this.listEl!.createDiv({ cls: "suiji-scale-titlebar" });
    titlebar.createEl("button", { text: "◀", attr: { "aria-label": "上一个刻度" } }).addEventListener("click", () => { this.shiftScale(-1); this.applyScale(); });
    titlebar.createDiv({ cls: "suiji-scale-title", text: this.scaleTitle() });
    titlebar.createEl("button", { text: "▶", attr: { "aria-label": "下一个刻度" } }).addEventListener("click", () => { this.shiftScale(1); this.applyScale(); });
  }

  private renderScaleStats(items: Transaction[]): void {
    const s = this.engine.summarizeItems(items);
    const m = this.masked;
    const card = this.listEl!.createDiv({ cls: "suiji-scale-stats" });
    card.createDiv({ cls: "suiji-scale-stats-title", text: this.scaleTitle() });
    const main = card.createDiv({ cls: "suiji-scale-stats-main" });
    const row1 = main.createDiv({ cls: "suiji-scale-stats-balance" });
    row1.createSpan({ cls: "suiji-scale-stats-num", text: fmtMoneyMasked(s.balance, m) });
    row1.createSpan({ cls: "suiji-scale-stats-label", text: "结余" });
    const row2 = main.createDiv({ cls: "suiji-scale-stats-io" });
    row2.createSpan({ cls: "suiji-scale-stats-income", text: `收入 ${fmtMoneyMasked(s.income, m)}` });
    row2.createSpan({ cls: "suiji-scale-stats-expense", text: `支出 ${fmtMoneyMasked(s.expense, m)}` });
  }

  private renderScaleGroups(items: Transaction[]): void {
    if (!this.listEl) return;
    this.renderScaleTitlebar();
    this.renderScaleStats(items);
    if (this.filters.scale === "year") this.renderMonthGroups(items);
    else if (this.filters.scale === "day") {
      const day = this.listEl.createDiv({ cls: "suiji-day" });
      for (const item of items) this.renderRow(day, item);
    } else {
      this.renderDayGroups(items);
    }
  }

  private renderMonthGroups(items: Transaction[]): void {
    const m = this.masked;
    const map = new Map<string, Transaction[]>();
    for (const item of items) {
      const month = item.date.slice(0, 7);
      const list = map.get(month) ?? [];
      list.push(item);
      map.set(month, list);
    }
    for (const [month, list] of [...map.entries()].sort().reverse()) {
      const s = this.engine.summarizeItems(list);
      const section = this.listEl!.createDiv({ cls: "suiji-month-group is-expanded" });
      const header = section.createDiv({ cls: "suiji-month-group-header is-collapsible" });
      const left = header.createDiv({ cls: "suiji-dimension-left" });
      const chevron = left.createSpan({ cls: "suiji-dim-chevron", text: "▾" });
      left.createSpan({ cls: "suiji-month-group-title", text: `${Number(month.slice(5, 7))}月 · ${month.slice(0, 4)}年` });
      left.createSpan({ cls: "suiji-dimension-count", text: `${list.length} 笔` });
      const stats = header.createDiv({ cls: "suiji-month-group-stats" });
      stats.createSpan({ text: "收入 " }).createSpan({ cls: "suiji-positive", text: `+${fmtMoneyMasked(s.income, m)}` });
      stats.createSpan({ text: " 支出 " }).createSpan({ cls: "suiji-negative", text: `-${fmtMoneyMasked(s.expense, m)}` });
      stats.createSpan({ cls: "suiji-month-group-balance", text: ` 结余 ${m ? "****" : `${s.balance >= 0 ? "+" : ""}${fmtMoney(s.balance)}`}` });

      const body = section.createDiv();
      for (const item of list) this.renderRow(body, item, false, `${Number(item.date.slice(8, 10))} ${weekdayZh(item.date)}`);
      header.addEventListener("click", () => {
        const willHide = !body.hasClass("suiji-is-hidden");
        body.toggleClass("suiji-is-hidden", willHide);
        chevron.setText(willHide ? "▸" : "▾");
        section.toggleClass("is-collapsed", willHide);
        section.toggleClass("is-expanded", !willHide);
      });
    }
  }

  // ================= 多维分组（按账户双边归属转账 + 账户余额展示） =================

  private dimensionGroups(items: Transaction[]): Array<{ key: string; entries: Array<{ item: Transaction; role?: "out" | "in" }> }> {
    const map = new Map<string, Array<{ item: Transaction; role?: "out" | "in" }>>();
    const push = (k: string, item: Transaction, role?: "out" | "in"): void => {
      const list = map.get(k) ?? [];
      list.push({ item, role });
      map.set(k, list);
    };

    for (const item of items) {
      if (this.filters.dimension === "account") {
        if (item.type === "转账") {
          const accKey = item.account || "未指定账户";
          if (!this.filters.accounts.size || this.filters.accounts.has(accKey)) push(accKey, item, "out");
          if (item.targetAccount && (!this.filters.accounts.size || this.filters.accounts.has(item.targetAccount))) {
            push(item.targetAccount, item, "in");
          }
        } else {
          push(item.account || "未指定账户", item);
        }
        continue;
      }

      let key = "";
      switch (this.filters.dimension) {
        case "category": key = item.type === "转账" || item.type === "余额变更" || item.type === "债权变更" ? item.type : (item.category || "未分类"); break;
        case "project": key = item.project || "未指定项目"; break;
        case "store": key = item.store || "未指定商家"; break;
        case "member": key = item.member || "未指定成员"; break;
        default: break;
      }
      push(key, item);
    }

    return [...map.entries()].map(([key, entries]) => ({ key, entries })).sort((a, b) => {
      const amountOf = (list: Array<{ item: Transaction }>): number => list.reduce((sum, e) => sum + Math.abs(e.item.amount), 0);
      return amountOf(b.entries) - amountOf(a.entries);
    });
  }

  private renderDimensionGroups(items: Transaction[]): void {
    const m = this.masked;
    const dim = this.filters.dimension as LedgerDimensionKey;
    const isAccountDim = dim === "account";
    const accBalances = isAccountDim ? this.engine.accountBalancesAt(today()) : null;
    const allGroups = this.dimensionGroups(items);
    const hiddenMap = this.plugin.settings.hiddenDimensionItems ?? (this.plugin.settings.hiddenDimensionItems = {});
    const hiddenKeys = new Set(hiddenMap[dim] ?? []);
    const hideZero = isAccountDim && Boolean(this.plugin.settings.hideZeroAccountsInLedger);

    const persistHideConfig = async (): Promise<void> => {
      await this.plugin.saveSettingsQuietly();
      await this.plugin.flushLedgerConfig();
    };

    const visibleGroups = allGroups.filter((g) => {
      if (hiddenKeys.has(g.key)) return false;
      if (hideZero) {
        const bal = accBalances?.get(g.key)?.native ?? 0;
        if (Math.abs(bal) < 0.005) return false;
      }
      return true;
    });

    // 顶部控制条：全部展开/折叠 + 隐藏零余额 + 已隐藏项管理
    const toolbar = this.listEl!.createDiv({ cls: "suiji-dim-toolbar" });
    toolbar.createSpan({ cls: "suiji-muted", text: `显示 ${visibleGroups.length} 个分组（默认折叠）` });
    const actions = toolbar.createDiv({ cls: "suiji-dim-toolbar-actions" });

    actions.createEl("button", { cls: "suiji-btn-pill", text: "全部展开" }).addEventListener("click", () => {
      for (const g of visibleGroups) this.expandedGroups.add(g.key);
      this.renderList();
    });
    actions.createEl("button", { cls: "suiji-btn-pill", text: "全部折叠" }).addEventListener("click", () => {
      this.expandedGroups.clear();
      this.renderList();
    });

    if (isAccountDim) {
      const zeroBtn = actions.createEl("button", {
        cls: `suiji-btn-pill${hideZero ? " is-active" : ""}`,
        text: hideZero ? "✓ 已隐零余额" : "隐藏零余额"
      });
      zeroBtn.addEventListener("click", () => {
        this.plugin.settings.hideZeroAccountsInLedger = !hideZero;
        this.renderList();
        void persistHideConfig();
      });
    }

    if (hiddenKeys.size > 0) {
      createDropdown(actions, `已隐藏 ${hiddenKeys.size} 项`, (panel) => {
        panel.addClass("suiji-panel");
        panel.createDiv({ cls: "suiji-panel-item is-selected", text: "↺ 一键恢复全部隐藏项" }).addEventListener("click", () => {
          hiddenMap[dim] = [];
          this.renderList();
          void persistHideConfig();
        });
        panel.createDiv({ cls: "suiji-panel-section", text: "点击单项恢复显示" });
        for (const key of [...hiddenKeys]) {
          panel.createDiv({ cls: "suiji-panel-item", text: `＋ 恢复「${key}」` }).addEventListener("click", () => {
            hiddenMap[dim] = (hiddenMap[dim] ?? []).filter((x) => x !== key);
            this.renderList();
            void persistHideConfig();
          });
        }
      }, true);
    }

    if (!visibleGroups.length) {
      emptyState(this.listEl!, "当前所有分组均已隐藏，可在上方「已隐藏」或「隐藏零余额」中恢复");
      return;
    }

    for (const group of visibleGroups) {
      const expanded = this.expandedGroups.has(group.key);
      const section = this.listEl!.createDiv({ cls: `suiji-dimension${expanded ? " is-expanded" : " is-collapsed"}` });
      const header = section.createDiv({ cls: "suiji-dimension-header is-collapsible" });
      const left = header.createDiv({ cls: "suiji-dimension-left" });
      const chevron = left.createSpan({ cls: "suiji-dim-chevron", text: expanded ? "▾" : "▸" });
      left.createSpan({ cls: "suiji-dimension-name", text: group.key });
      left.createSpan({ cls: "suiji-dimension-count", text: `${group.entries.length} 笔` });
      const stats = header.createDiv({ cls: "suiji-dimension-stats" });

      if (isAccountDim) {
        let inflow = 0;
        let outflow = 0;
        for (const { item, role } of group.entries) {
          const eff = this.plugin.store.typeEffect(item.type);
          if (item.type === "转账") {
            if (role === "out") outflow += Math.abs(item.amount);
            else if (role === "in") {
              const inCur = item.targetAccount ? this.engine.accountCurrency(item.targetAccount) : this.engine.baseCurrency;
              inflow += roundMoney(this.engine.transferInNative(item) * this.engine.rateOf(inCur));
            }
          } else if (item.type === "余额变更" || item.type === "债权变更") {
            if (item.amount >= 0) inflow += item.amount;
            else outflow += Math.abs(item.amount);
          } else if (eff === "positive") inflow += item.amount;
          else if (eff === "negative") outflow += item.amount;
        }
        const balInfo = accBalances?.get(group.key);
        if (balInfo) {
          stats.createSpan({ text: `当前余额 ${m ? "****" : `${fmtMoney(balInfo.native)} ${balInfo.currency}`}` });
        }
        stats.createSpan({ cls: "suiji-positive", text: `流入 +${fmtMoneyMasked(roundMoney(inflow), m)}` });
        stats.createSpan({ cls: "suiji-negative", text: `流出 -${fmtMoneyMasked(roundMoney(outflow), m)}` });
      } else {
        const s = this.engine.summarizeItems(group.entries.map((e) => e.item));
        stats.createSpan({ cls: "suiji-positive", text: `收 +${fmtMoneyMasked(s.income, m)}` });
        stats.createSpan({ cls: "suiji-negative", text: `支 -${fmtMoneyMasked(s.expense, m)}` });
        stats.createSpan({ text: `净 ${m ? "****" : `${s.balance >= 0 ? "+" : ""}${fmtMoney(s.balance)}`}` });
      }

      const hideBtn = stats.createEl("button", {
        cls: "suiji-dim-hide-btn",
        text: "隐藏",
        attr: { type: "button", title: `隐藏「${group.key}」（仅从视图隐藏，顶部总计不变）` }
      });
      hideBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        const curList = hiddenMap[dim] ?? [];
        if (!curList.includes(group.key)) hiddenMap[dim] = [...curList, group.key];
        this.expandedGroups.delete(group.key);
        this.renderList();
        void persistHideConfig();
      });

      const body = section.createDiv({ cls: "suiji-dimension-body" });
      let populated = false;
      const populateBody = (): void => {
        if (populated) return;
        populated = true;
        const limit = 40;
        for (const entry of group.entries.slice(0, limit)) {
          this.renderRow(body, entry.item, true, undefined, entry.role);
        }
        if (group.entries.length > limit) {
          const more = body.createDiv({ cls: "suiji-load-more" });
          const moreBtn = more.createEl("button", { text: `展开其余 ${group.entries.length - limit} 笔` });
          moreBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            more.remove();
            for (const entry of group.entries.slice(limit)) this.renderRow(body, entry.item, true, undefined, entry.role);
          });
        }
      };

      if (expanded) {
        populateBody();
      } else {
        body.addClass("suiji-is-hidden");
      }

      header.addEventListener("click", () => {
        const willOpen = body.hasClass("suiji-is-hidden");
        if (willOpen) {
          this.expandedGroups.add(group.key);
          populateBody();
          body.removeClass("suiji-is-hidden");
          chevron.setText("▾");
          section.removeClass("is-collapsed");
          section.addClass("is-expanded");
        } else {
          this.expandedGroups.delete(group.key);
          body.addClass("suiji-is-hidden");
          chevron.setText("▸");
          section.removeClass("is-expanded");
          section.addClass("is-collapsed");
        }
      });
    }
  }

  // ================= 流水行渲染 =================

  private renderRow(parent: HTMLElement, item: Transaction, compact = false, dayBadge?: string, accountRole?: "out" | "in"): void {
    const effect = this.plugin.store.typeEffect(item.type);
    const toneCls = item.type === "转账" || item.type === "余额变更" || item.type === "债权变更"
      ? "is-transfer"
      : effect === "positive"
        ? "is-income"
        : "is-expense";
    const row = parent.createDiv({ cls: `suiji-row ${toneCls}${compact ? " is-compact" : ""}` });
    row.setAttribute("data-id", item.id);
    const kw = this.filters.keyword;
    const m = this.masked;

    if (dayBadge) {
      const parts = dayBadge.split(" ");
      const dateBlock = row.createDiv({ cls: "suiji-row-dateblock" });
      dateBlock.createDiv({ cls: "suiji-row-dateblock-num", text: parts[0] });
      dateBlock.createDiv({ cls: "suiji-row-dateblock-weekday", text: parts[1] ?? "" });
    }
    if (this.batchMode) {
      const check = row.createDiv({ cls: "suiji-row-check" });
      const input = check.createEl("input", { type: "checkbox" });
      input.checked = this.selectedIds.has(item.id);
      input.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("change", () => {
        if (input.checked) this.selectedIds.add(item.id);
        else this.selectedIds.delete(item.id);
        this.batchHostEl?.querySelector(".suiji-batch-count")?.setText(`已选 ${this.selectedIds.size} 笔`);
      });
    }

    const icon = row.createDiv({ cls: "suiji-row-icon" });
    icon.style.setProperty("--cat-color", categoryColor(item));
    icon.append(categoryIcon(item));

    const main = row.createDiv({ cls: "suiji-row-main" });
    const titleRow = main.createDiv({ cls: "suiji-row-title" });

    // 仅特殊类型（借贷/调整）保留小徽标，普通收支与转账直接用图标+语义色，版面更干净
    const isSpecialType = !["支出", "收入", "转账"].includes(item.type);
    if (isSpecialType) {
      const badge = typeBadge(item.type);
      titleRow.createSpan({ cls: `suiji-type-badge ${badge.cls}`, text: badge.text });
    }

    let primaryTitle = item.subcategory || item.category || item.type;
    if (item.type === "转账") {
      primaryTitle = `${item.account || "?"} → ${item.targetAccount || "?"}`;
    } else if (item.type === "余额变更" || item.type === "债权变更") {
      primaryTitle = `${item.account || ""} · ${item.type}`;
    }

    const catEl = titleRow.createSpan({ cls: "suiji-row-category" });
    appendHighlightedText(catEl, primaryTitle, kw);

    const rawDesc = item.note === "无" ? "" : (item.note || "").trim();
    if (rawDesc && rawDesc !== "转账" && rawDesc !== "余额变更") {
      const noteEl = titleRow.createSpan({ cls: "suiji-row-note" });
      appendHighlightedText(noteEl, rawDesc, kw);
    }

    const subRow = main.createDiv({ cls: "suiji-row-sub" });
    const pills: string[] = [];
    if (compact) pills.push(item.date);
    if (item.type !== "转账" && item.type !== "余额变更" && item.type !== "债权变更" && item.account) {
      pills.push(item.account);
    }
    if (item.type === "转账" && accountRole) {
      pills.push(accountRole === "in" ? "转入本账户" : "从本账户转出");
    }
    if (item.member) pills.push(item.member);
    if (item.store) pills.push(item.store);
    if (item.project) pills.push(item.project);
    for (const p of pills) {
      const pill = subRow.createSpan({ cls: "suiji-meta-pill" });
      appendHighlightedText(pill, p, kw);
    }
    for (const tag of item.tags) {
      const tagPill = subRow.createSpan({ cls: "suiji-meta-pill is-tag" });
      appendHighlightedText(tagPill, `#${tag}`, kw);
    }
    if (item.attachments.length) {
      subRow.createSpan({ cls: "suiji-meta-pill", text: `📎${item.attachments.length}` });
    }
    if (!compact && item.time) {
      subRow.createSpan({ cls: "suiji-meta-time", text: item.time });
    }

    // 金额区：人民币主显 + 明确正负号 + 外币原币/双金额次行
    const amtWrap = row.createDiv({ cls: "suiji-row-amount-wrap" });
    let amountCls = effect === "positive" ? "suiji-positive" : effect === "negative" ? "suiji-negative" : "";
    let displayAmt = item.amount;
    let prefix = "";
    if (item.type === "转账" && accountRole === "in") {
      const inCur = item.targetAccount ? this.engine.accountCurrency(item.targetAccount) : this.engine.baseCurrency;
      displayAmt = roundMoney(this.engine.transferInNative(item) * this.engine.rateOf(inCur));
      prefix = "+";
      amountCls = "suiji-positive";
    } else if (item.type === "转账" && accountRole === "out") {
      prefix = "-";
      amountCls = "suiji-negative";
    } else if (effect === "positive") {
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
      text: m ? "****" : `${prefix}${fmtMoney(Math.abs(displayAmt))}`
    });

    const baseCur = this.plugin.settings.finance.baseCurrency || "CNY";
    const cur = item.currency || baseCur;
    const native = this.engine.nativeAmount(item);
    if (!m) {
      if (item.type === "转账" && item.targetAccount) {
        const inCur = this.engine.accountCurrency(item.targetAccount);
        if (cur !== baseCur || inCur !== cur) {
          const inNative = this.engine.transferInNative(item);
          amtWrap.createDiv({
            cls: "suiji-row-amount-sub",
            text: `${fmtMoney(native)} ${cur} → ${fmtMoney(inNative)} ${inCur}`
          });
        }
      } else if (cur !== baseCur) {
        amtWrap.createDiv({
          cls: "suiji-row-amount-sub",
          text: `${fmtMoney(native)} ${cur} · @${item.rate ?? 1}`
        });
      }
    }

    row.addEventListener("click", () => this.plugin.openMobileEntry(false, item));
  }

  private async exportFiltered(): Promise<void> {
    const ids = this.filtered().map((item) => item.id);
    if (!ids.length) { this.plugin.notice("当前筛选没有账目"); return; }
    try {
      const file = await this.plugin.store.exportCsv({ ids });
      this.plugin.notice(`已导出 ${ids.length} 笔：${file.path}`);
    } catch (error) { this.plugin.notice(errorMessageZh(error)); }
  }
}

function createSpan(options: { cls: string; text: string }): HTMLElement {
  return createEl("span", { cls: options.cls, text: options.text });
}
