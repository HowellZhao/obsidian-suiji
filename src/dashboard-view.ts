// Suiji 主视图：流水 / 概览 / 报表 / 日历 四页签容器 + 跨视图下钻
import { App, ItemView, Menu, Platform, setIcon, type WorkspaceLeaf } from "obsidian";
import type BookkeepingPlugin from "./main";
import { LedgerListComponent, type LedgerViewState } from "./views-ledger";
import { OverviewComponent } from "./views-overview";
import { ReportsComponent, type ReportsViewState } from "./views-reports";
import { CalendarComponent, type CalendarViewState } from "./views-calendar";
import { ManageModal } from "./views-manage";
import { dueOccurrences, nextOccurrence } from "./finance";
import { errorMessageZh, today } from "./utils";

export const DASHBOARD_VIEW_TYPE = "bookkeeping-dashboard";

export type SuijiTab = "ledger" | "overview" | "reports" | "calendar";

export interface LedgerDrillFilter {
  dimension?: "none" | "account" | "category" | "project" | "store" | "member";
  category?: string;
  subcategory?: string;
  account?: string;
  project?: string;
  store?: string;
  member?: string;
  from?: string;
  to?: string;
  preset?: "today" | "this-week" | "this-month" | "this-year" | "all" | "custom";
}

export class DashboardView extends ItemView {
  private tab: SuijiTab = "ledger";
  private pendingDrill: LedgerDrillFilter | null = null;
  private resizeObs: ResizeObserver | null = null;
  private activeLedgerComponent: LedgerListComponent | null = null;
  private activeReportsComponent: ReportsComponent | null = null;
  private activeCalendarComponent: CalendarComponent | null = null;
  private ledgerState: LedgerViewState | null = null;
  private reportsState: ReportsViewState | null = null;
  private calendarState: CalendarViewState | null = null;
  private lastLedgerId = "";

  constructor(leaf: WorkspaceLeaf, private readonly plugin: BookkeepingPlugin) {
    super(leaf);
  }

  /** 无头自检用：跳过 ItemView 构造器的 real WorkspaceLeaf 检查，直接绑定内容容器 */
  static createHeadless(app: App, plugin: BookkeepingPlugin, contentEl: HTMLElement): DashboardView {
    const inst = Object.create(DashboardView.prototype) as DashboardView;
    const defaultTab: SuijiTab = "ledger";
    Object.assign(inst, {
      app, plugin, contentEl, tab: defaultTab, pendingDrill: null,
      activeLedgerComponent: null, activeReportsComponent: null, activeCalendarComponent: null,
      ledgerState: null, reportsState: null, calendarState: null, lastLedgerId: ""
    });
    return inst;
  }

  async switchTabAsync(tab: SuijiTab): Promise<void> {
    this.snapshotActiveState();
    this.tab = tab;
    await this.render(false);
  }

  getViewType(): string {
    return DASHBOARD_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "随记";
  }

  getIcon(): string {
    return "wallet";
  }

  private snapshotActiveState(): void {
    if (this.activeLedgerComponent) this.ledgerState = this.activeLedgerComponent.exportState();
    if (this.activeReportsComponent) this.reportsState = this.activeReportsComponent.exportState();
    if (this.activeCalendarComponent) this.calendarState = this.activeCalendarComponent.exportState();
  }

  private cleanupComponents(): void {
    this.activeLedgerComponent?.destroy();
    this.activeLedgerComponent = null;
    this.activeReportsComponent = null;
    this.activeCalendarComponent = null;
  }

  async onOpen(): Promise<void> {
    await this.render(false);
  }

  async onClose(): Promise<void> {
    this.snapshotActiveState();
    this.cleanupComponents();
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.contentEl.empty();
  }

  async refresh(): Promise<void> {
    await this.render(true);
  }

  showTab(tab: SuijiTab): void {
    this.snapshotActiveState();
    this.tab = tab;
    void this.render(false);
  }

  async drillToLedger(filter: LedgerDrillFilter): Promise<void> {
    this.snapshotActiveState();
    this.pendingDrill = filter;
    this.tab = "ledger";
    await this.render(false);
  }

  private async render(preserveScroll = false): Promise<void> {
    this.snapshotActiveState();
    this.cleanupComponents();
    this.resizeObs?.disconnect();
    this.resizeObs = null;

    const currentLedgerId = this.plugin.settings.activeLedgerId || "";
    if (this.lastLedgerId && currentLedgerId && this.lastLedgerId !== currentLedgerId) {
      this.ledgerState = null;
      this.reportsState = null;
      this.calendarState = null;
    }
    this.lastLedgerId = currentLedgerId;

    const content = this.contentEl;
    const prevBody = preserveScroll ? content.querySelector<HTMLElement>(".suiji-dash-body") : null;
    const savedScrollTop = prevBody ? prevBody.scrollTop : 0;
    content.empty();
    content.addClass("suiji-dashboard");
    this.plugin.applySemanticColors(content);

    const syncWidth = (): void => {
      const w = content.clientWidth || (typeof content.getBoundingClientRect === "function" ? content.getBoundingClientRect().width : 0) || 1180;
      content.toggleClass("suiji-w-820", w <= 820);
      content.toggleClass("suiji-w-640", w <= 640);
    };
    syncWidth();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObs = new ResizeObserver(() => syncWidth());
      this.resizeObs.observe(content);
    }

    const header = content.createDiv({ cls: "suiji-dash-header" });
    if (Platform?.isMobile) {
      content.addClass("suiji-is-mobile");
      const applySafeTop = (): void => {
        if (typeof header.getBoundingClientRect !== "function" || typeof getComputedStyle !== "function") return;
        const headerTop = header.getBoundingClientRect().top;
        if (headerTop < 32) {
          const bodyStyle = typeof document !== "undefined" && document.body ? getComputedStyle(document.body) : null;
          const rootStyle = typeof document !== "undefined" && document.documentElement ? getComputedStyle(document.documentElement) : null;
          const rawInset = parseFloat(bodyStyle?.getPropertyValue("--safe-area-inset-top") || "")
            || parseFloat(rootStyle?.getPropertyValue("--safe-area-inset-top") || "")
            || 0;
          const safeTop = Math.max(44, Math.ceil(rawInset) + 10);
          const currentPad = parseFloat(getComputedStyle(header).paddingTop) || 0;
          if (currentPad < safeTop) header.style.paddingTop = `${safeTop}px`;
        }
      };
      applySafeTop();
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(applySafeTop);
      }
    }
    const brand = header.createDiv({ cls: "suiji-dash-brand" });
    brand.createDiv({ cls: "suiji-dash-logo", text: "Suiji" });

    const ledgerBtn = brand.createEl("button", {
      cls: "suiji-dash-book-btn",
      text: `${this.plugin.activeLedger()?.name ?? "主账本"} ▾`
    });
    ledgerBtn.addEventListener("click", (event) => {
      if (this.plugin.settings.ledgers.length <= 1) {
        this.plugin.openSwitchLedger();
        return;
      }
      const menu = new Menu();
      for (const ledger of this.plugin.settings.ledgers) {
        menu.addItem((item) =>
          item
            .setTitle(`${ledger.name}${ledger.id === this.plugin.settings.activeLedgerId ? " ✓" : ""}`)
            .onClick(() => { void this.plugin.switchLedger(ledger.id); })
        );
      }
      menu.addSeparator();
      menu.addItem((item) => item.setTitle("管理账本…").onClick(() => this.plugin.openManage("ledgers")));
      menu.showAtMouseEvent(event);
    });

    const tabs = header.createDiv({ cls: "suiji-dash-tabs" });
    const tabDefs: Array<[SuijiTab, string]> = [
      ["ledger", "流水"],
      ["overview", "概览"],
      ["reports", "报表"],
      ["calendar", "日历"]
    ];
    for (const [key, label] of tabDefs) {
      const button = tabs.createEl("button", { text: label });
      if (key === this.tab) button.addClass("is-active");
      button.addEventListener("click", () => this.showTab(key));
    }

    const actions = header.createDiv({ cls: "suiji-dash-actions" });

    const masked = Boolean(this.plugin.settings.privacyMode);
    const privacyBtn = actions.createEl("button", {
      cls: `suiji-icon-btn${masked ? " is-active" : ""}`,
      attr: { "aria-label": masked ? "显示金额" : "隐藏金额（隐私模式）", title: masked ? "显示金额" : "隐藏金额" }
    });
    setIcon(privacyBtn, masked ? "eye-off" : "eye");
    privacyBtn.addEventListener("click", () => {
      this.plugin.settings.privacyMode = !this.plugin.settings.privacyMode;
      void this.plugin.saveSettingsQuietly().then(() => this.refresh());
    });

    const quickBtn = actions.createEl("button", {
      cls: "suiji-btn-pill",
      text: "⚡ 快记",
      attr: { title: "一句话自然语言快记" }
    });
    quickBtn.addEventListener("click", () => this.plugin.openQuickParse());

    const addBtn = actions.createEl("button", { cls: "mod-cta suiji-btn-cta", text: "＋ 记一笔" });
    addBtn.addEventListener("click", () => this.plugin.openEntry(false));

    const manageBtn = actions.createEl("button", {
      cls: "suiji-icon-btn",
      attr: { "aria-label": "管理中心", title: "账户 / 分类 / 模板 / 汇率 / 预算 / 借贷" }
    });
    setIcon(manageBtn, "settings");
    manageBtn.addEventListener("click", () => new ManageModal(this.app, this.plugin, "accounts").open());

    const body = content.createDiv({ cls: "suiji-dash-body" });
    await this.renderDueRecurringBanner(body);

    switch (this.tab) {
      case "ledger": {
        const comp = new LedgerListComponent(this.plugin, body);
        if (this.pendingDrill) {
          comp.setExternalFilter(this.pendingDrill);
          this.pendingDrill = null;
        } else if (this.ledgerState) {
          comp.restoreState(this.ledgerState);
        }
        this.activeLedgerComponent = comp;
        await comp.render();
        break;
      }
      case "overview":
        await new OverviewComponent(this.plugin, body).render();
        break;
      case "reports": {
        const comp = new ReportsComponent(this.plugin, body);
        if (this.reportsState) comp.restoreState(this.reportsState);
        this.activeReportsComponent = comp;
        await comp.render();
        break;
      }
      case "calendar": {
        const comp = new CalendarComponent(this.plugin, body);
        if (this.calendarState) comp.restoreState(this.calendarState);
        this.activeCalendarComponent = comp;
        await comp.render();
        break;
      }
    }

    if (preserveScroll && savedScrollTop > 0) {
      body.scrollTop = savedScrollTop;
    }

    // 手机端单手右下角液态玻璃悬浮记账按钮（CSS 控制仅在窄屏/移动端展现）
    const fab = content.createEl("button", {
      cls: "suiji-mobile-fab",
      attr: { type: "button", "aria-label": "快速记一笔", title: "记一笔" }
    });
    setIcon(fab, "plus");
    fab.addEventListener("click", () => this.plugin.openEntry(false));
  }

  /** 到期周期账温和提醒条 */
  private async renderDueRecurringBanner(body: HTMLElement): Promise<void> {
    const rules = this.plugin.settings.finance?.recurring ?? [];
    if (!rules.length) return;
    const nowDate = today();
    const pending: Array<{ rule: (typeof rules)[number]; dates: string[] }> = [];
    let totalCount = 0;
    for (const rule of rules) {
      if (!rule.enabled) continue;
      try {
        const dates = dueOccurrences(rule, nowDate, 120);
        if (dates.length) {
          pending.push({ rule, dates });
          totalCount += dates.length;
        }
      } catch { /* ignore invalid rule */ }
    }
    if (!totalCount) return;

    const banner = body.createDiv({ cls: "suiji-due-banner" });
    banner.createSpan({ text: `有 ${totalCount} 笔到期周期账待入账（${pending.map((p) => p.rule.name).slice(0, 3).join("、")}${pending.length > 3 ? " 等" : ""}）` });
    const btns = banner.createDiv({ cls: "suiji-due-banner-actions" });
    btns.createEl("button", { cls: "mod-cta", text: "一键入账" }).addEventListener("click", () => {
      void (async () => {
        try {
          const drafts = [];
          for (const { rule, dates } of pending) {
            for (const date of dates) {
              drafts.push({ ...rule.draft, date, time: rule.draft.time || "12:00" });
            }
            const last = dates[dates.length - 1];
            if (last) rule.nextDate = nextOccurrence(rule, last);
          }
          await this.plugin.store.createMany(drafts);
          await this.plugin.flushLedgerConfig();
          await this.plugin.saveSettingsQuietly();
          this.plugin.notice(`已入账 ${drafts.length} 笔周期账`);
          await this.render();
        } catch (error) {
          this.plugin.notice(errorMessageZh(error));
        }
      })();
    });
    btns.createEl("button", { text: "管理" }).addEventListener("click", () => this.plugin.openManage("recurring"));
  }
}
