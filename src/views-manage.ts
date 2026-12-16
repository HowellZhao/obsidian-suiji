// 管理中心：账户 / 分类·成员·商家·项目(重命名+图标配色+笔数+弹窗确认) / 汇率 / 预算 / 周期账 / 借贷 / 模板 / 账本与AI
import { App, Modal, Notice } from "obsidian";
import type BookkeepingPlugin from "./main";
import {
  ACCOUNT_GROUPS,
  type AccountConfig,
  type AccountGroup,
  type RecurringRule,
  type Transaction,
  type TransactionDraft
} from "./types";
import { errorMessageZh, formatMoney, roundMoney, today, uniqueStrings } from "./utils";
import { dueOccurrences, latestRates, nextOccurrence } from "./finance";
import { ConfirmModal, currencySymbol, fmtMoney } from "./ui-kit";
import {
  categoryIconKey,
  defaultIconForCategory,
  getCustomCategoryIcon,
  ICON_CATALOG,
  ICON_COLOR_SWATCHES,
  iconNameForCategory,
  type IconName,
  setCustomCategoryIcons,
  svgIcon
} from "./icons";
import type { AccountBalanceInfo } from "./engine";

export type ManagePage = "accounts" | "categories" | "rates" | "budget" | "recurring" | "debts" | "templates" | "ledgers";
type CategorySubTab = "expense" | "income" | "members" | "stores" | "projects";

const PAGE_LABELS: Record<ManagePage, string> = {
  accounts: "账户",
  categories: "分类·成员",
  rates: "汇率",
  budget: "预算",
  recurring: "周期账",
  debts: "借贷",
  templates: "模板",
  ledgers: "账本·AI"
};

const CURRENCIES = ["CNY", "SAR", "USD", "EUR", "AED", "MMK", "PKR", "GBP", "JPY", "HKD", "KRW", "RUB", "AUD", "CAD", "SGD", "CHF"];

function isExpenseLikeType(type: string): boolean {
  return type !== "收入" && !["转账", "余额变更", "债权变更", "借入", "借出", "还款", "收债"].includes(type);
}

interface TaxonomyUsageCounts {
  expenseCat: Map<string, number>;
  expenseSub: Map<string, number>;
  incomeCat: Map<string, number>;
  incomeSub: Map<string, number>;
  member: Map<string, number>;
  store: Map<string, number>;
  project: Map<string, number>;
  account: Map<string, number>;
}

function computeUsageCounts(items: Transaction[]): TaxonomyUsageCounts {
  const counts: TaxonomyUsageCounts = {
    expenseCat: new Map(),
    expenseSub: new Map(),
    incomeCat: new Map(),
    incomeSub: new Map(),
    member: new Map(),
    store: new Map(),
    project: new Map(),
    account: new Map()
  };
  const inc = (map: Map<string, number>, key: string): void => {
    if (key) map.set(key, (map.get(key) ?? 0) + 1);
  };
  for (const item of items) {
    if (item.type === "收入") {
      inc(counts.incomeCat, item.category);
      if (item.category && item.subcategory) inc(counts.incomeSub, `${item.category}::${item.subcategory}`);
    } else if (isExpenseLikeType(item.type)) {
      inc(counts.expenseCat, item.category);
      if (item.category && item.subcategory) inc(counts.expenseSub, `${item.category}::${item.subcategory}`);
    }
    inc(counts.member, item.member);
    inc(counts.store, item.store);
    inc(counts.project, item.project);
    inc(counts.account, item.account);
    if (item.targetAccount && item.targetAccount !== item.account) {
      inc(counts.account, item.targetAccount);
    }
  }
  return counts;
}

export class ManageModal extends Modal {
  private page: ManagePage;
  private categorySubTab: CategorySubTab = "expense";
  private categorySearch = "";
  private budgetMonth = today().slice(0, 7);
  private liveQuotes: Record<string, { rate: number; date: string; source: string }> = {};
  private editingTemplateId: string | null = null;

  constructor(app: App, private readonly plugin: BookkeepingPlugin, page: ManagePage) {
    super(app);
    this.page = page;
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-manage-modal"]);
    this.render();
  }

  onClose(): void { this.contentEl.empty(); }

  private render(): void {
    const content = this.contentEl;
    content.empty();
    this.setTitle("Suiji 管理中心");
    const tabs = content.createDiv({ cls: "suiji-manage-tabs" });
    for (const page of Object.keys(PAGE_LABELS) as ManagePage[]) {
      const tab = tabs.createEl("button", { text: PAGE_LABELS[page] });
      tab.toggleClass("is-active", page === this.page);
      tab.addEventListener("click", () => { this.page = page; this.render(); });
    }
    const body = content.createDiv({ cls: "suiji-manage-body" });
    if (this.page === "accounts") void this.renderAccounts(body);
    else if (this.page === "categories") void this.renderCategories(body);
    else if (this.page === "rates") this.renderRates(body);
    else if (this.page === "budget") void this.renderBudget(body);
    else if (this.page === "recurring") this.renderRecurring(body);
    else if (this.page === "debts") void this.renderDebts(body);
    else if (this.page === "templates") this.renderTemplates(body);
    else if (this.page === "ledgers") this.renderLedgers(body);
  }

  private async save(): Promise<void> {
    this.plugin.store.invalidateEngine();
    setCustomCategoryIcons(this.plugin.settings.categoryIcons);
    await this.plugin.saveSettingsQuietly();
    await this.plugin.flushLedgerConfig();
    await this.plugin.refreshDashboards();
    this.plugin.scheduleAiSync(false);
  }

  // ================= 1. 账户（原币+RMB + 一键校准 + 全局改名 + 弹窗确认） =================

  private async renderAccounts(body: HTMLElement): Promise<void> {
    const settings = this.plugin.settings;
    const baseCur = settings.finance.baseCurrency || "CNY";
    const [engine, allItems] = await Promise.all([
      this.plugin.store.engine(),
      this.plugin.store.list()
    ]);
    const balances: Map<string, AccountBalanceInfo> = engine.accountBalancesAt(today());
    const usage = computeUsageCounts(allItems);

    const toolbar = body.createDiv({ cls: "suiji-manage-toolbar" });
    toolbar.createSpan({ cls: "suiji-muted", text: `共 ${settings.accounts.length} 个账户，点击按钮可新增、校准或编辑。` });
    toolbar.createEl("button", { cls: "mod-cta", text: "+ 新增账户" }).addEventListener("click", () => {
      new AccountEditorModal(this.app, this.plugin, null, 0, async () => {
        await this.save();
        this.render();
      }).open();
    });

    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["账户", "账户组", "币种", "原币余额", `折合 ${baseCur}`, "状态", "操作"]) header.createEl("th", { text: label });

    for (const account of settings.accounts) {
      const info = balances.get(account.name);
      const cur = account.currency ?? baseCur;
      const native = info?.native ?? 0;
      const base = info?.base ?? 0;
      const accCount = usage.account.get(account.name) ?? 0;

      const row = table.createEl("tr");
      const nameTd = row.createEl("td");
      nameTd.createSpan({ text: account.name });
      const badge = nameTd.createSpan({ cls: "suiji-usage-pill", text: `${accCount}笔` });
      if (accCount === 0) badge.addClass("is-zero");
      row.createEl("td", { text: account.group ?? "现金账户" });
      row.createEl("td", { text: cur });
      row.createEl("td", { text: `${currencySymbol(cur)}${fmtMoney(native)}` });
      row.createEl("td", { text: fmtMoney(base) });

      const visibleTd = row.createEl("td");
      visibleTd.createEl("button", { text: account.hidden ? "已隐藏" : "显示" }).addEventListener("click", () => {
        const nextHidden = !account.hidden;
        new ConfirmModal(
          this.app,
          `确定将账户「${account.name}」设为「${nextHidden ? "隐藏" : "显示"}」？`,
          () => {
            account.hidden = nextHidden;
            void this.save().then(() => this.render());
          },
          { title: "切换账户显示状态", confirmText: nextHidden ? "确认隐藏" : "确认显示", danger: false }
        ).open();
      });

      const actions = row.createEl("td");
      actions.createEl("button", { text: "⚖ 校准" }).addEventListener("click", () => {
        new AccountCalibrateModal(this.app, this.plugin, account, native, cur, () => this.render()).open();
      });
      actions.createEl("button", { text: "编辑" }).addEventListener("click", () => {
        new AccountEditorModal(this.app, this.plugin, account, accCount, async () => {
          await this.save();
          this.render();
        }).open();
      });
      actions.createEl("button", { cls: "mod-warning", text: "删除" }).addEventListener("click", () => {
        new ConfirmModal(
          this.app,
          `确定从账户列表删除「${account.name}」？`,
          () => {
            settings.accounts = settings.accounts.filter((item) => item.name !== account.name);
            if (settings.defaultAccount === account.name) {
              settings.defaultAccount = settings.accounts[0]?.name ?? "";
            }
            void this.save().then(() => {
              this.plugin.notice(`已删除账户「${account.name}」`);
              this.render();
            });
          },
          {
            title: "删除账户确认",
            detail: `该账户共有 ${accCount} 笔历史记录（当前余额 ${fmtMoney(native)} ${cur}）。删除仅移除账户配置，不会删除历史 CSV 流水，但资产总计将不再计入该账户。`,
            confirmText: "确认删除"
          }
        ).open();
      });
    }
    body.createEl("p", { cls: "suiji-muted", text: "提示：点击「⚖ 校准」可输入当前实际余额，自动计算差额并经确认后生成一笔“余额变更”账目。" });
  }

  // ================= 2. 分类 / 成员 / 商家 / 项目 =================

  private async renderCategories(body: HTMLElement): Promise<void> {
    const settings = this.plugin.settings;
    const allItems = await this.plugin.store.list();
    const usage = computeUsageCounts(allItems);

    const subtabDefs: Array<{ id: CategorySubTab; label: string; count: number }> = [
      { id: "expense", label: "支出分类", count: settings.categories.length },
      { id: "income", label: "收入分类", count: settings.incomeCategories.length },
      { id: "members", label: "成员", count: settings.members.length },
      { id: "stores", label: "商家", count: settings.stores.length },
      { id: "projects", label: "项目", count: settings.projects.length }
    ];

    const subtabs = body.createDiv({ cls: "suiji-manage-subtabs" });
    for (const def of subtabDefs) {
      const btn = subtabs.createEl("button", { text: `${def.label} (${def.count})` });
      btn.toggleClass("is-active", this.categorySubTab === def.id);
      btn.addEventListener("click", () => {
        this.categorySubTab = def.id;
        this.render();
      });
    }

    const toolbar = body.createDiv({ cls: "suiji-manage-toolbar" });
    const searchInput = toolbar.createEl("input", {
      type: "text",
      cls: "suiji-manage-search",
      placeholder: "搜索分类、二级分类、成员、商家或项目…",
      value: this.categorySearch
    });
    searchInput.addEventListener("input", () => {
      this.categorySearch = searchInput.value;
      renderList();
    });

    const addLabelMap: Record<CategorySubTab, string> = {
      expense: "+ 新增支出分类",
      income: "+ 新增收入分类",
      members: "+ 新增成员",
      stores: "+ 新增商家",
      projects: "+ 新增项目"
    };

    const addBtn = toolbar.createEl("button", { cls: "mod-cta", text: addLabelMap[this.categorySubTab] });
    addBtn.addEventListener("click", () => {
      if (this.categorySubTab === "expense" || this.categorySubTab === "income") {
        new CategoryEditorModal(
          this.app,
          this.plugin,
          { mode: "create-cat", scope: this.categorySubTab },
          usage,
          async () => { await this.save(); this.render(); }
        ).open();
      } else {
        new DimensionItemModal(
          this.app,
          this.plugin,
          { kind: this.categorySubTab, oldName: "" },
          0,
          async () => { await this.save(); this.render(); }
        ).open();
      }
    });

    const listContainer = body.createDiv({ cls: "suiji-manage-subarea" });

    const renderList = (): void => {
      listContainer.empty();
      const kw = this.categorySearch.trim().toLowerCase();

      if (this.categorySubTab === "expense" || this.categorySubTab === "income") {
        const scope = this.categorySubTab;
        const typeStr = scope === "income" ? "收入" : "支出";
        const catList = scope === "expense" ? settings.categories : settings.incomeCategories;
        const catCountMap = scope === "expense" ? usage.expenseCat : usage.incomeCat;
        const subCountMap = scope === "expense" ? usage.expenseSub : usage.incomeSub;

        let shown = 0;
        for (const category of catList) {
          const subs = settings.subcategories?.[`${scope}:${category}`] ?? [];
          const catMatch = !kw || category.toLowerCase().includes(kw);
          const matchedSubs = kw && !catMatch ? subs.filter((s) => s.toLowerCase().includes(kw)) : subs;
          if (kw && !catMatch && matchedSubs.length === 0) continue;
          shown++;

          const catUsage = catCountMap.get(category) ?? 0;
          const catSpec = iconNameForCategory(category, "", typeStr);

          const card = listContainer.createDiv({ cls: "suiji-cat-card" });
          const head = card.createDiv({ cls: "suiji-cat-card-head" });

          const badgeBtn = head.createEl("button", {
            cls: "suiji-cat-badge-btn",
            attr: { title: "点击更换图标、配色或重命名", type: "button" }
          });
          badgeBtn.style.setProperty("--cat-color", catSpec.color);
          badgeBtn.append(svgIcon(catSpec.icon, 18));
          badgeBtn.addEventListener("click", () => {
            new CategoryEditorModal(
              this.app,
              this.plugin,
              { mode: "edit-cat", scope, oldName: category },
              usage,
              async () => { await this.save(); this.render(); }
            ).open();
          });

          const info = head.createDiv({ cls: "suiji-cat-card-info" });
          const titleRow = info.createDiv({ cls: "suiji-cat-card-title-row" });
          titleRow.createSpan({ cls: "suiji-cat-card-title", text: category });
          const usagePill = titleRow.createSpan({ cls: "suiji-usage-pill", text: `${catUsage} 笔` });
          if (catUsage === 0) usagePill.addClass("is-zero");
          if (getCustomCategoryIcon(scope, category)) {
            titleRow.createSpan({ cls: "suiji-custom-tag", text: "自定义图标" });
          }
          info.createDiv({
            cls: "suiji-cat-card-meta",
            text: `${subs.length} 个二级分类${category === (scope === "expense" ? settings.defaultCategory : settings.defaultIncomeCategory) ? " · 默认分类" : ""}`
          });

          const actions = head.createDiv({ cls: "suiji-cat-card-actions" });
          actions.createEl("button", { text: "图标/改名" }).addEventListener("click", () => {
            new CategoryEditorModal(
              this.app,
              this.plugin,
              { mode: "edit-cat", scope, oldName: category },
              usage,
              async () => { await this.save(); this.render(); }
            ).open();
          });
          actions.createEl("button", { text: "+ 二级" }).addEventListener("click", () => {
            new CategoryEditorModal(
              this.app,
              this.plugin,
              { mode: "create-sub", scope, parentCategory: category },
              usage,
              async () => { await this.save(); this.render(); }
            ).open();
          });
          actions.createEl("button", { cls: "mod-warning", text: "删除" }).addEventListener("click", () => {
            new ConfirmModal(
              this.app,
              `确定删除${scope === "expense" ? "支出" : "收入"}一级分类「${category}」？`,
              () => {
                this.deletePrimaryCategory(scope, category);
                void this.save().then(() => {
                  this.plugin.notice(`已删除分类「${category}」`);
                  this.render();
                });
              },
              {
                title: "删除分类确认",
                detail: `该分类及其下 ${subs.length} 个二级分类共有 ${catUsage} 笔历史账目。删除仅从分类列表移除，历史流水记录会完整保留。`,
                confirmText: "确认删除"
              }
            ).open();
          });

          const subWrap = card.createDiv({ cls: "suiji-sub-chip-list" });
          if (matchedSubs.length === 0) {
            subWrap.createSpan({ cls: "suiji-muted", text: "暂无二级分类，点击右侧「+ 二级」添加" });
          } else {
            for (const subName of matchedSubs) {
              const subUsage = subCountMap.get(`${category}::${subName}`) ?? 0;
              const subSpec = iconNameForCategory(category, subName, typeStr);
              const hasCustomSub = Boolean(getCustomCategoryIcon(scope, category, subName));

              const chip = subWrap.createDiv({ cls: "suiji-sub-chip" });
              if (hasCustomSub) chip.addClass("has-custom-icon");

              const editTrigger = chip.createEl("button", {
                cls: "suiji-sub-chip-main",
                attr: { type: "button", title: hasCustomSub ? "已自定义图标 · 点击编辑或改名" : "继承一级图标 · 点击编辑或改名" }
              });
              const dot = editTrigger.createSpan({ cls: "suiji-sub-chip-dot" });
              dot.style.setProperty("--cat-color", subSpec.color);
              dot.append(svgIcon(subSpec.icon, 13));
              editTrigger.createSpan({ cls: "suiji-sub-chip-name", text: subName });
              const cnt = editTrigger.createSpan({ cls: "suiji-sub-chip-count", text: String(subUsage) });
              if (subUsage === 0) cnt.addClass("is-zero");
              editTrigger.addEventListener("click", () => {
                new CategoryEditorModal(
                  this.app,
                  this.plugin,
                  { mode: "edit-sub", scope, parentCategory: category, oldName: subName },
                  usage,
                  async () => { await this.save(); this.render(); }
                ).open();
              });

              const delBtn = chip.createEl("button", {
                cls: "suiji-sub-chip-del",
                text: "×",
                attr: { type: "button", title: `删除二级分类「${subName}」` }
              });
              delBtn.addEventListener("click", () => {
                new ConfirmModal(
                  this.app,
                  `确定删除「${category} → ${subName}」？`,
                  () => {
                    this.deleteSubcategory(scope, category, subName);
                    void this.save().then(() => {
                      this.plugin.notice(`已删除二级分类「${subName}」`);
                      this.render();
                    });
                  },
                  {
                    title: "删除二级分类确认",
                    detail: `该二级分类在历史账目中共使用 ${subUsage} 笔。删除仅移除配置选项，不会删除历史流水数据。`,
                    confirmText: "确认删除"
                  }
                ).open();
              });
            }
          }
        }
        if (shown === 0) {
          listContainer.createEl("p", { cls: "suiji-muted", text: kw ? `未找到匹配「${this.categorySearch}」的分类` : "暂无分类，点击上方按钮新增" });
        }
      } else {
        const dimKind = this.categorySubTab;
        const dimLabel = dimKind === "members" ? "成员" : dimKind === "stores" ? "商家" : "项目";
        const countMap = dimKind === "members" ? usage.member : dimKind === "stores" ? usage.store : usage.project;
        const rawList = (dimKind === "members" ? settings.members : dimKind === "stores" ? settings.stores : settings.projects) as string[];
        const filtered = kw ? rawList.filter((item) => item.toLowerCase().includes(kw)) : rawList;

        const dimList = listContainer.createDiv({ cls: "suiji-dim-list" });
        for (const itemName of filtered) {
          const itemCount = countMap.get(itemName) ?? 0;
          const row = dimList.createDiv({ cls: "suiji-dim-row" });
          const left = row.createDiv({ cls: "suiji-dim-row-left" });
          left.createSpan({ cls: "suiji-dim-name", text: itemName });
          const pill = left.createSpan({ cls: "suiji-usage-pill", text: `${itemCount} 笔` });
          if (itemCount === 0) pill.addClass("is-zero");

          const right = row.createDiv({ cls: "suiji-dim-row-actions" });
          right.createEl("button", { text: "重命名" }).addEventListener("click", () => {
            new DimensionItemModal(
              this.app,
              this.plugin,
              { kind: dimKind, oldName: itemName },
              itemCount,
              async () => { await this.save(); this.render(); }
            ).open();
          });
          right.createEl("button", { cls: "mod-warning", text: "删除" }).addEventListener("click", () => {
            new ConfirmModal(
              this.app,
              `确定删除${dimLabel}「${itemName}」？`,
              () => {
                if (dimKind === "members") settings.members = settings.members.filter((x) => x !== itemName);
                else if (dimKind === "stores") settings.stores = settings.stores.filter((x) => x !== itemName);
                else settings.projects = settings.projects.filter((x) => x !== itemName);
                void this.save().then(() => {
                  this.plugin.notice(`已删除${dimLabel}「${itemName}」`);
                  this.render();
                });
              },
              {
                title: `删除${dimLabel}确认`,
                detail: `该${dimLabel}共关联 ${itemCount} 笔历史账目。删除仅从下拉列表移除，历史流水记录不会受到影响。`,
                confirmText: "确认删除"
              }
            ).open();
          });
        }
        if (filtered.length === 0) {
          dimList.createEl("p", { cls: "suiji-muted", text: kw ? `未找到匹配「${this.categorySearch}」的${dimLabel}` : `暂无${dimLabel}，点击上方按钮新增` });
        }
      }
    };

    renderList();
  }

  private deletePrimaryCategory(scope: "expense" | "income", category: string): void {
    const settings = this.plugin.settings;
    if (scope === "expense") {
      settings.categories = settings.categories.filter((item) => item !== category);
      delete settings.categoryCodes[category];
      if (settings.defaultCategory === category) settings.defaultCategory = settings.categories[0] ?? "未分类";
    } else {
      settings.incomeCategories = settings.incomeCategories.filter((item) => item !== category);
      delete settings.incomeCategoryCodes[category];
      if (settings.defaultIncomeCategory === category) settings.defaultIncomeCategory = settings.incomeCategories[0] ?? "职业收入";
    }
    delete settings.subcategories[`${scope}:${category}`];
    if (settings.categoryIcons) {
      delete settings.categoryIcons[categoryIconKey(scope, category)];
      const subPrefix = `${scope}:${category}:`;
      for (const key of Object.keys(settings.categoryIcons)) {
        if (key.startsWith(subPrefix)) delete settings.categoryIcons[key];
      }
    }
  }

  private deleteSubcategory(scope: "expense" | "income", parentCategory: string, subName: string): void {
    const settings = this.plugin.settings;
    const key = `${scope}:${parentCategory}`;
    settings.subcategories[key] = (settings.subcategories[key] ?? []).filter((item) => item !== subName);
    if (settings.categoryIcons) {
      delete settings.categoryIcons[categoryIconKey(scope, parentCategory, subName)];
    }
  }

  // ================= 3. 汇率管理（全操作弹窗确认） =================

  private renderRates(body: HTMLElement): void {
    const settings = this.plugin.settings;
    const baseCur = settings.finance.baseCurrency || "CNY";
    const rates = settings.finance.rates;

    const usedCurrencies = new Set<string>();
    for (const acc of settings.accounts) {
      const c = acc.currency ?? baseCur;
      if (c !== baseCur) usedCurrencies.add(c);
    }
    for (const c of Object.keys(rates)) {
      if (c !== baseCur) usedCurrencies.add(c);
    }

    const topBar = body.createDiv({ cls: "suiji-manage-form" });
    const newCurSelect = topBar.createEl("select");
    for (const c of CURRENCIES.filter((x) => x !== baseCur)) newCurSelect.createEl("option", { text: c, value: c });
    const newRateInput = topBar.createEl("input", { type: "number", placeholder: "基准汇率", attr: { step: "0.000001", min: "0.000001" } });
    topBar.createEl("button", { text: "添加/设置币种汇率" }).addEventListener("click", () => {
      const code = newCurSelect.value;
      const r = Number(newRateInput.value);
      if (!Number.isFinite(r) || r <= 0) return void this.plugin.notice("请输入大于 0 的汇率");
      const oldRate = rates[code]?.rate;
      new ConfirmModal(
        this.app,
        `确定将 ${code} 基准汇率设置为 ${r}（1 ${code} = ${r} ${baseCur}）？`,
        () => {
          rates[code] = { rate: r, date: today(), source: "manual" };
          void this.save().then(() => {
            this.plugin.notice(`${code} 汇率已设置`);
            this.render();
          });
        },
        {
          title: "确认设置汇率",
          detail: oldRate ? `原基准汇率：${oldRate} → 新基准汇率：${r}` : `新增币种 ${code} 基准汇率，用于外币账户折算 ${baseCur}。`,
          confirmText: "确认保存",
          danger: false
        }
      ).open();
    });

    const fetchBtn = topBar.createEl("button", { cls: "mod-cta", text: "↻ 拉取实时参考汇率" });
    fetchBtn.addEventListener("click", () => {
      const list = [...usedCurrencies];
      if (!list.length) return void this.plugin.notice("暂无外币账户");
      fetchBtn.setText("拉取中…");
      fetchBtn.disabled = true;
      void latestRates(baseCur, list)
        .then((res) => {
          this.liveQuotes = res;
          this.plugin.notice(`已获取 ${Object.keys(res).length} 个币种实时参考汇率`);
          this.render();
        })
        .catch((err) => this.plugin.notice(errorMessageZh(err)))
        .finally(() => {
          fetchBtn.setText("↻ 拉取实时参考汇率");
          fetchBtn.disabled = false;
        });
    });

    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["外币", `基准汇率 (→ ${baseCur})`, "来源 / 更新日期", "实时参考汇率", "操作"]) header.createEl("th", { text: label });

    for (const code of [...usedCurrencies].sort()) {
      const entry = rates[code];
      const live = this.liveQuotes[code];
      const row = table.createEl("tr");
      row.createEl("td", { text: code });
      const rateCell = row.createEl("td");
      const rateInput = rateCell.createEl("input", { type: "number", value: String(entry?.rate ?? 1), attr: { step: "0.000001", style: "width:120px" } });
      row.createEl("td", { text: entry ? `${entry.source} · ${entry.date}` : "未配置（默认1）" });
      row.createEl("td", { text: live ? `${live.rate.toFixed(6)} (${live.date})` : "点击上方拉取" });
      const act = row.createEl("td");
      act.createEl("button", { text: "保存" }).addEventListener("click", () => {
        const r = Number(rateInput.value);
        if (!Number.isFinite(r) || r <= 0) return void this.plugin.notice("汇率无效");
        new ConfirmModal(
          this.app,
          `确定保存 ${code} 基准汇率为 ${r}？`,
          () => {
            rates[code] = { rate: r, date: today(), source: "manual" };
            void this.save().then(() => { this.plugin.notice(`${code} 基准汇率已更新为 ${r}`); this.render(); });
          },
          {
            title: "更新汇率确认",
            detail: `${entry ? `原汇率 ${entry.rate}` : "未配置"} → 新汇率 ${r}（仅影响外币资产余额折算，不改写历史流水成交汇率）。`,
            confirmText: "确认保存",
            danger: false
          }
        ).open();
      });
      if (live) {
        act.createEl("button", { cls: "mod-cta", text: "应用参考价" }).addEventListener("click", () => {
          const nextRate = Number(live.rate.toFixed(6));
          new ConfirmModal(
            this.app,
            `确定应用 ${code} 实时参考汇率 ${nextRate}？`,
            () => {
              rates[code] = { rate: nextRate, date: live.date, source: live.source };
              void this.save().then(() => { this.plugin.notice(`${code} 已更新为参考价 ${nextRate}`); this.render(); });
            },
            {
              title: "应用参考汇率确认",
              detail: `${entry ? `原汇率 ${entry.rate}` : "未配置"} → 实时价 ${nextRate}（${live.date}）`,
              confirmText: "确认应用",
              danger: false
            }
          ).open();
        });
      }
    }
    body.createEl("p", { cls: "suiji-muted", text: "说明：基准汇率用于折算概览与资产负债表的“当前外币账户余额”；每笔外币历史流水本身的折算金额已在记账时独立固化于 records.csv。" });
  }

  // ================= 4. 预算（全操作弹窗确认） =================

  private async renderBudget(body: HTMLElement): Promise<void> {
    const settings = this.plugin.settings;
    const month = this.budgetMonth;
    const items = await this.plugin.store.list();
    const engine = await this.plugin.store.engine();
    const [cycleFrom, cycleTo] = engine.cycleRangeForMonth(month);
    const used: Record<string, number> = {};
    for (const item of items) {
      if (item.date >= cycleFrom && item.date <= cycleTo && this.plugin.store.typeEffect(item.type) === "negative") {
        used[item.category] = roundMoney((used[item.category] ?? 0) + item.amount);
      }
    }
    const budget = settings.planning.budgetBases[month] ?? (settings.planning.budgetBases[month] = {});

    const bar = body.createDiv({ cls: "suiji-manage-form" });
    bar.createSpan({ text: (settings.monthStartDay || 1) > 1 ? `预算月份（周期 ${cycleFrom} ~ ${cycleTo}）：` : "预算月份：" });
    const monthPicker = bar.createEl("input", { type: "month", value: month });
    monthPicker.addEventListener("change", () => {
      if (monthPicker.value) { this.budgetMonth = monthPicker.value; this.render(); }
    });
    const lastMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 2, 1);
    const lastKey = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}`;
    bar.createEl("button", { text: "复制上月预算" }).addEventListener("click", () => {
      const source = settings.planning.budgetBases[lastKey] ?? {};
      const count = Object.keys(source).length;
      if (!count) return void this.plugin.notice(`${lastKey} 暂无预算可复制`);
      new ConfirmModal(
        this.app,
        `确定将 ${lastKey} 的 ${count} 项预算覆盖复制到 ${month}？`,
        () => {
          Object.assign(budget, JSON.parse(JSON.stringify(source)));
          void this.save().then(() => {
            this.plugin.notice(`已复制 ${lastKey} 预算至 ${month}`);
            this.render();
          });
        },
        { title: "复制预算确认", confirmText: "确认复制", danger: false }
      ).open();
    });
    bar.createEl("button", { cls: "mod-warning", text: "清空本月预算" }).addEventListener("click", () => {
      const activeCount = Object.keys(budget).length;
      if (!activeCount) return void this.plugin.notice(`${month} 当前未设置任何预算`);
      new ConfirmModal(
        this.app,
        `确定清空 ${month} 的全部 ${activeCount} 项分类预算？`,
        () => {
          settings.planning.budgetBases[month] = {};
          void this.save().then(() => {
            this.plugin.notice(`已清空 ${month} 预算`);
            this.render();
          });
        },
        { title: "清空预算确认", detail: "清空后该月份各分类预算上限将恢复为未设置状态。", confirmText: "确认清空" }
      ).open();
    });

    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["分类", "已用", "预算", "剩余", "使用率"]) header.createEl("th", { text: label });
    for (const category of settings.categories) {
      const row = table.createEl("tr");
      row.createEl("td", { text: category });
      const spend = used[category] ?? 0;
      row.createEl("td", { text: formatMoney(spend, "", settings.numberGrouping) });
      const inputCell = row.createEl("td");
      const oldVal = budget[category];
      const input = inputCell.createEl("input", { type: "number", value: String(oldVal ?? ""), attr: { placeholder: "未设预算", min: "0", step: "0.01" } });
      input.addEventListener("change", () => {
        const value = Number(input.value);
        const nextVal = value > 0 ? value : undefined;
        if (nextVal === oldVal) return;
        new ConfirmModal(
          this.app,
          nextVal
            ? `确定将「${category}」在 ${month} 的预算设为 ${formatMoney(nextVal, settings.currency, settings.numberGrouping)}？`
            : `确定清除「${category}」在 ${month} 的预算限制？`,
          () => {
            if (nextVal) budget[category] = nextVal;
            else delete budget[category];
            void this.save().then(() => this.render());
          },
          {
            title: "修改预算确认",
            detail: `原预算：${oldVal ? formatMoney(oldVal, settings.currency, settings.numberGrouping) : "未设置"} → 新预算：${nextVal ? formatMoney(nextVal, settings.currency, settings.numberGrouping) : "无限制"}`,
            confirmText: "确认保存",
            danger: !nextVal,
            onCancel: () => { input.value = String(oldVal ?? ""); }
          }
        ).open();
      });
      const remaining = (oldVal ?? 0) - spend;
      row.createEl("td", { text: oldVal ? formatMoney(remaining, "", settings.numberGrouping) : "—" });
      row.createEl("td", { text: oldVal ? `${Math.round(spend / oldVal * 100)}%` : "—" });
    }
  }

  // ================= 5. 周期账（弹窗新增 + 全操作确认） =================

  private renderRecurring(body: HTMLElement): void {
    const settings = this.plugin.settings;
    const rules = settings.finance.recurring;

    const toolbar = body.createDiv({ cls: "suiji-manage-toolbar" });
    toolbar.createSpan({ cls: "suiji-muted", text: `共 ${rules.length} 条周期账规则，所有新增与变更均需确认生效。` });
    toolbar.createEl("button", { cls: "mod-cta", text: "+ 新增周期账" }).addEventListener("click", () => {
      new RecurringAddModal(this.app, this.plugin, async () => {
        await this.save();
        this.render();
      }).open();
    });

    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["名称", "类型", "分类", "金额", "账户", "频率", "下次", "启用", "操作"]) header.createEl("th", { text: label });
    for (const rule of rules) {
      const row = table.createEl("tr");
      row.createEl("td", { text: rule.name });
      row.createEl("td", { text: rule.draft.type });
      row.createEl("td", { text: rule.draft.category || "—" });
      row.createEl("td", { text: formatMoney(rule.draft.amount, settings.currency, settings.numberGrouping) });
      row.createEl("td", { text: rule.draft.account + (rule.draft.type === "转账" ? `→${rule.draft.targetAccount}` : "") });
      row.createEl("td", { text: { daily: "每天", weekly: "每周", monthly: "每月", yearly: "每年" }[rule.frequency] ?? rule.frequency });
      row.createEl("td", { text: rule.nextDate });
      row.createEl("td").createEl("button", { text: rule.enabled ? "启用" : "停用" }).addEventListener("click", () => {
        const nextEnabled = !rule.enabled;
        new ConfirmModal(
          this.app,
          `确定${nextEnabled ? "启用" : "停用"}周期账「${rule.name}」？`,
          () => {
            rule.enabled = nextEnabled;
            void this.save().then(() => this.render());
          },
          { title: "切换周期账状态", confirmText: nextEnabled ? "确认启用" : "确认停用", danger: !nextEnabled }
        ).open();
      });
      const actions = row.createEl("td");
      actions.createEl("button", { text: "生成到今日" }).addEventListener("click", () => {
        const dates = dueOccurrences({ ...rule, nextDate: rule.nextDate, enabled: true }, today());
        if (!dates.length) return void this.plugin.notice("暂无到期待生成期次");
        new ConfirmModal(
          this.app,
          `确定将「${rule.name}」到期账目批量写入数据库？`,
          () => {
            void this.plugin.store.createMany(dates.map((date) => ({ ...rule.draft, date, time: "12:00" }))).then((created) => {
              const last = dates[dates.length - 1];
              if (last) rule.nextDate = nextOccurrence(rule, last);
              void this.save().then(() => {
                this.plugin.notice(`已生成 ${created.length} 笔账目`);
                this.render();
              });
            }).catch((error) => this.plugin.notice(errorMessageZh(error)));
          },
          {
            title: "生成周期账确认",
            detail: `即将生成 ${dates.length} 笔（${dates[0]} ~ ${dates[dates.length - 1]}），单笔 ${formatMoney(rule.draft.amount, settings.currency, settings.numberGrouping)}。`,
            confirmText: "确认入账",
            danger: false
          }
        ).open();
      });
      actions.createEl("button", { cls: "mod-warning", text: "删除" }).addEventListener("click", () => {
        new ConfirmModal(
          this.app,
          `确定删除周期账规则「${rule.name}」？`,
          () => {
            settings.finance.recurring = rules.filter((item) => item.id !== rule.id);
            void this.save().then(() => {
              this.plugin.notice(`已删除周期账「${rule.name}」`);
              this.render();
            });
          },
          { title: "删除周期账确认", detail: "删除规则不会影响此前已入账的历史流水。", confirmText: "确认删除" }
        ).open();
      });
    }
    body.createEl("p", { cls: "suiji-muted", text: "提示：开启周期账后，每次打开 Suiji 如有到期账目，会在顶部出现温和提醒条供您一键入账。" });
  }

  // ================= 6. 借贷中心 =================

  private async renderDebts(body: HTMLElement): Promise<void> {
    const settings = this.plugin.settings;
    const items = await this.plugin.store.list();
    const debtTypes = new Set(["代付", "借入", "借出", "还款", "收债"]);
    const byMember = new Map<string, { owed: number; receivable: number; rows: typeof items }>();
    let totalOwed = 0;
    let totalReceivable = 0;

    for (const item of items.filter((item) => debtTypes.has(item.type))) {
      const member = item.member || "未指定";
      const entry = byMember.get(member) ?? { owed: 0, receivable: 0, rows: [] };
      if (item.type === "借入") { entry.owed = roundMoney(entry.owed + item.amount); totalOwed = roundMoney(totalOwed + item.amount); }
      if (item.type === "还款") { entry.owed = roundMoney(entry.owed - item.amount); totalOwed = roundMoney(totalOwed - item.amount); }
      if (item.type === "借出" || item.type === "代付") { entry.receivable = roundMoney(entry.receivable + item.amount); totalReceivable = roundMoney(totalReceivable + item.amount); }
      if (item.type === "收债") { entry.receivable = roundMoney(entry.receivable - item.amount); totalReceivable = roundMoney(totalReceivable - item.amount); }
      entry.rows.push(item);
      byMember.set(member, entry);
    }

    const kpi = body.createDiv({ cls: "suiji-kpi-grid" });
    kpi.style.marginBottom = "12px";
    const kCard = (label: string, val: number) => {
      const box = kpi.createDiv({ cls: "suiji-kpi-card" });
      box.createDiv({ cls: "suiji-kpi-label", text: label });
      box.createDiv({ cls: "suiji-kpi-val", text: `${this.plugin.currencySymbol()}${fmtMoney(val)}` });
    };
    kCard("我欠别人（待还）", totalOwed);
    kCard("别人欠我（待收）", totalReceivable);
    kCard("借贷净头寸", roundMoney(totalReceivable - totalOwed));

    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["成员", "我欠TA", "TA欠我", "笔数", "快捷操作"]) header.createEl("th", { text: label });
    for (const [member, entry] of byMember) {
      const row = table.createEl("tr");
      row.createEl("td", { text: member });
      row.createEl("td", { text: formatMoney(entry.owed, settings.currency, settings.numberGrouping) });
      row.createEl("td", { text: formatMoney(entry.receivable, settings.currency, settings.numberGrouping) });
      row.createEl("td", { text: String(entry.rows.length) });
      const act = row.createEl("td");
      act.createEl("button", { text: "记还款" }).addEventListener("click", () => {
        this.close();
        this.plugin.openEntry(false, null, { type: "还款", title: `还 ${member}` });
      });
      act.createEl("button", { text: "记收债" }).addEventListener("click", () => {
        this.close();
        this.plugin.openEntry(false, null, { type: "收债", title: `收 ${member} 欠款` });
      });
    }
    if (!byMember.size) body.createEl("p", { cls: "suiji-muted", text: "暂无借贷账目。记账时选择“借贷 → 借入/借出/代付/还款/收债”并填写成员即可。" });
  }

  // ================= 7. 模板（支持新建、编辑确认、使用与二次确认删除） =================

  private renderTemplates(body: HTMLElement): void {
    const settings = this.plugin.settings;
    const baseCur = settings.finance.baseCurrency || "CNY";
    const templates = settings.finance.templates;
    const editingTpl = this.editingTemplateId ? templates.find((t) => t.id === this.editingTemplateId) ?? null : null;
    if (this.editingTemplateId && !editingTpl) this.editingTemplateId = null;

    const addForm = body.createDiv({ cls: "suiji-manage-form" });
    const nameInput = addForm.createEl("input", {
      type: "text",
      placeholder: "模板名称（如：工作日午餐）",
      value: editingTpl?.name ?? ""
    });
    const typeSelect = addForm.createEl("select");
    for (const tp of ["支出", "收入", "转账"]) typeSelect.createEl("option", { text: tp, value: tp });
    if (editingTpl && ["支出", "收入", "转账"].includes(editingTpl.draft.type)) {
      typeSelect.value = editingTpl.draft.type;
    }

    const catSelect = addForm.createEl("select");
    const subSelect = addForm.createEl("select");
    const accSelect = addForm.createEl("select");
    for (const a of settings.accounts) accSelect.createEl("option", { text: a.name, value: a.name });
    accSelect.value = editingTpl?.draft.account || settings.defaultAccount || (settings.accounts[0]?.name ?? "");
    const targetAccSelect = addForm.createEl("select");
    for (const a of settings.accounts) targetAccSelect.createEl("option", { text: `→ ${a.name}`, value: a.name });
    if (editingTpl?.draft.targetAccount) targetAccSelect.value = editingTpl.draft.targetAccount;

    const syncSubs = (preferredSub = ""): void => {
      subSelect.empty();
      subSelect.createEl("option", { text: "无二级", value: "" });
      const key = `${typeSelect.value === "收入" ? "income" : "expense"}:${catSelect.value}`;
      for (const s of settings.subcategories?.[key] ?? []) subSelect.createEl("option", { text: s, value: s });
      if (preferredSub) subSelect.value = preferredSub;
    };
    const syncSelects = (preferredCat = "", preferredSub = ""): void => {
      const tp = typeSelect.value;
      const isTransfer = tp === "转账";
      catSelect.disabled = isTransfer;
      subSelect.disabled = isTransfer;
      targetAccSelect.style.display = isTransfer ? "" : "none";
      catSelect.empty();
      if (!isTransfer) {
        const cats = tp === "收入" ? settings.incomeCategories : settings.categories;
        for (const c of cats) catSelect.createEl("option", { text: c, value: c });
        if (preferredCat && cats.includes(preferredCat)) catSelect.value = preferredCat;
        syncSubs(preferredSub);
      } else {
        subSelect.empty();
      }
    };
    typeSelect.addEventListener("change", () => syncSelects());
    catSelect.addEventListener("change", () => syncSubs());
    syncSelects(editingTpl?.draft.category ?? "", editingTpl?.draft.subcategory ?? "");

    const amountInput = addForm.createEl("input", {
      type: "number",
      placeholder: "金额（可留空）",
      value: editingTpl?.draft.amount ? String(editingTpl.draft.amount) : "",
      attr: { min: "0", step: "0.01", style: "width:105px" }
    });
    const memberSelect = addForm.createEl("select");
    memberSelect.createEl("option", { text: "无成员", value: "" });
    for (const m of settings.members) memberSelect.createEl("option", { text: m, value: m });
    if (editingTpl?.draft.member) memberSelect.value = editingTpl.draft.member;
    const noteInput = addForm.createEl("input", {
      type: "text",
      placeholder: "备注（可留空）",
      value: editingTpl?.draft.note === "无" ? "" : (editingTpl?.draft.note ?? "")
    });

    addForm.createEl("button", { cls: "mod-cta", text: editingTpl ? "保存修改" : "新增模板" }).addEventListener("click", () => {
      const name = nameInput.value.trim();
      if (!name) return void this.plugin.notice("请输入模板名称");
      const tp = typeSelect.value;
      const acc = accSelect.value || (settings.accounts[0]?.name ?? "");
      const targetAcc = tp === "转账" ? targetAccSelect.value : "";
      if (tp === "转账" && targetAcc === acc) return void this.plugin.notice("转出和转入账户不能相同");
      const cur = this.plugin.store.accountCurrency(acc);
      const rate = this.plugin.store.rateOf(cur);
      const amt = Number(amountInput.value) || 0;
      const cleanNote = noteInput.value.trim();
      const cat = tp === "转账" ? "" : (catSelect.value || (settings.categories[0] ?? "未分类"));
      const sub = tp === "转账" ? "" : subSelect.value;
      const nextDraft: TransactionDraft = {
        date: today(), time: editingTpl?.draft.time ?? "12:00", type: tp, necessity: editingTpl?.draft.necessity ?? "必需",
        category: cat,
        subcategory: sub,
        member: memberSelect.value, store: editingTpl?.draft.store ?? "", project: editingTpl?.draft.project ?? "",
        account: acc,
        targetAccount: targetAcc,
        title: cleanNote || sub || cat || tp,
        amount: amt, expression: amt > 0 ? String(amt) : "",
        currency: cur, rate, baseAmount: roundMoney(amt * rate),
        note: cleanNote, tags: [...(editingTpl?.draft.tags ?? [])], attachments: [], customValues: { ...(editingTpl?.draft.customValues ?? {}) },
        ...(cur !== baseCur ? { finance: { currency: cur, baseCurrency: baseCur, nativeAmount: amt, rate, rateDate: today(), rateSource: "manual" } } : {})
      };
      const wasEditing = Boolean(editingTpl);
      const applyTemplateSave = (): void => {
        if (editingTpl) {
          editingTpl.name = name;
          editingTpl.draft = nextDraft;
          this.editingTemplateId = null;
        } else {
          templates.push({ id: crypto.randomUUID(), name, draft: nextDraft });
        }
        void this.save().then(() => {
          this.plugin.notice(wasEditing ? `已更新模板「${name}」` : `已新增模板「${name}」`);
          this.render();
        });
      };
      new ConfirmModal(
        this.app,
        wasEditing ? `确定保存对模板「${name}」的修改？` : `确定新增记账模板「${name}」？`,
        applyTemplateSave,
        {
          title: wasEditing ? "更新模板确认" : "新增模板确认",
          detail: `${tp}${cat ? ` · ${cat}${sub ? `/${sub}` : ""}` : ""} ｜ 账户：${acc}${amt ? ` ｜ 金额：${amt}` : ""}`,
          confirmText: "确认保存",
          danger: false
        }
      ).open();
    });

    if (editingTpl) {
      addForm.createEl("button", { text: "取消编辑" }).addEventListener("click", () => {
        this.editingTemplateId = null;
        this.render();
      });
    }

    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["模板", "类型/分类", "账户", "金额", "备注", "操作"]) header.createEl("th", { text: label });
    for (const template of templates) {
      const d = template.draft;
      const cur = d.currency || this.plugin.store.accountCurrency(d.account) || baseCur;
      const row = table.createEl("tr");
      row.createEl("td", { text: template.name });
      row.createEl("td", { text: d.type === "转账" ? "转账" : `${d.type} · ${d.subcategory || d.category || "—"}` });
      row.createEl("td", { text: d.type === "转账" && d.targetAccount ? `${d.account} → ${d.targetAccount}` : (d.account || "—") });
      row.createEl("td", { text: d.amount ? `${currencySymbol(cur)}${fmtMoney(d.amount)}` : "现填" });
      row.createEl("td", { text: d.note === "无" ? "" : (d.note || "—") });
      const actions = row.createEl("td");
      actions.createEl("button", { cls: "mod-cta", text: "使用" }).addEventListener("click", () => {
        this.close();
        this.plugin.openEntryFromDraft({ ...d, date: today() });
      });
      actions.createEl("button", { text: "编辑" }).addEventListener("click", () => {
        this.editingTemplateId = template.id;
        this.render();
      });
      actions.createEl("button", { cls: "mod-warning", text: "删除" }).addEventListener("click", () => {
        new ConfirmModal(this.app, `确定删除模板「${template.name}」吗？`, () => {
          settings.finance.templates = settings.finance.templates.filter((item) => item.id !== template.id);
          if (this.editingTemplateId === template.id) this.editingTemplateId = null;
          void this.save().then(() => {
            this.plugin.notice(`已删除模板「${template.name}」`);
            this.render();
          });
        }).open();
      });
    }
    if (!templates.length) {
      body.createEl("p", { cls: "suiji-muted", text: "暂无自定义模板。也可在「＋ 记一笔」或点击任意流水打开详情弹窗点击「★ 存为模板」一键保存。" });
    }
  }

  // ================= 8. 账本与 AI 数据库（弹窗确认） =================

  private renderLedgers(body: HTMLElement): void {
    const settings = this.plugin.settings;
    const tableWrap = body.createDiv({ cls: "suiji-table-scroll" });
    const table = tableWrap.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["账本名称", "文件夹", "币种", "状态", "操作"]) header.createEl("th", { text: label });
    for (const ledger of settings.ledgers) {
      const row = table.createEl("tr");
      row.createEl("td", { text: ledger.name });
      row.createEl("td", { text: ledger.folder });
      row.createEl("td", { text: ledger.currency });
      row.createEl("td", { text: ledger.id === settings.activeLedgerId ? "当前" : "" });
      const actions = row.createEl("td");
      if (ledger.id !== settings.activeLedgerId) {
        actions.createEl("button", { cls: "mod-cta", text: "切换" }).addEventListener("click", () => {
          void this.plugin.switchLedger(ledger.id).then(() => this.render());
        });
      }
      actions.createEl("button", { cls: "mod-warning", text: "删除" }).addEventListener("click", () => {
        new ConfirmModal(
          this.app,
          `确定从列表移除账本「${ledger.name}」？`,
          () => {
            void this.plugin.deleteLedger(ledger.id).then(() => this.render()).catch((error) => this.plugin.notice(errorMessageZh(error)));
          },
          { title: "移除账本确认", detail: `本地目录 ${ledger.folder} 及其 CSV 文件会完整保留，不会从磁盘删除。`, confirmText: "确认移除" }
        ).open();
      });
    }

    body.createEl("h3", { text: "新建账本" });
    const addForm = body.createDiv({ cls: "suiji-manage-form" });
    const nameInput = addForm.createEl("input", { type: "text", placeholder: "账本名称（如：新账本）" });
    const folderInput = addForm.createEl("input", { type: "text", placeholder: "数据文件夹（如：记账/新账本）" });
    addForm.createEl("button", { cls: "mod-cta", text: "新建账本" }).addEventListener("click", () => {
      const name = nameInput.value.trim();
      const folder = folderInput.value.trim();
      if (!name || !folder) return void this.plugin.notice("请填写名称与文件夹");
      new ConfirmModal(
        this.app,
        `确定新建账本「${name}」并切换到该账本？`,
        () => {
          void this.plugin.createLedger(name, folder).then(() => {
            this.plugin.notice(`已创建并切换至账本「${name}」`);
            this.render();
          });
        },
        { title: "新建账本确认", detail: `数据存储目录：${folder}`, confirmText: "确认创建", danger: false }
      ).open();
    });

    body.createEl("h3", { text: "AI Agent 数据库接口与迁移" });
    const folder = this.plugin.store.folder;
    body.createEl("p", {
      cls: "suiji-muted",
      text: `当前 AI 查询快照：${folder}/summary.json ｜ 操作规范：${folder}/AI_GUIDE.md ｜ AI 记账收件箱：${folder}/inbox.jsonl`
    });
    const actions = body.createDiv({ cls: "bookkeeping-modal-actions" });
    actions.createEl("button", { cls: "mod-cta", text: "刷新 AI 摘要与指南" }).addEventListener("click", () => {
      void this.plugin.runAiBridge(false, true);
    });
    actions.createEl("button", { text: "立即处理 AI 收件箱" }).addEventListener("click", () => {
      void this.plugin.runAiBridge(true, true).then(() => this.render());
    });
    actions.createEl("button", { text: "导入随手记XLS" }).addEventListener("click", () => {
      this.close();
      this.plugin.openImportSuiJi();
    });
    actions.createEl("button", { text: "导出随手记XLS" }).addEventListener("click", () => {
      this.close();
      this.plugin.openExportSuiJi();
    });
    actions.createEl("button", { text: "导出CSV" }).addEventListener("click", () => {
      void this.plugin.store.exportCsv({}).then((file) => this.plugin.notice(`已导出：${file.path}`));
    });
  }
}

// =====================================================================
// 子弹窗 1：分类编辑 / 新增 / 图标与配色选择器
// =====================================================================

type CategoryEditorSpec =
  | { mode: "create-cat"; scope: "expense" | "income" }
  | { mode: "edit-cat"; scope: "expense" | "income"; oldName: string }
  | { mode: "create-sub"; scope: "expense" | "income"; parentCategory: string }
  | { mode: "edit-sub"; scope: "expense" | "income"; parentCategory: string; oldName: string };

class CategoryEditorModal extends Modal {
  private nameValue = "";
  private inheritParent = true;
  private selectedIcon: IconName = "circle";
  private selectedColor = "#0284c7";

  constructor(
    app: App,
    private readonly plugin: BookkeepingPlugin,
    private readonly spec: CategoryEditorSpec,
    private readonly usage: TaxonomyUsageCounts,
    private readonly onDone: () => Promise<void>
  ) {
    super(app);
    const typeStr = spec.scope === "income" ? "收入" : "支出";
    if (spec.mode === "create-cat") {
      this.nameValue = "";
      this.inheritParent = false;
      const d = defaultIconForCategory("", "", typeStr);
      this.selectedIcon = d.icon === "circle" ? "tag" : d.icon;
      this.selectedColor = d.color;
    } else if (spec.mode === "edit-cat") {
      this.nameValue = spec.oldName;
      this.inheritParent = false;
      const resolved = iconNameForCategory(spec.oldName, "", typeStr);
      this.selectedIcon = resolved.icon;
      this.selectedColor = resolved.color;
    } else if (spec.mode === "create-sub") {
      this.nameValue = "";
      this.inheritParent = true;
      const parentSpec = iconNameForCategory(spec.parentCategory, "", typeStr);
      this.selectedIcon = parentSpec.icon;
      this.selectedColor = parentSpec.color;
    } else {
      this.nameValue = spec.oldName;
      const custom = getCustomCategoryIcon(spec.scope, spec.parentCategory, spec.oldName);
      this.inheritParent = !custom;
      const resolved = custom ?? iconNameForCategory(spec.parentCategory, spec.oldName, typeStr);
      this.selectedIcon = resolved.icon;
      this.selectedColor = resolved.color;
    }
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-editor-modal"]);
    const { spec } = this;
    const isSub = spec.mode === "create-sub" || spec.mode === "edit-sub";
    const isCreate = spec.mode === "create-cat" || spec.mode === "create-sub";
    const scopeLabel = spec.scope === "income" ? "收入" : "支出";
    this.setTitle(
      spec.mode === "create-cat"
        ? `新增${scopeLabel}一级分类`
        : spec.mode === "edit-cat"
          ? `编辑${scopeLabel}分类「${spec.oldName}」`
          : spec.mode === "create-sub"
            ? `新增二级分类（所属：${spec.parentCategory}）`
            : `编辑二级分类「${spec.parentCategory} → ${spec.oldName}」`
    );

    const content = this.contentEl;
    const typeStr = spec.scope === "income" ? "收入" : "支出";
    const parentSpec = isSub ? iconNameForCategory(spec.parentCategory, "", typeStr) : null;

    // 预览卡
    const preview = content.createDiv({ cls: "suiji-editor-preview" });
    const previewBadge = preview.createDiv({ cls: "suiji-editor-preview-badge" });
    const previewText = preview.createDiv({ cls: "suiji-editor-preview-text" });
    const previewTitle = previewText.createDiv({ cls: "suiji-editor-preview-title" });
    const previewSub = previewText.createDiv({ cls: "suiji-editor-preview-sub" });

    const updatePreview = (): void => {
      const effectiveIcon = isSub && this.inheritParent && parentSpec ? parentSpec.icon : this.selectedIcon;
      const effectiveColor = isSub && this.inheritParent && parentSpec ? parentSpec.color : this.selectedColor;
      previewBadge.empty();
      previewBadge.style.setProperty("--cat-color", effectiveColor);
      previewBadge.append(svgIcon(effectiveIcon, 22));
      const trimmed = this.nameValue.trim() || "未命名分类";
      previewTitle.setText(isSub ? `${spec.parentCategory} · ${trimmed}` : trimmed);
      previewSub.setText(isSub && this.inheritParent ? "当前继承所属一级分类图标与配色" : "使用独立自定义图标与配色");
    };

    // 名称输入框
    const fieldGroup = content.createDiv({ cls: "suiji-editor-field" });
    fieldGroup.createEl("label", { text: isSub ? "二级分类名称" : "一级分类名称" });
    const nameInput = fieldGroup.createEl("input", {
      type: "text",
      value: this.nameValue,
      placeholder: isSub ? "输入二级分类名称" : "输入一级分类名称"
    });
    nameInput.addEventListener("input", () => {
      this.nameValue = nameInput.value;
      updatePreview();
    });

    // 二级分类继承开关
    let pickerSection: HTMLElement | null = null;
    if (isSub && parentSpec) {
      const inheritRow = content.createDiv({ cls: "suiji-editor-inherit-row" });
      const checkLabel = inheritRow.createEl("label", { cls: "suiji-editor-check" });
      const checkbox = checkLabel.createEl("input", { type: "checkbox" });
      checkbox.checked = this.inheritParent;
      checkLabel.createSpan({ text: `默认继承一级分类「${spec.parentCategory}」的图标与配色` });
      checkbox.addEventListener("change", () => {
        this.inheritParent = checkbox.checked;
        if (pickerSection) pickerSection.toggleClass("is-disabled", this.inheritParent);
        updatePreview();
      });
    }

    // 图标 + 颜色选择器
    pickerSection = content.createDiv({ cls: "suiji-editor-picker-section" });
    if (isSub && this.inheritParent) pickerSection.addClass("is-disabled");

    const colorRowWrap = pickerSection.createDiv({ cls: "suiji-editor-field" });
    const colorHead = colorRowWrap.createDiv({ cls: "suiji-editor-head-row" });
    colorHead.createEl("label", { text: "选择主题配色" });
    colorHead.createEl("button", { cls: "suiji-text-btn", text: "恢复推荐默认", attr: { type: "button" } }).addEventListener("click", () => {
      const targetName = this.nameValue.trim() || (isCreate ? "" : spec.oldName);
      const rec = isSub
        ? defaultIconForCategory(spec.parentCategory, targetName, typeStr)
        : defaultIconForCategory(targetName, "", typeStr);
      this.selectedIcon = rec.icon === "circle" ? "tag" : rec.icon;
      this.selectedColor = rec.color;
      this.inheritParent = false;
      syncSelections();
      updatePreview();
    });

    const swatchRow = colorRowWrap.createDiv({ cls: "suiji-color-swatch-row" });
    const swatchBtns: Array<{ color: string; el: HTMLButtonElement }> = [];
    for (const color of ICON_COLOR_SWATCHES) {
      const btn = swatchRow.createEl("button", {
        cls: "suiji-color-swatch",
        attr: { type: "button", title: color }
      });
      btn.style.backgroundColor = color;
      btn.addEventListener("click", () => {
        this.inheritParent = false;
        this.selectedColor = color;
        syncSelections();
        updatePreview();
      });
      swatchBtns.push({ color, el: btn });
    }

    const iconWrap = pickerSection.createDiv({ cls: "suiji-editor-field" });
    iconWrap.createEl("label", { text: "选择线性图标" });
    const groups = new Map<string, typeof ICON_CATALOG>();
    for (const item of ICON_CATALOG) {
      const arr = groups.get(item.group) ?? [];
      arr.push(item);
      groups.set(item.group, arr);
    }
    const iconBtns: Array<{ name: IconName; el: HTMLButtonElement }> = [];
    const scrollGrid = iconWrap.createDiv({ cls: "suiji-icon-picker-scroll" });
    for (const [groupName, entries] of groups) {
      scrollGrid.createDiv({ cls: "suiji-icon-group-title", text: groupName });
      const grid = scrollGrid.createDiv({ cls: "suiji-icon-picker-grid" });
      for (const entry of entries) {
        const btn = grid.createEl("button", {
          cls: "suiji-icon-pick-btn",
          attr: { type: "button", title: entry.label }
        });
        btn.append(svgIcon(entry.name, 18));
        btn.addEventListener("click", () => {
          this.inheritParent = false;
          this.selectedIcon = entry.name;
          syncSelections();
          updatePreview();
        });
        iconBtns.push({ name: entry.name, el: btn });
      }
    }

    const syncSelections = (): void => {
      for (const s of swatchBtns) s.el.toggleClass("is-active", s.color.toLowerCase() === this.selectedColor.toLowerCase());
      for (const b of iconBtns) b.el.toggleClass("is-active", b.name === this.selectedIcon);
      if (pickerSection) pickerSection.toggleClass("is-disabled", isSub && this.inheritParent);
    };

    syncSelections();
    updatePreview();

    const affectedCount = spec.mode === "edit-cat"
      ? ((spec.scope === "expense" ? this.usage.expenseCat : this.usage.incomeCat).get(spec.oldName) ?? 0)
      : spec.mode === "edit-sub"
        ? ((spec.scope === "expense" ? this.usage.expenseSub : this.usage.incomeSub).get(`${spec.parentCategory}::${spec.oldName}`) ?? 0)
        : 0;
    if (!isCreate) {
      content.createDiv({
        cls: "suiji-muted",
        text: `若修改名称，将同步更新 ${affectedCount} 笔历史账目（重命名前自动备份 records.csv）、模板、周期账及预算配置。`
      });
    }

    const footer = content.createDiv({ cls: "suiji-confirm-actions" });
    footer.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    footer.createEl("button", {
      cls: "mod-cta",
      text: isCreate ? "确认新增" : "确认保存",
      attr: { type: "button" }
    }).addEventListener("click", () => {
      void this.handleSubmit(affectedCount);
    });

    window.setTimeout(() => { nameInput.focus(); if (!isCreate) nameInput.select(); }, 20);
  }

  private async handleSubmit(affectedCount: number): Promise<void> {
    const nextName = this.nameValue.trim();
    if (!nextName) return void this.plugin.notice("名称不能为空");
    const settings = this.plugin.settings;
    const { spec } = this;
    const icons = settings.categoryIcons ?? (settings.categoryIcons = {});

    if (spec.mode === "create-cat") {
      const list = spec.scope === "expense" ? settings.categories : settings.incomeCategories;
      if (list.includes(nextName)) return void this.plugin.notice("同名分类已存在");
      list.push(nextName);
      icons[categoryIconKey(spec.scope, nextName)] = { icon: this.selectedIcon, color: this.selectedColor };
      this.close();
      await this.onDone();
      this.plugin.notice(`已新增分类「${nextName}」`);
      return;
    }

    if (spec.mode === "create-sub") {
      const subKey = `${spec.scope}:${spec.parentCategory}`;
      const existing = settings.subcategories[subKey] ?? [];
      if (existing.includes(nextName)) return void this.plugin.notice("同名二级分类已存在");
      settings.subcategories[subKey] = [...existing, nextName];
      if (!this.inheritParent) {
        icons[categoryIconKey(spec.scope, spec.parentCategory, nextName)] = { icon: this.selectedIcon, color: this.selectedColor };
      }
      this.close();
      await this.onDone();
      this.plugin.notice(`已新增二级分类「${nextName}」`);
      return;
    }

    if (spec.mode === "edit-cat") {
      const oldName = spec.oldName;
      const renamed = nextName !== oldName;
      const list = spec.scope === "expense" ? settings.categories : settings.incomeCategories;
      if (renamed && list.includes(nextName)) return void this.plugin.notice(`目标分类「${nextName}」已存在`);

      const apply = async (): Promise<void> => {
        if (renamed) {
          await this.renamePrimaryCategoryGlobally(spec.scope, oldName, nextName);
        }
        icons[categoryIconKey(spec.scope, nextName)] = { icon: this.selectedIcon, color: this.selectedColor };
        await this.onDone();
        this.plugin.notice(renamed ? `已将「${oldName}」重命名为「${nextName}」（更新 ${affectedCount} 笔账目）` : `已保存「${nextName}」图标设置`);
      };

      if (renamed) {
        new ConfirmModal(
          this.app,
          `确定将${spec.scope === "income" ? "收入" : "支出"}一级分类「${oldName}」重命名为「${nextName}」？`,
          () => {
            this.close();
            void apply();
          },
          {
            title: "重命名分类确认",
            detail: `将同步更新 ${affectedCount} 笔历史账目（自动备份）、下属二级分类归属、模板、周期账及预算配置。`,
            confirmText: "确认重命名",
            danger: false
          }
        ).open();
      } else {
        this.close();
        await apply();
      }
      return;
    }

    // edit-sub
    const oldSub = spec.oldName;
    const renamed = nextName !== oldSub;
    const subListKey = `${spec.scope}:${spec.parentCategory}`;
    const existing = settings.subcategories[subListKey] ?? [];
    if (renamed && existing.includes(nextName)) return void this.plugin.notice(`二级分类「${nextName}」已存在`);

    const applySub = async (): Promise<void> => {
      if (renamed) {
        await this.renameSubcategoryGlobally(spec.scope, spec.parentCategory, oldSub, nextName);
      }
      const nextIconKey = categoryIconKey(spec.scope, spec.parentCategory, nextName);
      if (this.inheritParent) {
        delete icons[nextIconKey];
      } else {
        icons[nextIconKey] = { icon: this.selectedIcon, color: this.selectedColor };
      }
      await this.onDone();
      this.plugin.notice(renamed ? `已将「${oldSub}」重命名为「${nextName}」（更新 ${affectedCount} 笔账目）` : `已保存「${nextName}」图标设置`);
    };

    if (renamed) {
      new ConfirmModal(
        this.app,
        `确定将「${spec.parentCategory} → ${oldSub}」重命名为「${nextName}」？`,
        () => {
          this.close();
          void applySub();
        },
        {
          title: "重命名二级分类确认",
          detail: `将同步更新 ${affectedCount} 笔历史账目（自动备份）、模板及周期账规则。`,
          confirmText: "确认重命名",
          danger: false
        }
      ).open();
    } else {
      this.close();
      await applySub();
    }
  }

  private async renamePrimaryCategoryGlobally(scope: "expense" | "income", oldName: string, newName: string): Promise<void> {
    const settings = this.plugin.settings;
    if (scope === "expense") {
      settings.categories = settings.categories.map((c) => (c === oldName ? newName : c));
      if (settings.categoryCodes[oldName] !== undefined) {
        settings.categoryCodes[newName] = settings.categoryCodes[oldName];
        delete settings.categoryCodes[oldName];
      }
      if (settings.defaultCategory === oldName) settings.defaultCategory = newName;
      if (settings.monthlyBudgets?.[oldName] !== undefined) {
        settings.monthlyBudgets[newName] = settings.monthlyBudgets[oldName];
        delete settings.monthlyBudgets[oldName];
      }
      for (const monthBudget of Object.values(settings.planning.budgetBases ?? {})) {
        if (monthBudget[oldName] !== undefined) {
          monthBudget[newName] = monthBudget[oldName];
          delete monthBudget[oldName];
        }
      }
    } else {
      settings.incomeCategories = settings.incomeCategories.map((c) => (c === oldName ? newName : c));
      if (settings.incomeCategoryCodes[oldName] !== undefined) {
        settings.incomeCategoryCodes[newName] = settings.incomeCategoryCodes[oldName];
        delete settings.incomeCategoryCodes[oldName];
      }
      if (settings.defaultIncomeCategory === oldName) settings.defaultIncomeCategory = newName;
    }

    const oldSubKey = `${scope}:${oldName}`;
    const newSubKey = `${scope}:${newName}`;
    if (settings.subcategories[oldSubKey]) {
      settings.subcategories[newSubKey] = uniqueStrings([...(settings.subcategories[newSubKey] ?? []), ...settings.subcategories[oldSubKey]]);
      delete settings.subcategories[oldSubKey];
    }

    if (settings.categoryIcons) {
      const oldIconKey = categoryIconKey(scope, oldName);
      const newIconKey = categoryIconKey(scope, newName);
      if (settings.categoryIcons[oldIconKey]) {
        settings.categoryIcons[newIconKey] = settings.categoryIcons[oldIconKey];
        delete settings.categoryIcons[oldIconKey];
      }
      const oldPrefix = `${scope}:${oldName}:`;
      for (const key of Object.keys(settings.categoryIcons)) {
        if (key.startsWith(oldPrefix)) {
          const subPart = key.slice(oldPrefix.length);
          settings.categoryIcons[categoryIconKey(scope, newName, subPart)] = settings.categoryIcons[key]!;
          delete settings.categoryIcons[key];
        }
      }
    }

    const hiddenCats = settings.hiddenDimensionItems?.category;
    if (hiddenCats) {
      settings.hiddenDimensionItems!.category = uniqueStrings(hiddenCats.map((x) => (x === oldName ? newName : x)));
    }
    const matchesScope = (tp: string): boolean => scope === "income" ? tp === "收入" : isExpenseLikeType(tp);
    for (const tpl of settings.finance.templates) {
      if (tpl.draft.category === oldName && matchesScope(tpl.draft.type)) tpl.draft.category = newName;
    }
    for (const rule of settings.finance.recurring) {
      if (rule.draft.category === oldName && matchesScope(rule.draft.type)) rule.draft.category = newName;
    }

    await this.plugin.store.renameCategoryGlobally(oldName, newName, scope);
  }

  private async renameSubcategoryGlobally(scope: "expense" | "income", parentCategory: string, oldSub: string, newSub: string): Promise<void> {
    const settings = this.plugin.settings;
    const key = `${scope}:${parentCategory}`;
    settings.subcategories[key] = uniqueStrings((settings.subcategories[key] ?? []).map((s) => (s === oldSub ? newSub : s)));

    if (settings.categoryIcons) {
      const oldIconKey = categoryIconKey(scope, parentCategory, oldSub);
      const newIconKey = categoryIconKey(scope, parentCategory, newSub);
      if (settings.categoryIcons[oldIconKey]) {
        settings.categoryIcons[newIconKey] = settings.categoryIcons[oldIconKey];
        delete settings.categoryIcons[oldIconKey];
      }
    }

    const matchesScope = (tp: string): boolean => scope === "income" ? tp === "收入" : isExpenseLikeType(tp);
    for (const tpl of settings.finance.templates) {
      if (tpl.draft.category === parentCategory && tpl.draft.subcategory === oldSub && matchesScope(tpl.draft.type)) {
        tpl.draft.subcategory = newSub;
      }
    }
    for (const rule of settings.finance.recurring) {
      if (rule.draft.category === parentCategory && rule.draft.subcategory === oldSub && matchesScope(rule.draft.type)) {
        rule.draft.subcategory = newSub;
      }
    }

    await this.plugin.store.renameSubcategoryGlobally(scope, parentCategory, oldSub, newSub);
  }

  onClose(): void { this.contentEl.empty(); }
}

// =====================================================================
// 子弹窗 2：成员 / 商家 / 项目 新增与重命名弹窗
// =====================================================================

class DimensionItemModal extends Modal {
  private nameValue: string;

  constructor(
    app: App,
    private readonly plugin: BookkeepingPlugin,
    private readonly opts: { kind: "members" | "stores" | "projects"; oldName: string },
    private readonly affectedCount: number,
    private readonly onDone: () => Promise<void>
  ) {
    super(app);
    this.nameValue = opts.oldName;
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-editor-modal"]);
    const label = this.opts.kind === "members" ? "成员" : this.opts.kind === "stores" ? "商家" : "项目";
    const isCreate = !this.opts.oldName;
    this.setTitle(isCreate ? `新增${label}` : `重命名${label}「${this.opts.oldName}」`);

    const content = this.contentEl;
    const field = content.createDiv({ cls: "suiji-editor-field" });
    field.createEl("label", { text: `${label}名称` });
    const input = field.createEl("input", {
      type: "text",
      value: this.nameValue,
      placeholder: `请输入${label}名称`
    });
    input.addEventListener("input", () => { this.nameValue = input.value; });

    if (!isCreate) {
      content.createDiv({
        cls: "suiji-muted",
        text: `重命名后将同步更新 ${this.affectedCount} 笔历史账目（自动备份 records.csv）、模板、周期账及隐藏配置。`
      });
    }

    const footer = content.createDiv({ cls: "suiji-confirm-actions" });
    footer.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    footer.createEl("button", {
      cls: "mod-cta",
      text: isCreate ? "确认新增" : "保存重命名",
      attr: { type: "button" }
    }).addEventListener("click", () => {
      void this.submit(label, isCreate);
    });

    window.setTimeout(() => { input.focus(); if (!isCreate) input.select(); }, 20);
  }

  private async submit(label: string, isCreate: boolean): Promise<void> {
    const nextName = this.nameValue.trim();
    if (!nextName) return void this.plugin.notice(`请输入${label}名称`);
    const settings = this.plugin.settings;
    const list = settings[this.opts.kind] as string[];
    if (isCreate) {
      if (list.includes(nextName)) return void this.plugin.notice(`${label}「${nextName}」已存在`);
      (settings[this.opts.kind] as string[]) = [...list, nextName];
      this.close();
      await this.onDone();
      this.plugin.notice(`已新增${label}「${nextName}」`);
      return;
    }

    const oldName = this.opts.oldName;
    if (nextName === oldName) {
      this.close();
      return;
    }
    if (list.includes(nextName)) return void this.plugin.notice(`目标${label}「${nextName}」已存在`);

    new ConfirmModal(
      this.app,
      `确定将${label}「${oldName}」重命名为「${nextName}」？`,
      () => {
        this.close();
        void this.applyRename(oldName, nextName, label);
      },
      {
        title: `重命名${label}确认`,
        detail: `将同步更新 ${this.affectedCount} 笔历史账目（改写前自动备份）及相关模板/周期账设置。`,
        confirmText: "确认重命名",
        danger: false
      }
    ).open();
  }

  private async applyRename(oldName: string, newName: string, label: string): Promise<void> {
    const settings = this.plugin.settings;
    (settings[this.opts.kind] as string[]) = uniqueStrings((settings[this.opts.kind] as string[]).map((x) => (x === oldName ? newName : x)));
    const dimKey = this.opts.kind === "members" ? "member" : this.opts.kind === "stores" ? "store" : "project";
    const hiddenArr = settings.hiddenDimensionItems?.[dimKey];
    if (hiddenArr) {
      settings.hiddenDimensionItems![dimKey] = uniqueStrings(hiddenArr.map((x) => (x === oldName ? newName : x)));
    }
    for (const tpl of settings.finance.templates) {
      if (tpl.draft[dimKey] === oldName) tpl.draft[dimKey] = newName;
    }
    for (const rule of settings.finance.recurring) {
      if (rule.draft[dimKey] === oldName) rule.draft[dimKey] = newName;
    }
    if (this.opts.kind === "members") await this.plugin.store.renameMemberGlobally(oldName, newName);
    else if (this.opts.kind === "stores") await this.plugin.store.renameStoreGlobally(oldName, newName);
    else await this.plugin.store.renameProjectGlobally(oldName, newName);

    await this.onDone();
    this.plugin.notice(`已将${label}「${oldName}」重命名为「${newName}」（同步 ${this.affectedCount} 笔账目）`);
  }

  onClose(): void { this.contentEl.empty(); }
}

// =====================================================================
// 子弹窗 3：账户新增 / 编辑弹窗（改名二次确认）
// =====================================================================

class AccountEditorModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: BookkeepingPlugin,
    private readonly account: AccountConfig | null,
    private readonly affectedCount: number,
    private readonly onDone: () => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-editor-modal"]);
    const settings = this.plugin.settings;
    const baseCur = settings.finance.baseCurrency || "CNY";
    const isCreate = !this.account;
    this.setTitle(isCreate ? "新增账户" : `编辑账户「${this.account!.name}」`);

    const content = this.contentEl;
    const f1 = content.createDiv({ cls: "suiji-editor-field" });
    f1.createEl("label", { text: "账户名称" });
    const nameInput = f1.createEl("input", { type: "text", value: this.account?.name ?? "", placeholder: "例如：招商银行 / 微信零钱" });

    const f2 = content.createDiv({ cls: "suiji-editor-field" });
    f2.createEl("label", { text: "所属账户组" });
    const gSel = f2.createEl("select");
    for (const g of ACCOUNT_GROUPS) gSel.createEl("option", { text: g, value: g });
    gSel.value = this.account?.group ?? "现金账户";

    const cur = this.account?.currency ?? baseCur;
    const f3 = content.createDiv({ cls: "suiji-editor-field" });
    f3.createEl("label", { text: "账户币种" });
    const cSel = f3.createEl("select");
    for (const c of [...new Set([cur, ...CURRENCIES])]) cSel.createEl("option", { text: c, value: c });
    cSel.value = cur;

    const f4 = content.createDiv({ cls: "suiji-editor-field" });
    f4.createEl("label", { text: "期初余额（原币）" });
    const initInput = f4.createEl("input", {
      type: "number",
      value: String(this.account?.initialBalance ?? 0),
      attr: { step: "0.01" }
    });

    if (!isCreate) {
      content.createDiv({
        cls: "suiji-muted",
        text: `该账户共有 ${this.affectedCount} 笔历史记录；修改账户名称将自动同步全部历史流水、模板及周期账。`
      });
    }

    const footer = content.createDiv({ cls: "suiji-confirm-actions" });
    footer.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    footer.createEl("button", {
      cls: "mod-cta",
      text: isCreate ? "确认新增" : "确认保存",
      attr: { type: "button" }
    }).addEventListener("click", () => {
      const nextName = nameInput.value.trim();
      if (!nextName) return void this.plugin.notice("请输入账户名称");
      if (isCreate) {
        if (settings.accounts.some((a) => a.name === nextName)) return void this.plugin.notice("账户已存在");
        settings.accounts.push({
          name: nextName,
          initialBalance: Number(initInput.value) || 0,
          code: String(settings.accounts.length + 1),
          group: gSel.value as AccountGroup,
          currency: cSel.value
        });
        this.close();
        void this.onDone().then(() => this.plugin.notice(`已新增账户「${nextName}」`));
        return;
      }

      const acc = this.account!;
      const oldName = acc.name;
      const renamed = nextName !== oldName;
      if (renamed && settings.accounts.some((a) => a.name === nextName)) {
        return void this.plugin.notice("目标账户名已存在");
      }

      const applyEdit = async (): Promise<void> => {
        acc.name = nextName;
        acc.group = gSel.value as AccountGroup;
        acc.currency = cSel.value;
        acc.initialBalance = Number(initInput.value) || 0;
        if (renamed) {
          await this.plugin.store.renameAccountGlobally(oldName, nextName);
          if (settings.defaultAccount === oldName) settings.defaultAccount = nextName;
          const hiddenAcc = settings.hiddenDimensionItems?.account;
          if (hiddenAcc) {
            settings.hiddenDimensionItems!.account = uniqueStrings(hiddenAcc.map((x) => (x === oldName ? nextName : x)));
          }
          for (const tpl of settings.finance.templates) {
            if (tpl.draft.account === oldName) tpl.draft.account = nextName;
            if (tpl.draft.targetAccount === oldName) tpl.draft.targetAccount = nextName;
          }
          for (const rule of settings.finance.recurring) {
            if (rule.draft.account === oldName) rule.draft.account = nextName;
            if (rule.draft.targetAccount === oldName) rule.draft.targetAccount = nextName;
          }
        }
        await this.onDone();
        this.plugin.notice(renamed ? `已将账户「${oldName}」重命名为「${nextName}」` : `已保存账户「${nextName}」`);
      };

      if (renamed) {
        new ConfirmModal(
          this.app,
          `确定将账户「${oldName}」重命名为「${nextName}」？`,
          () => {
            this.close();
            void applyEdit();
          },
          {
            title: "重命名账户确认",
            detail: `将同步更新 ${this.affectedCount} 笔历史账目（自动备份 records.csv）、模板与周期账。`,
            confirmText: "确认重命名",
            danger: false
          }
        ).open();
      } else {
        this.close();
        void applyEdit();
      }
    });

    window.setTimeout(() => nameInput.focus(), 20);
  }

  onClose(): void { this.contentEl.empty(); }
}

// =====================================================================
// 子弹窗 4：账户余额校准弹窗（二次确认）
// =====================================================================

class AccountCalibrateModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: BookkeepingPlugin,
    private readonly account: AccountConfig,
    private readonly currentNative: number,
    private readonly cur: string,
    private readonly onDone: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-editor-modal"]);
    this.setTitle(`余额校准「${this.account.name}」`);
    const content = this.contentEl;
    const baseCur = this.plugin.settings.finance.baseCurrency || "CNY";

    content.createDiv({
      cls: "suiji-confirm-detail",
      text: `当前账面余额：${fmtMoney(this.currentNative)} ${this.cur}`
    });

    const field = content.createDiv({ cls: "suiji-editor-field" });
    field.createEl("label", { text: `当前实际余额（${this.cur}）` });
    const realInput = field.createEl("input", { type: "number", value: String(this.currentNative), attr: { step: "0.01" } });

    const footer = content.createDiv({ cls: "suiji-confirm-actions" });
    footer.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    footer.createEl("button", { cls: "mod-cta", text: "生成余额变更", attr: { type: "button" } }).addEventListener("click", () => {
      const realVal = roundMoney(Number(realInput.value));
      if (!Number.isFinite(realVal)) return void this.plugin.notice("金额无效");
      const delta = roundMoney(realVal - this.currentNative);
      if (Math.abs(delta) < 0.005) return void this.plugin.notice("实际余额与当前余额一致，无需调整");

      new ConfirmModal(
        this.app,
        `确定新增一条「余额变更」账目将「${this.account.name}」校准为 ${fmtMoney(realVal)} ${this.cur}？`,
        () => {
          const rate = this.plugin.store.rateOf(this.cur);
          const draft: TransactionDraft = {
            date: today(),
            time: new Date().toTimeString().slice(0, 5),
            type: "余额变更",
            necessity: "非必需",
            category: "",
            subcategory: "",
            member: "",
            store: "",
            project: "",
            account: this.account.name,
            targetAccount: "",
            title: "余额校准",
            amount: delta,
            expression: "",
            currency: this.cur,
            rate,
            baseAmount: roundMoney(delta * rate),
            note: `余额校准 ${fmtMoney(this.currentNative)} → ${fmtMoney(realVal)}`,
            tags: [],
            attachments: [],
            customValues: {},
            finance: this.cur === baseCur ? undefined : { currency: this.cur, baseCurrency: baseCur, nativeAmount: delta, rate, rateDate: today(), rateSource: "manual" }
          };
          this.close();
          void this.plugin.store.create(draft).then(async () => {
            await this.plugin.refreshDashboards();
            new Notice(`已校准「${this.account.name}」差额 ${delta >= 0 ? "+" : ""}${fmtMoney(delta)} ${this.cur}`);
            this.onDone();
          });
        },
        {
          title: "余额校准确认",
          detail: `当前 ${fmtMoney(this.currentNative)} ${this.cur} → 目标 ${fmtMoney(realVal)} ${this.cur}（差额 ${delta >= 0 ? "+" : ""}${fmtMoney(delta)} ${this.cur}）`,
          confirmText: "确认校准",
          danger: false
        }
      ).open();
    });

    window.setTimeout(() => { realInput.focus(); realInput.select(); }, 20);
  }

  onClose(): void { this.contentEl.empty(); }
}

// =====================================================================
// 子弹窗 5：新增周期账表单弹窗
// =====================================================================

class RecurringAddModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: BookkeepingPlugin,
    private readonly onDone: () => Promise<void>
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-editor-modal"]);
    this.setTitle("新增周期账规则");
    const settings = this.plugin.settings;
    const content = this.contentEl;

    const f1 = content.createDiv({ cls: "suiji-editor-field" });
    f1.createEl("label", { text: "规则名称" });
    const nameInput = f1.createEl("input", { type: "text", placeholder: "例如：房租、宽带费、每月定投" });

    const f2 = content.createDiv({ cls: "suiji-editor-field" });
    f2.createEl("label", { text: "交易类型" });
    const typeSelect = f2.createEl("select");
    for (const tp of ["支出", "收入", "转账"]) typeSelect.createEl("option", { text: tp, value: tp });

    const f3 = content.createDiv({ cls: "suiji-editor-field" });
    f3.createEl("label", { text: "所属分类" });
    const catSelect = f3.createEl("select");
    const refreshCats = (): void => {
      catSelect.empty();
      const list = typeSelect.value === "收入" ? settings.incomeCategories : settings.categories;
      for (const c of list) catSelect.createEl("option", { text: c, value: c });
      catSelect.disabled = typeSelect.value === "转账";
    };
    refreshCats();
    typeSelect.addEventListener("change", refreshCats);

    const f4 = content.createDiv({ cls: "suiji-editor-field" });
    f4.createEl("label", { text: "原币金额" });
    const amountInput = f4.createEl("input", { type: "number", placeholder: "输入金额", attr: { min: "0", step: "0.01" } });

    const f5 = content.createDiv({ cls: "suiji-editor-field" });
    f5.createEl("label", { text: "账户" });
    const accountSelect = f5.createEl("select");
    for (const a of settings.accounts) accountSelect.createEl("option", { text: a.name, value: a.name });

    const f6 = content.createDiv({ cls: "suiji-editor-field" });
    f6.createEl("label", { text: "重复频率" });
    const frequencySelect = f6.createEl("select");
    for (const [val, text] of [["daily", "每天"], ["weekly", "每周"], ["monthly", "每月"], ["yearly", "每年"]] as const) {
      frequencySelect.createEl("option", { text, value: val });
    }
    frequencySelect.value = "monthly";

    const f7 = content.createDiv({ cls: "suiji-editor-field" });
    f7.createEl("label", { text: "首次开始日期" });
    const startInput = f7.createEl("input", { type: "date", value: today() });

    const footer = content.createDiv({ cls: "suiji-confirm-actions" });
    footer.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    footer.createEl("button", { cls: "mod-cta", text: "确认新增", attr: { type: "button" } }).addEventListener("click", () => {
      const name = nameInput.value.trim();
      if (!name) return void this.plugin.notice("请输入规则名称");
      const acc = accountSelect.value || (settings.accounts[0]?.name ?? "");
      const cur = this.plugin.store.accountCurrency(acc);
      const rate = this.plugin.store.rateOf(cur);
      const amt = Number(amountInput.value) || 0;
      const start = startInput.value || today();
      const draft: TransactionDraft = {
        date: start,
        time: "12:00",
        type: typeSelect.value,
        necessity: "必需",
        category: typeSelect.value === "转账" ? "" : catSelect.value,
        subcategory: "",
        member: "",
        store: "",
        project: "",
        account: acc,
        targetAccount: typeSelect.value === "转账" ? (settings.accounts.find((a) => a.name !== acc)?.name ?? "") : "",
        title: name,
        amount: amt,
        expression: "",
        currency: cur,
        rate,
        baseAmount: roundMoney(amt * rate),
        note: "",
        tags: [],
        attachments: [],
        customValues: {}
      };
      const rule: RecurringRule = {
        id: crypto.randomUUID(),
        name,
        draft,
        startDate: start,
        nextDate: start,
        endDate: "",
        frequency: frequencySelect.value as RecurringRule["frequency"],
        enabled: true
      };
      settings.finance.recurring.push(rule);
      this.close();
      void this.onDone().then(() => this.plugin.notice(`已新增周期账「${name}」`));
    });

    window.setTimeout(() => nameInput.focus(), 20);
  }

  onClose(): void { this.contentEl.empty(); }
}
