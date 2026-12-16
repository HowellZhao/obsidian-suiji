import { App, Modal, Notice, Platform, Plugin, TFile, normalizePath, setIcon, type WorkspaceLeaf } from "obsidian";
import { DashboardView, DASHBOARD_VIEW_TYPE, type LedgerDrillFilter } from "./dashboard-view";
import { QuickParseModal } from "./quick-parse-modal";
import { BookkeepingSettingTab } from "./settings-tab";
import { TransactionModal } from "./transaction-modal";
import { TransactionStore } from "./transaction-store";
import {
  DEFAULT_OVERVIEW_LAYOUT,
  DEFAULT_SETTINGS,
  type BookkeepingSettings,
  type EntryTemplate,
  type LedgerInfo,
  type Transaction,
  type TransactionDraft,
  type TransactionType
} from "./types";
import { PLUGIN_VERSION, currentMonth, currentTime, errorMessageZh, safeFolder, today } from "./utils";
import { normalizeFinanceSettings } from "./finance";
import { normalizePlanning } from "./planning";
import { normalizeBeta } from "./beta";
import { LedgerBlock } from "./ledger-block";
import { SuiJiImportModal } from "./views-import";
import { SuiJiReportsModal } from "./views-reports";
import { ManageModal, type ManagePage } from "./views-manage";
import { TagManagerModal } from "./views-tags";
import { currencySymbol as codeCurrencySymbol, setMoneyGrouping, showUndoNotice, unbindDropdownGlobalListeners } from "./ui-kit";
import { setCustomCategoryIcons } from "./icons";
import { processInbox, syncAiArtifacts } from "./ai-bridge";

function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

/** 账本配置文件中保存的“账本级”字段 */
type LedgerScoped = Pick<BookkeepingSettings,
  "bookName" | "ledgerFolder" | "currency" | "categories" | "incomeCategories" |
  "subcategories" | "monthlyBudgets" |
  "categoryCodes" | "incomeCategoryCodes" | "accounts" | "monthlyOpeningBalances" |
  "members" | "stores" | "projects" | "defaultAccount" | "defaultCategory" |
  "defaultIncomeCategory" | "monthStartDay" | "finance" | "planning" | "transferIns" |
  "hiddenDimensionItems" | "hideZeroAccountsInLedger" | "categoryIcons"
>;

function ledgerScopedOf(settings: BookkeepingSettings): LedgerScoped {
  return {
    bookName: settings.bookName,
    ledgerFolder: settings.ledgerFolder,
    currency: settings.currency,
    categories: settings.categories,
    incomeCategories: settings.incomeCategories,
    subcategories: settings.subcategories ?? {},
    monthlyBudgets: settings.monthlyBudgets ?? {},
    categoryCodes: settings.categoryCodes,
    incomeCategoryCodes: settings.incomeCategoryCodes,
    accounts: settings.accounts,
    monthlyOpeningBalances: settings.monthlyOpeningBalances,
    members: settings.members,
    stores: settings.stores,
    projects: settings.projects,
    defaultAccount: settings.defaultAccount,
    defaultCategory: settings.defaultCategory,
    defaultIncomeCategory: settings.defaultIncomeCategory,
    monthStartDay: settings.monthStartDay,
    finance: settings.finance,
    planning: settings.planning,
    transferIns: settings.transferIns ?? {},
    hiddenDimensionItems: settings.hiddenDimensionItems ?? {},
    hideZeroAccountsInLedger: Boolean(settings.hideZeroAccountsInLedger),
    categoryIcons: settings.categoryIcons ?? {}
  };
}

export default class BookkeepingPlugin extends Plugin {
  settings!: BookkeepingSettings;
  store!: TransactionStore;
  private refreshTimer = 0;
  private aiSyncTimer = 0;
  private aiSyncBusy = false;
  private lastConfigWriteAt = 0;
  private startupTimer = 0;
  private ribbonIconEl: HTMLElement | null = null;
  private ribbonCaptureTimer = 0;

  async onload(): Promise<void> {
    await this.loadSettings();
    await this.loadLedgerConfig(this.activeLedger());
    this.store = new TransactionStore(this.app, () => this.settings, async () => {
      await this.flushLedgerConfig();
      await this.saveSettingsQuietly();
      this.scheduleAiSync(false);
    });

    const showError = (tag: string, message: string, stack = ""): void => {
      const combined = `${message}\n${stack}`;
      if (!/suiji|bookkeeping/i.test(combined)) return;
      console.error(`[Suiji] ${tag}`, combined);
      try { new Notice(`[Suiji] ${tag}：${message.slice(0, 300)}`, 10000); } catch { /* ignore */ }
    };
    this.registerDomEvent(window, "error", (event) => {
      const stack = event.error instanceof Error ? (event.error.stack ?? "") : "";
      showError("界面错误", event.message ?? "未知错误", stack);
    });
    this.registerDomEvent(window, "unhandledrejection", (event) => {
      const reason = event.reason instanceof Error ? event.reason.message : String(event.reason ?? "");
      const stack = event.reason instanceof Error ? (event.reason.stack ?? "") : "";
      showError("异步错误", reason, stack);
    });

    this.registerView(DASHBOARD_VIEW_TYPE, (leaf) => new DashboardView(leaf, this));
    this.registerMarkdownCodeBlockProcessor("suiji", (source, el, context) => { context.addChild(new LedgerBlock(el, this, source)); });
    this.registerMarkdownCodeBlockProcessor("bookkeeping", (source, el, context) => { context.addChild(new LedgerBlock(el, this, source)); });

    this.ribbonIconEl = this.addRibbonIcon("wallet", "打开 Suiji 记账", () => void this.openDashboard());
    this.app.workspace.onLayoutReady(() => this.restoreRibbonPosition());
    this.registerDomEvent(document, "pointerup", (event) => {
      const parent = this.ribbonIconEl?.parentElement;
      const target = event.target;
      if (!parent || !(target instanceof Node) || !parent.contains(target)) return;
      window.clearTimeout(this.ribbonCaptureTimer);
      this.ribbonCaptureTimer = window.setTimeout(() => this.captureRibbonPosition(), 0);
    });

    this.addCommand({ id: "open-dashboard", name: "打开 Suiji 记账", callback: () => void this.openDashboard() });
    this.addCommand({ id: "open-ledger", name: "打开流水明细", callback: () => void this.openDashboard("ledger") });
    this.addCommand({ id: "open-overview", name: "打开概览", callback: () => void this.openDashboard("overview") });
    this.addCommand({ id: "open-reports", name: "打开财务报表", callback: () => void this.openDashboard("reports") });
    this.addCommand({ id: "open-calendar", name: "打开日历视图", callback: () => void this.openDashboard("calendar") });
    this.addCommand({ id: "add-transaction", name: "记一笔（可视化极速）", callback: () => this.openEntry(false) });
    this.addCommand({ id: "quick-parse-entry", name: "一句话快记（自然语言）", callback: () => this.openQuickParse() });
    this.addCommand({ id: "keyboard-entry", name: "连续记账", callback: () => this.openMobileEntry(true) });
    this.addCommand({ id: "mobile-entry", name: "表单记账", callback: () => this.openMobileEntry(false) });
    this.addCommand({ id: "switch-ledger", name: "切换账本", callback: () => this.openSwitchLedger() });
    this.addCommand({ id: "import-suji", name: "导入随手记数据（XLS/XLSX）", callback: () => this.openImportSuiJi() });
    this.addCommand({ id: "export-suji", name: "导出随手记格式（XLS）", callback: () => this.openExportSuiJi() });
    this.addCommand({ id: "export-csv", name: "导出CSV表格", callback: () => void this.quickExportCsv() });
    for (const [id, name, page] of [
      ["manage-accounts", "账户管理", "accounts"],
      ["manage-categories", "分类与成员管理", "categories"],
      ["manage-rates", "汇率管理", "rates"],
      ["manage-budget", "预算管理", "budget"],
      ["manage-recurring", "周期账管理", "recurring"],
      ["manage-debts", "借贷中心", "debts"],
      ["manage-templates", "记账模板管理", "templates"],
      ["manage-ledgers", "账本管理", "ledgers"]
    ] as const) {
      this.addCommand({ id, name, callback: () => this.openManage(page) });
    }
    this.addCommand({ id: "reports", name: "财务报表", callback: () => new SuiJiReportsModal(this.app, this).open() });
    this.addCommand({ id: "manage-tags", name: "标签批量管理", callback: () => this.openTagManager() });
    this.addCommand({ id: "process-ai-inbox", name: "处理 AI 记账收件箱 (inbox.jsonl)", callback: () => void this.runAiBridge(true, true) });
    this.addCommand({ id: "sync-ai-artifacts", name: "刷新 AI 摘要与指南 (summary.json)", callback: () => void this.runAiBridge(false, true) });
    this.addCommand({ id: "selfcheck", name: "Suiji 自检（诊断渲染故障）", callback: () => void this.runSelfCheck(true) });
    this.addSettingTab(new BookkeepingSettingTab(this.app, this));

    // 启动延时任务：若仍为旧版 19 列 CSV 先无损迁移为 18 列，再执行 AI 收件箱吞吐与摘要同步
    this.startupTimer = window.setTimeout(() => {
      void this.store.migrateLegacy19ColIfNeeded()
        .catch(() => false)
        .finally(() => { void this.runAiBridge(true, false); });
    }, 1800);

    this.registerObsidianProtocolHandler("suiji", async (params) => {
      if (params.id) {
        try {
          const item = await this.store.transactionById(params.id);
          if (item) this.openMobileEntry(false, item);
          else this.notice("未找到账目");
        } catch (error) { this.notice(errorMessageZh(error)); }
        return;
      }
      const type = params.type === "income" ? "收入" : params.type === "transfer" ? "转账" : "支出";
      this.openEntry(false, null, { type, title: params.title ?? params.note ?? "", expression: params.amount ?? "", category: params.category ?? "", account: params.account ?? "" });
    });

    // 仅监听当前账本目录的关键数据文件变化，写普通笔记 0 开销
    const handleVaultChange = (file?: { path: string }): void => {
      const p = file?.path;
      if (!p) return;
      const folder = safeFolder(this.settings.ledgerFolder);
      if (!p.startsWith(`${folder}/`)) return;
      if (p.endsWith("/summary.json") || p.endsWith("/AI_GUIDE.md") || p.includes("/.backups/")) return;

      if (p.endsWith("/inbox.jsonl")) {
        if (!this.aiSyncBusy) this.scheduleAiSync(true);
        return;
      }
      if (p === this.store.csvPath) {
        if (this.store.isRecentInternalWrite()) return;
        this.store.invalidate(p);
        this.scheduleAiSync(false);
        this.scheduleRefresh();
        return;
      }
      if (p === this.ledgerConfigPath(this.activeLedger())) {
        if (Date.now() - this.lastConfigWriteAt < 1500) return;
        void this.loadLedgerConfig(this.activeLedger()).then(() => {
          this.store.invalidate();
          this.scheduleAiSync(false);
          this.scheduleRefresh();
        });
      }
    };

    this.registerEvent(this.app.vault.on("create", handleVaultChange));
    this.registerEvent(this.app.vault.on("modify", handleVaultChange));
    this.registerEvent(this.app.vault.on("delete", handleVaultChange));
    this.registerEvent(this.app.vault.on("rename", (file) => handleVaultChange(file)));
  }

  onunload(): void {
    window.clearTimeout(this.refreshTimer);
    window.clearTimeout(this.aiSyncTimer);
    window.clearTimeout(this.ribbonCaptureTimer);
    window.clearTimeout(this.startupTimer);
    unbindDropdownGlobalListeners();
    this.captureRibbonPosition();
  }

  t(source: string): string {
    return source;
  }

  notice(source: string, duration?: number): Notice {
    const notice = new Notice(this.t(source), duration);
    notice.messageEl.addClass("bookkeeping-notice");
    return notice;
  }

  applyLanguage(root?: HTMLElement): void {
    const label = this.t("打开记账仪表盘");
    this.ribbonIconEl?.setAttribute("aria-label", label);
    this.ribbonIconEl?.setAttribute("title", label);
    void root;
  }

  // ================= AI Bridge =================

  scheduleAiSync(includeInbox: boolean): void {
    window.clearTimeout(this.aiSyncTimer);
    this.aiSyncTimer = window.setTimeout(() => {
      void this.runAiBridge(includeInbox, false);
    }, 600);
  }

  async runAiBridge(includeInbox: boolean, showNotice: boolean): Promise<void> {
    if (this.aiSyncBusy || this.settings.aiBridgeEnabled === false) return;
    this.aiSyncBusy = true;
    try {
      let ingested = 0;
      let failed = 0;
      if (includeInbox) {
        const res = await processInbox(this.store, this.settings, this.app);
        ingested = res.ingested;
        failed = res.failed;
        if (ingested > 0) {
          await this.flushLedgerConfig();
          await this.saveSettingsQuietly();
          await this.refreshDashboards();
          this.notice(`AI 收件箱已入账 ${ingested} 笔${failed ? `，${failed} 笔失败详见 inbox-errors.log` : ""}`);
        } else if (failed > 0) {
          this.notice(`AI 收件箱 ${failed} 笔解析失败，详见 inbox-errors.log`);
        }
      }
      await syncAiArtifacts(this.store, this.settings, this.app);
      if (showNotice && ingested === 0 && failed === 0) {
        this.notice("已刷新 AI 摘要 (summary.json) 与指南 (AI_GUIDE.md)");
      }
    } catch (error) {
      if (showNotice) this.notice(errorMessageZh(error));
    } finally {
      this.aiSyncBusy = false;
    }
  }

  // ================= 设置与账本 =================

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Partial<BookkeepingSettings> | null;
    const settings: BookkeepingSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as BookkeepingSettings;
    if (raw && typeof raw === "object") Object.assign(settings, raw);
    settings.categories = Array.isArray(settings.categories) ? settings.categories : [];
    settings.incomeCategories = Array.isArray(settings.incomeCategories) ? settings.incomeCategories : [];
    settings.accounts = Array.isArray(settings.accounts) ? settings.accounts : [];
    settings.members = Array.isArray(settings.members) ? settings.members : [];
    settings.stores = Array.isArray(settings.stores) ? settings.stores : [];
    settings.projects = Array.isArray(settings.projects) ? settings.projects : [];
    settings.ledgers = Array.isArray(settings.ledgers) ? settings.ledgers : [];
    if (!settings.ledgers.length) {
      settings.ledgers = [{
        id: crypto.randomUUID(),
        name: settings.bookName || "主账本",
        folder: settings.ledgerFolder || "记账",
        currency: settings.currency || "¥",
        createdAt: today()
      }];
    }
    if (!settings.ledgers.some((ledger) => ledger.id === settings.activeLedgerId)) settings.activeLedgerId = settings.ledgers[0]?.id ?? "";
    normalizeBeta(settings);
    normalizeFinanceSettings(settings);
    normalizePlanning(settings);
    settings.monthStartDay = Number.isInteger(settings.monthStartDay) && settings.monthStartDay >= 1 && settings.monthStartDay <= 28 ? settings.monthStartDay : 1;

    // 自动迁移旧版 easy-bookkeeping 残留的刺眼电光蓝(#2f6bff) / 红(#d9363e)默认配色到随手记高级金融配色
    const legacyExpense = new Set(["#2f6bff", "#2563eb", "#1d4ed8"]);
    let migratedColors = false;
    if (legacyExpense.has((settings.expenseColor || "").toLowerCase())) {
      settings.expenseColor = "#059669";
      if ((settings.incomeColor || "").toLowerCase() === "#d9363e") {
        settings.incomeColor = "#ea580c";
      }
      migratedColors = true;
    }

    let migratedFlags = false;
    if (!raw || !(raw as Partial<BookkeepingSettings>).continuousMigratedV32) {
      settings.mobileContinuousEntry = false;
      settings.desktopContinuousEntry = false;
      settings.continuousMigratedV32 = true;
      migratedFlags = true;
    }
    if (!raw || !(raw as Partial<BookkeepingSettings>).groupingMigratedV35) {
      if (settings.numberGrouping === "wan") settings.numberGrouping = "thousand";
      settings.groupingMigratedV35 = true;
      migratedFlags = true;
    }

    if (!settings.hiddenDimensionItems || typeof settings.hiddenDimensionItems !== "object") settings.hiddenDimensionItems = {};
    if (!settings.overviewLayout || typeof settings.overviewLayout !== "object") {
      settings.overviewLayout = JSON.parse(JSON.stringify(DEFAULT_OVERVIEW_LAYOUT));
    }
    if (!settings.categoryIcons || typeof settings.categoryIcons !== "object") settings.categoryIcons = {};

    this.settings = settings;
    setMoneyGrouping(this.settings.numberGrouping);
    setCustomCategoryIcons(this.settings.categoryIcons);
    this.syncLedgerMeta();
    if (migratedColors || migratedFlags) {
      void this.saveSettingsQuietly();
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  async saveSettingsQuietly(): Promise<void> {
    await this.saveData(this.settings);
  }

  activeLedger(): LedgerInfo {
    return this.settings.ledgers.find((ledger) => ledger.id === this.settings.activeLedgerId) ?? this.settings.ledgers[0]!;
  }

  /** 让 settings 中的账本字段与当前账本元信息一致 */
  syncLedgerMeta(): void {
    const ledger = this.activeLedger();
    if (!ledger) return;
    this.settings.bookName = ledger.name;
    this.settings.ledgerFolder = ledger.folder;
    this.settings.currency = ledger.currency;
    this.settings.finance.baseCurrency = ledger.currency === "¥" ? "CNY" : ledger.currency;
  }

  ledgerConfigPath(ledger: LedgerInfo): string {
    return normalizePath(`${safeFolder(ledger.folder)}/config.json`);
  }

  /** 把当前账本级配置写入账本文件夹 config.json（便于迁移与同步） */
  async flushLedgerConfig(): Promise<void> {
    const ledger = this.activeLedger();
    if (!ledger) return;
    const scoped = ledgerScopedOf(this.settings);
    const config = { ...scoped, name: ledger.name, id: ledger.id };
    const path = this.ledgerConfigPath(ledger);
    const folder = safeFolder(ledger.folder);
    let current = "";
    for (const part of folder.split("/")) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        try { await this.app.vault.createFolder(current); } catch { /* ignore */ }
      }
    }
    const content = JSON.stringify(config, null, 2);
    this.lastConfigWriteAt = Date.now();
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) await this.app.vault.modify(existing, content);
    else if (this.app.vault.adapter?.exists && await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.write(path, content);
    else await this.app.vault.create(path, content);
  }

  async loadLedgerConfig(ledger: LedgerInfo): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(this.ledgerConfigPath(ledger));
    if (!(file instanceof TFile)) return;
    try {
      const parsed = JSON.parse(await this.app.vault.cachedRead(file)) as Partial<LedgerScoped>;
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.bookName === "string") this.settings.bookName = parsed.bookName;
        if (typeof parsed.currency === "string") this.settings.currency = parsed.currency;
        if (Array.isArray(parsed.categories)) this.settings.categories = parsed.categories;
        if (Array.isArray(parsed.incomeCategories)) this.settings.incomeCategories = parsed.incomeCategories;
        if (parsed.subcategories && typeof parsed.subcategories === "object" && Object.keys(parsed.subcategories).length > 0) {
          this.settings.subcategories = { ...parsed.subcategories };
        }
        if (parsed.monthlyBudgets && typeof parsed.monthlyBudgets === "object") {
          this.settings.monthlyBudgets = { ...parsed.monthlyBudgets };
        }
        if (parsed.categoryCodes && typeof parsed.categoryCodes === "object") this.settings.categoryCodes = { ...parsed.categoryCodes };
        if (parsed.incomeCategoryCodes && typeof parsed.incomeCategoryCodes === "object") this.settings.incomeCategoryCodes = { ...parsed.incomeCategoryCodes };
        if (Array.isArray(parsed.accounts)) this.settings.accounts = parsed.accounts;
        if (parsed.monthlyOpeningBalances && typeof parsed.monthlyOpeningBalances === "object") this.settings.monthlyOpeningBalances = parsed.monthlyOpeningBalances;
        if (Array.isArray(parsed.members)) this.settings.members = parsed.members;
        if (Array.isArray(parsed.stores)) this.settings.stores = parsed.stores;
        if (Array.isArray(parsed.projects)) this.settings.projects = parsed.projects;
        if (typeof parsed.defaultAccount === "string") this.settings.defaultAccount = parsed.defaultAccount;
        if (typeof parsed.defaultCategory === "string") this.settings.defaultCategory = parsed.defaultCategory;
        if (typeof parsed.defaultIncomeCategory === "string") this.settings.defaultIncomeCategory = parsed.defaultIncomeCategory;
        if (typeof parsed.monthStartDay === "number" && Number.isInteger(parsed.monthStartDay)) this.settings.monthStartDay = parsed.monthStartDay;
        if (parsed.finance && typeof parsed.finance === "object") this.settings.finance = { ...this.settings.finance, ...parsed.finance };
        if (parsed.planning && typeof parsed.planning === "object") this.settings.planning = { ...this.settings.planning, ...parsed.planning };
        if (parsed.transferIns && typeof parsed.transferIns === "object") this.settings.transferIns = { ...parsed.transferIns };
        if (parsed.hiddenDimensionItems && typeof parsed.hiddenDimensionItems === "object") this.settings.hiddenDimensionItems = { ...parsed.hiddenDimensionItems };
        if (typeof parsed.hideZeroAccountsInLedger === "boolean") this.settings.hideZeroAccountsInLedger = parsed.hideZeroAccountsInLedger;
        if (parsed.categoryIcons && typeof parsed.categoryIcons === "object") {
          this.settings.categoryIcons = { ...parsed.categoryIcons };
        } else {
          this.settings.categoryIcons = {};
        }
        setCustomCategoryIcons(this.settings.categoryIcons);
      }
    } catch {
      // 配置文件损坏时静默使用默认值
    }
  }

  async switchLedger(id: string): Promise<void> {
    if (id === this.settings.activeLedgerId) return;
    await this.flushLedgerConfig();
    this.settings.activeLedgerId = id;
    this.syncLedgerMeta();
    await this.loadLedgerConfig(this.activeLedger());
    this.syncLedgerMeta();
    setMoneyGrouping(this.settings.numberGrouping);
    setCustomCategoryIcons(this.settings.categoryIcons);
    await this.saveSettingsQuietly();
    this.store.invalidate();
    await this.store.migrateLegacy19ColIfNeeded().catch(() => false);
    await this.refreshDashboards();
    this.scheduleAiSync(false);
  }

  async createLedger(name: string, folder: string): Promise<LedgerInfo> {
    const ledger: LedgerInfo = { id: crypto.randomUUID(), name, folder: safeFolder(folder), currency: "¥", createdAt: today() };
    this.settings.ledgers.push(ledger);
    await this.flushLedgerConfig();
    await this.switchLedger(ledger.id);
    return ledger;
  }

  async deleteLedger(id: string): Promise<void> {
    if (this.settings.ledgers.length <= 1) throw new Error("至少保留一个账本");
    const index = this.settings.ledgers.findIndex((ledger) => ledger.id === id);
    if (index < 0) return;
    const ledger = this.settings.ledgers[index];
    if (id === this.settings.activeLedgerId) {
      const next = this.settings.ledgers[index - 1] ?? this.settings.ledgers[index + 1];
      if (next) {
        this.settings.activeLedgerId = next.id;
        await this.loadLedgerConfig(next);
        this.syncLedgerMeta();
      }
    }
    this.settings.ledgers.splice(index, 1);
    await this.saveSettingsQuietly();
    this.store.invalidate();
    await this.store.migrateLegacy19ColIfNeeded().catch(() => false);
    await this.refreshDashboards();
    void ledger;
  }

  openSwitchLedger(): void {
    new LedgerSwitchModal(this.app, this).open();
  }

  // ================= 记账入口 =================

  openEntry(
    forceContinuous = false,
    transaction: Transaction | null = null,
    preset?: { type?: TransactionType; title?: string; expression?: string; category?: string; account?: string; date?: string },
    targetMonth = currentMonth()
  ): void {
    if (!transaction && !preset && this.settings.entryMode === "desktop") {
      this.openQuickParse(targetMonth);
      return;
    }
    this.openMobileEntry(forceContinuous, transaction, preset, targetMonth);
  }

  openQuickParse(targetMonth = currentMonth()): void {
    new QuickParseModal(this.app, this, targetMonth).open();
  }

  openKeyboardEntry(targetMonth = currentMonth()): void {
    this.openQuickParse(targetMonth);
  }

  openMobileEntry(
    forceContinuous = false,
    transaction: Transaction | null = null,
    preset?: { type?: TransactionType; title?: string; expression?: string; category?: string; account?: string; date?: string },
    targetMonth = currentMonth()
  ): void {
    const modal = new TransactionModal(
      this.app,
      this.store,
      this.settings,
      transaction,
      forceContinuous,
      targetMonth,
      async () => { await this.refreshDashboards(); },
      undefined,
      preset,
      {
        onSaveTemplate: (name, draft) => this.saveTemplate(name, draft),
        onDeleteTemplate: (id) => this.deleteTemplate(id),
        onOpenManageTemplates: () => this.openManage("templates"),
        onDuplicate: (draft) => this.openEntryFromDraft(draft),
        onDelete: (tx) => this.deleteTransactionWithUndo(tx)
      }
    );
    modal.open();
  }

  openEntryFromDraft(draft: TransactionDraft): void {
    const modal = new TransactionModal(
      this.app,
      this.store,
      this.settings,
      null,
      false,
      currentMonth(),
      async () => { await this.refreshDashboards(); },
      draft,
      undefined,
      {
        onSaveTemplate: (name, d) => this.saveTemplate(name, d),
        onDeleteTemplate: (id) => this.deleteTemplate(id),
        onOpenManageTemplates: () => this.openManage("templates"),
        onDuplicate: (d) => this.openEntryFromDraft(d),
        onDelete: (tx) => this.deleteTransactionWithUndo(tx)
      }
    );
    modal.open();
  }

  async deleteTransactionWithUndo(item: Transaction): Promise<void> {
    try {
      const pending = await this.store.stageRemove(item);
      await this.refreshDashboards();
      showUndoNotice(`已删除「${item.title || item.category || item.type}」`, async () => {
        await this.store.undoRemove(pending);
        await this.refreshDashboards();
        new Notice("已撤销删除");
      });
    } catch (error) {
      new Notice(errorMessageZh(error));
    }
  }

  // ================= 导入导出 =================

  openImportSuiJi(): void {
    new SuiJiImportModal(this.app, this).open();
  }

  openExportSuiJi(): void {
    new SuiJiExportModal(this.app, this).open();
  }

  async quickExportCsv(): Promise<void> {
    try {
      const file = await this.store.exportCsv({ month: currentMonth() });
      this.notice(`已导出：${file.path}`);
    } catch (error) { this.notice(errorMessageZh(error)); }
  }

  openCsvImporter(): void {
    const input = createEl("input");
    input.type = "file";
    input.accept = ".csv,text/csv";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      void file.text().then((text) => new CsvImportModal(this.app, this, file.name, text).open());
    }, { once: true });
    input.click();
  }

  openTagManager(tag?: string): void {
    new TagManagerModal(this.app, this, tag).open();
  }

  openManage(page: ManagePage): void {
    new ManageModal(this.app, this, page).open();
  }

  async saveTemplate(name: string, draft: TransactionDraft): Promise<EntryTemplate> {
    const cleanName = name.trim() || draft.subcategory || draft.category || draft.type || "快捷模板";
    const clonedDraft: TransactionDraft = {
      ...draft,
      tags: [...draft.tags],
      attachments: [],
      customValues: { ...draft.customValues },
      ...(draft.finance ? { finance: { ...draft.finance } } : {})
    };
    const templates = this.settings.finance.templates ?? (this.settings.finance.templates = []);
    const existing = templates.find((t) => t.name === cleanName);
    if (existing) {
      existing.draft = clonedDraft;
      await this.saveSettingsQuietly();
      await this.flushLedgerConfig();
      return existing;
    }
    const tpl: EntryTemplate = { id: crypto.randomUUID(), name: cleanName, draft: clonedDraft };
    templates.unshift(tpl);
    await this.saveSettingsQuietly();
    await this.flushLedgerConfig();
    return tpl;
  }

  async deleteTemplate(id: string): Promise<void> {
    this.settings.finance.templates = (this.settings.finance.templates ?? []).filter((t) => t.id !== id);
    await this.saveSettingsQuietly();
    await this.flushLedgerConfig();
  }

  // ================= 仪表盘 =================

  private async ensureDashboardLeafLoaded(leaf: WorkspaceLeaf): Promise<DashboardView | null> {
    const maybeDeferred = leaf as WorkspaceLeaf & { loadIfDeferred?: () => Promise<void> };
    if (typeof maybeDeferred.loadIfDeferred === "function") {
      try { await maybeDeferred.loadIfDeferred(); } catch { /* ignore */ }
    }
    if (leaf.view instanceof DashboardView && typeof leaf.view.refresh === "function") {
      return leaf.view;
    }
    return null;
  }

  async openDashboard(tab?: "ledger" | "overview" | "reports" | "calendar"): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      const view = await this.ensureDashboardLeafLoaded(existing);
      if (view) {
        if (tab) view.showTab(tab);
        else await view.refresh();
      }
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: DASHBOARD_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
    const view = await this.ensureDashboardLeafLoaded(leaf);
    if (tab && view) view.showTab(tab);
  }

  async drillToLedger(filter: LedgerDrillFilter): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      const view = await this.ensureDashboardLeafLoaded(existing);
      if (view) await view.drillToLedger(filter);
      return;
    }
    await this.openDashboard("ledger");
    const leaf = this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)[0];
    if (leaf) {
      const view = await this.ensureDashboardLeafLoaded(leaf);
      if (view) await view.drillToLedger(filter);
    }
  }

  async refreshDashboards(): Promise<void> {
    for (const leaf of this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)) {
      if (leaf.view instanceof DashboardView && typeof leaf.view.refresh === "function") {
        await leaf.view.refresh();
      }
    }
  }

  /** 自检：模拟真实 1180×800 与 390×844 视图容器渲染四页签、下拉层叠上下文及全部 10 张报表 */
  async runSelfCheck(showNotice: boolean): Promise<void> {
    const results: string[] = [`Suiji v${PLUGIN_VERSION} 自检 ${new Date().toISOString()}`];
    let failed = false;
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:-99999px;top:0;width:1180px;height:800px;overflow:hidden;box-sizing:border-box;";
    document.body.appendChild(host);

    const metrics: Record<string, unknown> = {
      version: PLUGIN_VERSION,
      timestamp: new Date().toISOString(),
      incomeColor: this.settings.incomeColor,
      expenseColor: this.settings.expenseColor
    };

    try {
      const contentEl = host.createDiv({ cls: "view-content" });
      contentEl.style.cssText = "width:1180px;height:800px;box-sizing:border-box;";
      const view = DashboardView.createHeadless(this.app, this, contentEl);
      const nextFrame = () => new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          void contentEl.offsetHeight;
          resolve();
        };
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(finish);
        }
        window.setTimeout(finish, 80);
      });

      // 1) 流水页签 + 左侧 12 个月边栏 + 下拉面板层叠检测
      await view.onOpen();
      await nextFrame();
      const headerEl = contentEl.querySelector(".suiji-dash-header") as HTMLElement | null;
      const headerOverflow = headerEl ? headerEl.scrollWidth > headerEl.clientWidth + 2 : false;
      const ledgerRows = contentEl.querySelectorAll(".suiji-row").length;
      const sidebarMonths = contentEl.querySelectorAll(".suiji-sidebar-month").length;

      // 打开筛选下拉检测 position: fixed + z-index + 祖先无 backdropFilter/transform/filter
      let dropdownFixed = false;
      let dropdownZIndex = 0;
      let dropdownCleanAncestors = false;
      const firstDropdownBtn = contentEl.querySelector(".suiji-workbench-row2 .suiji-filter-btn") as HTMLButtonElement | null;
      if (firstDropdownBtn) {
        firstDropdownBtn.click();
        await nextFrame();
        const openPanel = contentEl.querySelector(".suiji-dropdown-panel.is-open") as HTMLElement | null;
        if (openPanel) {
          const panelCs = getComputedStyle(openPanel);
          dropdownFixed = panelCs.position === "fixed";
          dropdownZIndex = Number(panelCs.zIndex) || 0;
          dropdownCleanAncestors = true;
          let cur: HTMLElement | null = openPanel.parentElement;
          while (cur && cur !== host) {
            const acs = getComputedStyle(cur);
            const bf = acs.backdropFilter || "";
            const tf = acs.transform || "";
            const fl = acs.filter || "";
            if ((bf && bf !== "none") || (tf && tf !== "none") || (fl && fl !== "none")) {
              dropdownCleanAncestors = false;
              break;
            }
            cur = cur.parentElement;
          }
          firstDropdownBtn.click();
        }
      }

      // 切到“按账户”检测维度控制条也不含 backdropFilter
      const accTabBtn = contentEl.querySelector('.suiji-view-tabs button[data-dimension="account"]') as HTMLButtonElement | null;
      let dimToolbarClean = true;
      if (accTabBtn) {
        accTabBtn.click();
        await nextFrame();
        const dimToolbar = contentEl.querySelector(".suiji-dim-toolbar") as HTMLElement | null;
        if (dimToolbar) {
          const dcs = getComputedStyle(dimToolbar);
          if ((dcs.backdropFilter && dcs.backdropFilter !== "none") || (dcs.transform && dcs.transform !== "none")) {
            dimToolbarClean = false;
          }
        }
      }

      results.push(`ledger: OK (rows=${ledgerRows}, sidebarMonths=${sidebarMonths}, headerOverflow=${headerOverflow}, dropdownFixed=${dropdownFixed}, z=${dropdownZIndex}, cleanAnc=${dropdownCleanAncestors}, dimToolbarClean=${dimToolbarClean})`);
      metrics.ledgerRows = ledgerRows;
      metrics.sidebarMonths = sidebarMonths;
      metrics.headerOverflow = headerOverflow;
      metrics.dropdownFixed = dropdownFixed;
      metrics.dropdownZIndex = dropdownZIndex;
      metrics.dropdownCleanAncestors = dropdownCleanAncestors;
      metrics.dimToolbarClean = dimToolbarClean;
      if (sidebarMonths !== 12) {
        failed = true;
        results.push(`geometry: sidebarMonths=${sidebarMonths} !== 12`);
      }
      if (headerOverflow) {
        failed = true;
        results.push("geometry: header horizontal overflow detected");
      }
      if (!dropdownFixed || dropdownZIndex < 9000 || !dropdownCleanAncestors || !dimToolbarClean) {
        failed = true;
        results.push(`dropdown: stacking check failed (fixed=${dropdownFixed}, z=${dropdownZIndex}, cleanAnc=${dropdownCleanAncestors}, dimClean=${dimToolbarClean})`);
      }

      // 2) 概览页签 + 测量净资产主卡高度
      await view.switchTabAsync("overview");
      await nextFrame();
      const heroEl = contentEl.querySelector(".suiji-hero-card") as HTMLElement | null;
      const heroHeight = heroEl ? Math.round(heroEl.getBoundingClientRect().height) : 0;
      metrics.heroHeight = heroHeight;
      results.push(`overview: OK (heroHeight=${heroHeight}px)`);
      if (heroHeight > 0 && heroHeight < 120) {
        failed = true;
        results.push(`geometry: hero card squashed (${heroHeight}px < 120px)`);
      }

      // 3) 报表页签 + 遍历全部 10 个子报表
      await view.switchTabAsync("reports");
      await nextFrame();
      const repTabs = Array.from(contentEl.querySelectorAll(".suiji-manage-tabs button")) as HTMLButtonElement[];
      for (const tab of repTabs) tab.click();
      metrics.reportTabs = repTabs.length;
      results.push(`reports: OK (tabs=${repTabs.length})`);

      // 4) 日历页签
      await view.switchTabAsync("calendar");
      await nextFrame();
      const calCells = contentEl.querySelectorAll(".suiji-calendar-cell").length;
      metrics.calendarCells = calCells;
      results.push(`calendar: OK (cells=${calCells})`);

      // 5) 手机端 390×844 全四页签无裁切/无溢出 + 液态玻璃 FAB 实机检测
      host.style.width = "390px";
      host.style.height = "844px";
      contentEl.style.width = "390px";
      contentEl.style.height = "844px";
      contentEl.addClass("is-mobile");
      const mobileTabs: Record<string, string> = {};
      let mobileHeaderOverflow = false;
      let mobileBodyOverflow = false;
      let mobileViewTabCols = 0;
      let mobileFabGlass = false;
      const mobileOffenders: string[] = [];

      for (const tabName of ["ledger", "overview", "reports", "calendar"] as const) {
        await view.switchTabAsync(tabName);
        await nextFrame();
        const hostRight = host.getBoundingClientRect().right;
        const mHeader = contentEl.querySelector(".suiji-dash-header") as HTMLElement | null;
        const mBody = contentEl.querySelector(".suiji-dash-body") as HTMLElement | null;
        const hOver = mHeader ? mHeader.scrollWidth > mHeader.clientWidth + 2 : false;
        const bOver = mBody ? mBody.scrollWidth > mBody.clientWidth + 2 : false;
        let clipped = false;
        const checkSelectors = [".suiji-dash-body", ".suiji-hero-card", ".suiji-card", ".suiji-report-filterbar", ".suiji-calendar-grid"];
        for (const sel of checkSelectors) {
          contentEl.querySelectorAll(sel).forEach((node) => {
            const r = (node as HTMLElement).getBoundingClientRect().right;
            if (r > hostRight + 2) {
              clipped = true;
              mobileOffenders.push(`${tabName}:${sel}(r=${Math.round(r)}>${Math.round(hostRight)})`);
            }
          });
        }
        if (bOver && mBody) {
          const cw = mBody.clientWidth;
          mBody.querySelectorAll("*").forEach((node) => {
            const el = node as HTMLElement;
            if (el.scrollWidth > cw + 4 && mobileOffenders.length < 8) {
              mobileOffenders.push(`${tabName}:${el.className || el.tagName}(sw=${el.scrollWidth}>${cw})`);
            }
          });
        }
        if (tabName === "ledger") {
          const mobViewTabs = contentEl.querySelector(".suiji-view-tabs") as HTMLElement | null;
          const mobTabColsRaw = mobViewTabs ? getComputedStyle(mobViewTabs).gridTemplateColumns : "";
          mobileViewTabCols = mobTabColsRaw ? mobTabColsRaw.split(/\s+/).filter(Boolean).length : 0;
          const fabEl = contentEl.querySelector(".suiji-mobile-fab") as HTMLElement | null;
          if (fabEl) {
            const fcs = getComputedStyle(fabEl);
            const hasGlass = Boolean(fcs.backdropFilter && fcs.backdropFilter !== "none");
            const hasSvg = Boolean(fabEl.querySelector("svg"));
            mobileFabGlass = hasGlass && hasSvg;
          }
        }
        if (hOver) mobileHeaderOverflow = true;
        if (bOver || clipped) mobileBodyOverflow = true;
        mobileTabs[tabName] = (!hOver && !bOver && !clipped) ? "OK" : `FAIL(h=${hOver},b=${bOver},c=${clipped})`;
      }

      metrics.mobileHeaderOverflow = mobileHeaderOverflow;
      metrics.mobileBodyOverflow = mobileBodyOverflow;
      metrics.mobileViewTabCols = mobileViewTabCols;
      metrics.mobileTabs = mobileTabs;
      metrics.mobileFabGlass = mobileFabGlass;
      if (mobileOffenders.length) metrics.mobileOverflowEl = mobileOffenders.join("; ");
      results.push(`mobile: OK (tabs=${JSON.stringify(mobileTabs)}, tabCols=${mobileViewTabCols}, fabGlass=${mobileFabGlass})`);
      if (mobileHeaderOverflow || mobileBodyOverflow || mobileViewTabCols !== 3 || !mobileFabGlass) {
        failed = true;
        results.push(`mobile: layout issue (tabs=${JSON.stringify(mobileTabs)}, tabCols=${mobileViewTabCols}, fabGlass=${mobileFabGlass}, offenders=${mobileOffenders.join("; ")})`);
      }
    } catch (error) {
      failed = true;
      results.push(`selfcheck: ${String(error)}${error instanceof Error ? ` | ${error.stack?.split("\n").slice(0, 3).join(" ")}` : ""}`);
    } finally {
      host.remove();
    }

    // 仅在手动触发、检测失败或指标/版本较上次有变化时写盘，避免每次打开无意义触发网盘同步
    try {
      const adapter = this.app.vault.adapter;
      if (adapter?.write) {
        const bdir = normalizePath(`${this.store.folder}/.backups`);
        if (adapter.mkdir && adapter.exists && !(await adapter.exists(bdir))) await adapter.mkdir(bdir);
        const snapshotPath = normalizePath(`${bdir}/selfcheck-v${PLUGIN_VERSION}.json`);
        const comparableOf = (obj: Record<string, unknown>): string => {
          const { timestamp: _ts, results: _res, ...rest } = obj;
          return JSON.stringify(rest);
        };
        let shouldWrite = showNotice || failed || !(adapter.exists && await adapter.exists(snapshotPath));
        if (!shouldWrite && adapter.read) {
          try {
            const prev = JSON.parse(await adapter.read(snapshotPath)) as Record<string, unknown>;
            if (comparableOf(prev) !== comparableOf({ ...metrics, failed })) shouldWrite = true;
          } catch {
            shouldWrite = true;
          }
        }
        if (shouldWrite) {
          await adapter.write(snapshotPath, JSON.stringify({ ...metrics, failed, results }, null, 2));
        }
      }
    } catch { /* ignore */ }

    if (failed) {
      const logPath = normalizePath(`${this.store.folder}/_suiji-selfcheck.log`);
      try { await this.app.vault.adapter.write(logPath, results.join("\n")); } catch { /* ignore */ }
    }
    if (showNotice) {
      const brief = results.map((line) => line.split("|")[0]).join("；");
      new Notice(brief.slice(0, 300), 10000);
    }
  }

  scheduleRefresh(): void {
    window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refreshDashboards(), 300);
  }

  async reloadLedgerAndViews(): Promise<void> {
    await this.loadLedgerConfig(this.activeLedger());
    this.store.invalidate();
    await this.refreshDashboards();
    this.notice("账本数据与视图已刷新");
  }

  // ================= 货币、语义配色与便捷入口 =================

  currencySymbol(): string {
    const cur = this.settings?.currency?.trim();
    if (cur) return cur;
    return codeCurrencySymbol(this.settings?.finance?.baseCurrency || "CNY").trim() || "¥";
  }

  applySemanticColors(root?: HTMLElement): void {
    const target = root ?? document.body;
    target.style.setProperty("--suiji-income", this.settings.incomeColor || "#ea580c");
    target.style.setProperty("--suiji-expense", this.settings.expenseColor || "#059669");
  }

  semanticColor(type: string): string {
    const effect = this.store.typeEffect(type);
    if (effect === "positive") return this.settings.incomeColor;
    if (effect === "negative") return this.settings.expenseColor;
    return "var(--text-normal)";
  }

  openCsvExporter(month = currentMonth(), filteredIds?: string[]): void {
    void this.store.exportCsv(filteredIds?.length ? { ids: filteredIds } : { month }).then((file) => this.notice(`已导出：${file.path}`));
  }

  openPeriodStats(_month?: string): void {
    new SuiJiReportsModal(this.app, this).open();
  }

  // ================= 图标位置 =================

  private restoreRibbonPosition(): void {
    if (Platform.isMobile) return;
    const icon = this.ribbonIconEl;
    const parent = icon?.parentElement;
    const position = this.settings.ribbonPosition;
    if (!icon || !parent || !Number.isInteger(position) || position < 0) return;
    const siblings = Array.from(parent.children).filter((element): element is HTMLElement => element.instanceOf(HTMLElement) && element !== icon);
    const reference = siblings[Math.min(position, siblings.length)];
    if (reference) parent.insertBefore(icon, reference);
    else parent.appendChild(icon);
  }

  private captureRibbonPosition(): void {
    if (Platform.isMobile) return;
    const icon = this.ribbonIconEl;
    const parent = icon?.parentElement;
    if (!icon || !parent) return;
    const position = Array.from(parent.children).indexOf(icon);
    if (position < 0 || position === this.settings.ribbonPosition) return;
    this.settings.ribbonPosition = position;
    void this.saveSettingsQuietly();
  }
}

// ================= 账本切换弹窗 =================

export class LedgerSwitchModal extends Modal {
  constructor(app: App, private readonly plugin: BookkeepingPlugin) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("bookkeeping-modal");
    this.setTitle("切换账本");
    const content = this.contentEl;
    for (const ledger of this.plugin.settings.ledgers) {
      const row = content.createDiv({ cls: "bookkeeping-ledger-row" });
      const active = ledger.id === this.plugin.settings.activeLedgerId;
      row.createSpan({ text: `${ledger.name}（${ledger.folder}）${active ? " · 当前" : ""}` });
      if (!active) {
        row.createEl("button", { cls: "mod-cta", text: "切换" }).addEventListener("click", () => {
          void this.plugin.switchLedger(ledger.id).then(() => this.close());
        });
      }
    }
    content.createDiv({ cls: "bookkeeping-modal-actions" }).createEl("button", { text: "关闭" }).addEventListener("click", () => this.close());
  }
  onClose(): void { this.contentEl.empty(); }
}

// ================= CSV 导入弹窗 =================

class CsvImportModal extends Modal {
  constructor(app: App, private readonly plugin: BookkeepingPlugin, private readonly name: string, private readonly text: string) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("bookkeeping-modal");
    this.setTitle(`导入CSV：${this.name}`);
    const content = this.contentEl;
    try {
      const metadata = this.plugin.store.inspectCsvMetadata(this.text);
      content.createEl("p", { text: `共 ${metadata.rowCount} 行数据，列：${metadata.columns.join("、")}` });
      const actions = content.createDiv({ cls: "bookkeeping-modal-actions" });
      actions.createEl("button", { cls: "mod-cta", text: "开始导入" }).addEventListener("click", () => { void this.run(); });
      actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    } catch (error) {
      content.createEl("p", { text: errorMessageZh(error) });
    }
  }
  private async run(): Promise<void> {
    try {
      const result = await this.plugin.store.importCsv(this.text);
      this.plugin.notice(`导入完成：新增 ${result.added} 笔，跳过 ${result.skipped} 笔，失败 ${result.failed.length} 笔`);
      await this.plugin.flushLedgerConfig();
      await this.plugin.saveSettingsQuietly();
      await this.plugin.refreshDashboards();
      this.close();
    } catch (error) { this.plugin.notice(errorMessageZh(error)); }
  }
  onClose(): void { this.contentEl.empty(); }
}

// ================= 随手记导出弹窗 =================

export class SuiJiExportModal extends Modal {
  constructor(app: App, private readonly plugin: BookkeepingPlugin) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("bookkeeping-modal");
    this.setTitle("导出随手记格式（XLS）");
    const content = this.contentEl;
    const options = { month: currentMonth(), all: false };
    const row = content.createDiv({ cls: "bookkeeping-export-row" });
    row.createSpan({ text: "范围：" });
    const monthInput = row.createEl("input", { type: "month", value: options.month });
    monthInput.addEventListener("input", () => { options.month = monthInput.value; });
    const allToggle = row.createEl("label");
    const checkbox = allToggle.createEl("input", { type: "checkbox" });
    checkbox.addEventListener("change", () => { options.all = checkbox.checked; monthInput.disabled = checkbox.checked; });
    allToggle.appendText(" 全部账目");
    content.createEl("p", { text: "导出的 XLS 与随手记官方导出格式一致（支出/收入/转账/余额变更/债权变更五个工作表），可直接用 Excel 查看或回传随手记。" });
    const actions = content.createDiv({ cls: "bookkeeping-modal-actions" });
    actions.createEl("button", { cls: "mod-cta", text: "导出XLS" }).addEventListener("click", () => { void this.run(options); });
    actions.createEl("button", { text: "导出CSV" }).addEventListener("click", () => { void this.runCsv(options); });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
  }
  private async run(options: { month: string; all: boolean }): Promise<void> {
    try {
      const file = await this.plugin.store.exportSuiJiXls(options.all ? undefined : { month: options.month });
      this.plugin.notice(`已导出：${file.path}`);
      await this.app.workspace.getLeaf(false).openFile(file);
      this.close();
    } catch (error) { this.plugin.notice(errorMessageZh(error)); }
  }
  private async runCsv(options: { month: string; all: boolean }): Promise<void> {
    try {
      const file = await this.plugin.store.exportCsv(options.all ? undefined : { month: options.month });
      this.plugin.notice(`已导出：${file.path}`);
      await this.app.workspace.getLeaf(false).openFile(file);
      this.close();
    } catch (error) { this.plugin.notice(errorMessageZh(error)); }
  }
  onClose(): void { this.contentEl.empty(); }
}

export { setIcon, isHexColor, currentTime };
