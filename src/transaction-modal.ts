// 新版可视化极速记账弹窗：分段类型、大金额算式、外币当笔汇率双向反算、跨币种转账双金额、高频排序分类图标网格、Ctrl+V 贴图
import { App, Modal, Notice, TFile } from "obsidian";
import {
  ACCOUNT_GROUPS,
  canRecordTransfer,
  usableDefaultType,
  type BookkeepingSettings,
  type Transaction,
  type TransactionDraft,
  type TransactionType
} from "./types";
import { currentTime, errorMessageZh, evaluateAmount, evaluateSignedAmount, formatMoney, normalizeDate, parseNoteTags, roundMoney, today, uniqueStrings } from "./utils";
import { mergeLegacyTitleAndNote, type TransactionStore } from "./transaction-store";
import { latestRates } from "./finance";
import { iconNameForCategory, svgIcon } from "./icons";
import { LedgerEngine } from "./engine";
import { fmtMoney } from "./ui-kit";

const DEBT_TYPES = ["借出", "代付", "借入", "还款", "收债"];
const NEUTRAL_TYPES = new Set(["转账", "余额变更", "债权变更"]);
const ADJUST_TYPES = ["余额变更", "债权变更"];

type TopTab = "支出" | "收入" | "转账" | "借贷" | "调整";

export interface TemplateHooks {
  onSaveTemplate: (name: string, draft: TransactionDraft) => Promise<unknown>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onOpenManageTemplates?: () => void;
  onDuplicate?: (draft: TransactionDraft) => void;
  onDelete?: (transaction: Transaction) => Promise<void>;
}

export class TransactionModal extends Modal {
  private saving = false;
  private draft: TransactionDraft;
  private pendingAttachments: File[] = [];
  private previewUrls: string[] = [];
  private errorEl!: HTMLElement;
  private entryCurrency: string;
  private entryRate: number;
  private amountInEdited = false;
  private nativeInAmount = 0;
  private continuousMode: boolean;
  private ranks: ReturnType<LedgerEngine["frequencyRank"]> | null = null;
  private recommendedTemplates: Array<{ name: string; draft: TransactionDraft }> = [];
  private tplCreatorOpen = false;
  private tplEditMode = false;
  private showAttachZone = false;
  private catPickerOpen = false;

  constructor(
    app: App,
    private readonly store: TransactionStore,
    private readonly settings: BookkeepingSettings,
    private readonly existing: Transaction | null,
    forceContinuous: boolean,
    private readonly targetMonth: string,
    private readonly onSaved: () => Promise<void>,
    seed?: TransactionDraft,
    preset?: { type?: TransactionType; title?: string; expression?: string; category?: string; account?: string; date?: string },
    private readonly templateHooks?: TemplateHooks
  ) {
    super(app);
    this.continuousMode = !existing && (forceContinuous || Boolean(settings.mobileContinuousEntry));
    this.catPickerOpen = !existing;
    this.draft = existing
      ? this.copyExisting(existing)
      : seed
        ? { ...seed, tags: [...seed.tags], attachments: [...seed.attachments], customValues: { ...seed.customValues }, finance: seed.finance ? { ...seed.finance } : undefined }
        : this.emptyDraft();

    if (preset) {
      if (preset.type) this.draft.type = preset.type;
      if (preset.date) this.draft.date = preset.date;
      if (preset.account) this.draft.account = preset.account;
      if (preset.category) this.draft.category = preset.category;
      if (preset.title) this.draft.title = preset.title;
      if (preset.expression) this.draft.expression = preset.expression;
    }

    this.entryCurrency = this.draft.finance?.currency ?? this.store.accountCurrency(this.draft.account);
    this.entryRate = this.entryCurrency === this.baseCurrency
      ? 1
      : (this.draft.finance?.rate ?? this.store.rateOf(this.entryCurrency));
    if (this.draft.finance) {
      this.draft.expression = this.draft.expression || String(this.draft.finance.nativeAmount);
      this.draft.amount = this.draft.finance.nativeAmount;
    }
    if (this.draft.type === "转账" && this.draft.finance?.nativeAmountIn != null) {
      this.nativeInAmount = this.draft.finance.nativeAmountIn;
      this.amountInEdited = true;
    }
  }

  private get baseCurrency(): string {
    return this.settings.finance.baseCurrency || "CNY";
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-entry-modal", this.existing ? "is-detail-mode" : "is-create-mode"]);
    this.setTitle(this.existing ? "账目详情" : "记一笔");

    // 弹窗级快捷键与 Ctrl+V 粘贴图片
    this.modalEl.addEventListener("paste", (event: ClipboardEvent) => {
      const files: File[] = [];
      const items = event.clipboardData?.items;
      if (items) {
        for (const item of Array.from(items)) {
          if (item.kind === "file") {
            const file = item.getAsFile();
            if (file) files.push(file);
          }
        }
      }
      if (files.length) {
        event.preventDefault();
        this.addPendingFiles(files);
      }
    });

    void this.initAndRender();
  }

  private async initAndRender(): Promise<void> {
    try {
      const engine = await this.store.engine();
      this.ranks = engine.frequencyRank();
      this.recommendedTemplates = engine.recommendTemplates(4);
    } catch {
      this.ranks = null;
      this.recommendedTemplates = [];
    }
    this.renderForm();
  }

  private topTabOf(type: string): TopTab {
    if (type === "支出") return "支出";
    if (type === "收入") return "收入";
    if (type === "转账") return "转账";
    if (DEBT_TYPES.includes(type)) return "借贷";
    return "调整";
  }

  private renderForm(): void {
    const content = this.contentEl;
    content.empty();
    const shell = content.createDiv({ cls: "suiji-entry-shell" });
    const activeTab = this.topTabOf(this.draft.type);
    shell.setAttribute("data-entry-tab", activeTab);
    const transferAvailable = canRecordTransfer(this.settings);

    // 1. 交易类型分段条
    const typeSeg = shell.createDiv({ cls: "suiji-type-seg" });
    const tabs: Array<[TopTab, string]> = [
      ["支出", "支出"],
      ["收入", "收入"],
      ["转账", "转账"],
      ["借贷", "借贷"],
      ["调整", "余额调整"]
    ];
    for (const [tab, label] of tabs) {
      const btn = typeSeg.createEl("button", { text: label });
      if (tab === activeTab) btn.addClass("is-active");
      if (tab === "转账" && !transferAvailable) btn.disabled = true;
      btn.addEventListener("click", () => {
        if (tab === "支出") this.draft.type = "支出";
        else if (tab === "收入") this.draft.type = "收入";
        else if (tab === "转账") this.draft.type = "转账";
        else if (tab === "借贷") this.draft.type = DEBT_TYPES.includes(this.draft.type) ? this.draft.type : "借出";
        else this.draft.type = ADJUST_TYPES.includes(this.draft.type) ? this.draft.type : "余额变更";
        this.syncDefaultCategoryForType();
        this.renderForm();
      });
    }

    if (activeTab === "借贷") {
      const subRow = shell.createDiv({ cls: "suiji-subdebt-row" });
      for (const dt of DEBT_TYPES) {
        const btn = subRow.createEl("button", { text: dt });
        if (this.draft.type === dt) btn.addClass("is-active");
        btn.addEventListener("click", () => { this.draft.type = dt; this.renderForm(); });
      }
    } else if (activeTab === "调整") {
      const subRow = shell.createDiv({ cls: "suiji-subdebt-row" });
      for (const at of ADJUST_TYPES) {
        const btn = subRow.createEl("button", { text: at });
        if (this.draft.type === at) btn.addClass("is-active");
        btn.addEventListener("click", () => { this.draft.type = at; this.renderForm(); });
      }
    }

    // 2. 模板快捷栏（始终展示：已存模板 + 智能高频推荐 + 一键存为模板）
    const templates = this.settings.finance?.templates ?? [];
    let tplCreatorHost: HTMLElement | null = null;
    const applyTemplate = (d: TransactionDraft): void => {
      this.draft.type = d.type;
      this.draft.category = d.category;
      this.draft.subcategory = d.subcategory;
      this.draft.account = d.account || this.draft.account;
      this.draft.targetAccount = d.targetAccount || this.draft.targetAccount;
      this.draft.member = d.member;
      this.draft.store = d.store;
      this.draft.project = d.project;
      this.draft.title = d.title;
      this.draft.note = d.note === "无" ? "" : d.note;
      this.draft.tags = [...(d.tags ?? [])];
      if (d.amount) {
        this.draft.amount = d.amount;
        this.draft.expression = d.expression || String(d.amount);
      } else {
        this.draft.amount = 0;
        this.draft.expression = "";
      }
      this.syncCurrencyFromAccount();
      if (d.finance?.currency === this.entryCurrency && d.finance.rate > 0) {
        this.entryRate = d.finance.rate;
      }
      if (d.type === "转账" && d.finance?.nativeAmountIn != null) {
        this.nativeInAmount = d.finance.nativeAmountIn;
        this.amountInEdited = true;
      } else {
        this.nativeInAmount = 0;
        this.amountInEdited = false;
      }
      this.tplCreatorOpen = false;
      this.renderForm();
    };

    if (!this.existing) {
      const tplBar = shell.createDiv({ cls: "suiji-tpl-bar" });
      tplBar.createSpan({ cls: "suiji-tpl-label", text: "模板" });

      const chipsWrap = tplBar.createDiv({ cls: "suiji-tpl-chips" });
      for (const tpl of templates.slice(0, 10)) {
        const chip = chipsWrap.createDiv({ cls: "suiji-tpl-chip is-saved" });
        const amtBadge = tpl.draft.amount > 0 ? ` · ${fmtMoney(tpl.draft.amount)}` : "";
        const btn = chip.createEl("button", { text: `★ ${tpl.name}${amtBadge}`, attr: { type: "button", title: `套用模板「${tpl.name}」` } });
        btn.addEventListener("click", () => applyTemplate(tpl.draft));
        if (this.tplEditMode) {
          const del = chip.createEl("button", { cls: "suiji-tpl-del", text: "×", attr: { type: "button", title: "删除模板" } });
          del.addEventListener("click", (e) => {
            e.stopPropagation();
            void (async () => {
              if (this.templateHooks) await this.templateHooks.onDeleteTemplate(tpl.id);
              else this.settings.finance.templates = (this.settings.finance.templates ?? []).filter((t) => t.id !== tpl.id);
              this.renderForm();
            })();
          });
        }
      }

      if (templates.length < 5 && this.recommendedTemplates.length) {
        const savedNames = new Set(templates.map((t) => t.name));
        for (const rec of this.recommendedTemplates) {
          if (savedNames.has(rec.name)) continue;
          const chip = chipsWrap.createDiv({ cls: "suiji-tpl-chip is-recommended" });
          const amtBadge = rec.draft.amount > 0 ? ` · ${fmtMoney(rec.draft.amount)}` : "";
          chip.createEl("button", {
            text: `⚡ ${rec.name}${amtBadge}`,
            attr: { type: "button", title: "高频智能推荐模板（点击套用，可点右侧「＋ 存为模板」收藏）" }
          }).addEventListener("click", () => applyTemplate(rec.draft));
        }
      }

      const tplActions = tplBar.createDiv({ cls: "suiji-tpl-actions" });
      const saveTplToggle = tplActions.createEl("button", {
        cls: `suiji-tpl-action-btn${this.tplCreatorOpen ? " is-active" : ""}`,
        text: "＋ 存为模板",
        attr: { type: "button", title: "将当前填好的表单存为常用模板" }
      });
      saveTplToggle.addEventListener("click", () => {
        this.tplCreatorOpen = !this.tplCreatorOpen;
        this.renderForm();
      });
      if (templates.length > 0) {
        tplActions.createEl("button", {
          cls: `suiji-tpl-action-btn${this.tplEditMode ? " is-active" : ""}`,
          text: this.tplEditMode ? "完成" : "删模板",
          attr: { type: "button", title: "快速删除模板芯片" }
        }).addEventListener("click", () => {
          this.tplEditMode = !this.tplEditMode;
          this.renderForm();
        });
      }
      if (this.templateHooks?.onOpenManageTemplates) {
        tplActions.createEl("button", {
          cls: "suiji-tpl-action-btn",
          text: "模板管理",
          attr: { type: "button", title: "打开独立模板管理页（新建 / 编辑 / 删除）" }
        }).addEventListener("click", () => {
          this.close();
          this.templateHooks?.onOpenManageTemplates?.();
        });
      }
      tplCreatorHost = shell.createDiv();
    }

    // 3. 金额收据主卡（居中大金额 + 分类摘要胶囊；详情页默认收起分类网格以保持界面极度清爽）
    const isAdjust = ADJUST_TYPES.includes(this.draft.type);
    const isNeutral = NEUTRAL_TYPES.has(this.draft.type);
    const isDebt = DEBT_TYPES.includes(this.draft.type);
    const showCategoryBlock = !isNeutral && !isDebt && this.settings.enableCategory;

    const amountHero = shell.createDiv({ cls: "suiji-amount-hero" });
    const amountLine = amountHero.createDiv({ cls: "suiji-amount-line" });
    const curBadge = amountLine.createSpan({ cls: "suiji-amount-cur", text: this.entryCurrency === "CNY" ? "¥" : this.entryCurrency });
    const amountInput = amountLine.createEl("input", {
      type: "text",
      cls: "suiji-amount-input",
      placeholder: isAdjust ? "± 增减金额" : "0.00",
      value: this.draft.expression || (this.draft.amount ? String(this.draft.amount) : "")
    });
    amountInput.inputMode = "decimal";
    const syncAmountWidth = (): void => {
      const len = Math.max(amountInput.value.trim().length, 3);
      amountInput.style.width = `${Math.min(Math.max(len + 0.8, 3.6), 14)}ch`;
    };
    syncAmountWidth();
    const evalSpan = amountHero.createSpan({ cls: "suiji-amount-eval" });

    let catSummaryBtn: HTMLButtonElement | null = null;
    if (showCategoryBlock) {
      catSummaryBtn = amountHero.createEl("button", {
        cls: `suiji-cat-summary-pill${this.catPickerOpen ? " is-open" : ""}`,
        attr: { type: "button", title: "点击展开或收起分类选择" }
      });
    }

    // 4. 外币当笔汇率条（非本位币自动展示，本位币自动隐藏）
    const fxContainer = shell.createDiv();
    // 5. 分类抽屉（新建默认展开；账目详情点击上方分类胶囊时按需展开）
    const catDrawerContainer = shell.createDiv();

    const evalNative = (): number | null => {
      const raw = amountInput.value.trim();
      if (!raw) return this.settings.allowEmptyAmount ? 0 : null;
      try {
        return isAdjust ? evaluateSignedAmount(raw) : evaluateAmount(raw);
      } catch {
        return null;
      }
    };

    let baseInput: HTMLInputElement | null = null;
    let rateInput: HTMLInputElement | null = null;
    let amountInInput: HTMLInputElement | null = null;
    let fxHintEl: HTMLElement | null = null;

    const refreshEvalAndFx = (): void => {
      const native = evalNative();
      if (native !== null && /[+\-*/×÷()]/.test(amountInput.value.trim())) {
        evalSpan.setText(`= ${fmtMoney(native)}`);
      } else {
        evalSpan.setText("");
      }
      if (native !== null && baseInput && document.activeElement !== baseInput) {
        baseInput.value = String(roundMoney(native * this.entryRate));
      }
      if (native !== null && amountInInput && !this.amountInEdited && this.draft.targetAccount) {
        const inCur = this.store.accountCurrency(this.draft.targetAccount);
        const inRate = this.store.rateOf(inCur);
        const est = inCur === this.entryCurrency ? native : roundMoney(native * this.entryRate / (inRate || 1));
        this.nativeInAmount = est;
        amountInInput.value = String(est);
      }
      if (fxHintEl && native !== null && this.draft.targetAccount) {
        const inCur = this.store.accountCurrency(this.draft.targetAccount);
        const inAmt = Number(amountInInput?.value ?? this.nativeInAmount);
        if (native > 0 && Number.isFinite(inAmt) && inAmt > 0 && inCur !== this.entryCurrency) {
          fxHintEl.setText(`隐含换汇 1 ${this.entryCurrency} = ${(inAmt / native).toFixed(4)} ${inCur}`);
        } else {
          fxHintEl.setText("");
        }
      }
    };

    const renderFxBar = (): void => {
      fxContainer.empty();
      curBadge.setText(this.entryCurrency === "CNY" ? "¥" : this.entryCurrency);
      baseInput = null;
      rateInput = null;
      if (this.entryCurrency === this.baseCurrency) return;

      const bar = fxContainer.createDiv({ cls: "suiji-fx-bar" });
      bar.createSpan({ text: `当笔汇率 1 ${this.entryCurrency} =` });
      rateInput = bar.createEl("input", { type: "number", value: String(this.entryRate), attr: { step: "0.000001", min: "0.000001" } });
      bar.createSpan({ text: `${this.baseCurrency}　≈ 折合` });
      const curNative = evalNative() ?? 0;
      baseInput = bar.createEl("input", { type: "number", value: String(roundMoney(curNative * this.entryRate)), attr: { step: "0.01" } });
      bar.createSpan({ text: this.baseCurrency });

      rateInput.addEventListener("input", () => {
        const r = Number(rateInput!.value);
        if (Number.isFinite(r) && r > 0) {
          this.entryRate = r;
          const n = evalNative();
          if (n !== null && baseInput) baseInput.value = String(roundMoney(n * r));
          refreshEvalAndFx();
        }
      });

      baseInput.addEventListener("input", () => {
        const b = Number(baseInput!.value);
        const n = evalNative();
        if (Number.isFinite(b) && n !== null && n > 0 && b > 0) {
          const derived = Number((b / n).toFixed(6));
          this.entryRate = derived;
          if (rateInput) rateInput.value = String(derived);
          refreshEvalAndFx();
        }
      });

      const fetchBtn = bar.createEl("button", { cls: "suiji-fx-btn", text: "↻ 参考汇率", attr: { type: "button", title: "拉取实时参考汇率仅填入本笔，不改全局基准汇率" } });
      fetchBtn.addEventListener("click", () => {
        fetchBtn.setText("获取中…");
        fetchBtn.disabled = true;
        void latestRates(this.baseCurrency, [this.entryCurrency])
          .then((res) => {
            const q = res[this.entryCurrency];
            if (q && q.rate > 0) {
              this.entryRate = Number(q.rate.toFixed(6));
              if (rateInput) rateInput.value = String(this.entryRate);
              const n = evalNative();
              if (n !== null && baseInput) baseInput.value = String(roundMoney(n * this.entryRate));
              new Notice(`参考汇率：1 ${this.entryCurrency} = ${this.entryRate} ${this.baseCurrency}（${q.date}）`);
            }
          })
          .catch((err) => new Notice(errorMessageZh(err)))
          .finally(() => {
            fetchBtn.setText("↻ 参考汇率");
            fetchBtn.disabled = false;
          });
      });
    };

    const renderCatSummaryPill = (): void => {
      if (!catSummaryBtn) return;
      catSummaryBtn.empty();
      catSummaryBtn.toggleClass("is-open", this.catPickerOpen);
      const catLabel = this.draft.category || "未分类";
      const subLabel = this.draft.subcategory || "";
      const { icon, color } = iconNameForCategory(catLabel, subLabel, this.draft.type);
      const dot = catSummaryBtn.createSpan({ cls: "suiji-cat-dot is-sm" });
      dot.style.setProperty("--cat-color", color);
      dot.appendChild(svgIcon(icon, 14));
      if (subLabel) {
        catSummaryBtn.createSpan({ cls: "suiji-cat-summary-parent", text: catLabel });
        catSummaryBtn.createSpan({ cls: "suiji-cat-summary-sep", text: "·" });
        catSummaryBtn.createSpan({ cls: "suiji-cat-summary-main", text: subLabel });
      } else {
        catSummaryBtn.createSpan({ cls: "suiji-cat-summary-main", text: catLabel });
      }
      catSummaryBtn.createSpan({ cls: "suiji-cat-summary-caret", text: this.catPickerOpen ? "▴" : "▾" });
    };

    const renderCategoryDrawer = (): void => {
      catDrawerContainer.empty();
      if (!showCategoryBlock || !this.catPickerOpen) return;
      const isIncome = this.store.typeEffect(this.draft.type) === "positive";
      const catList = isIncome
        ? (this.ranks?.incomeCategories.length ? this.ranks.incomeCategories : this.settings.incomeCategories)
        : (this.ranks?.expenseCategories.length ? this.ranks.expenseCategories : this.settings.categories);

      const drawer = catDrawerContainer.createDiv({ cls: "suiji-cat-drawer" });
      const catGrid = drawer.createDiv({ cls: "suiji-cat-grid" });
      const subBox = drawer.createDiv({ cls: "suiji-subcat-pills" });

      const renderSubPills = (): void => {
        subBox.empty();
        const key = `${isIncome ? "income" : "expense"}:${this.draft.category}`;
        const subs = this.ranks?.subcategories[key] ?? this.settings.subcategories?.[key] ?? [];
        if (!subs.length) return;
        const nonePill = subBox.createEl("button", { cls: `suiji-subcat-pill${!this.draft.subcategory ? " is-active" : ""}`, text: "无二级", attr: { type: "button" } });
        nonePill.addEventListener("click", () => {
          this.draft.subcategory = "";
          renderSubPills();
          renderCatSummaryPill();
        });
        for (const sub of subs) {
          const pill = subBox.createEl("button", { cls: `suiji-subcat-pill${this.draft.subcategory === sub ? " is-active" : ""}`, text: sub, attr: { type: "button" } });
          pill.addEventListener("click", () => {
            this.draft.subcategory = sub;
            renderSubPills();
            renderCatSummaryPill();
          });
        }
      };

      const renderCatItems = (): void => {
        catGrid.empty();
        for (const cat of catList) {
          const { icon, color } = iconNameForCategory(cat, "", this.draft.type);
          const item = catGrid.createDiv({ cls: `suiji-cat-item${this.draft.category === cat ? " is-active" : ""}` });
          const dot = item.createDiv({ cls: "suiji-cat-dot" });
          dot.style.setProperty("--cat-color", color);
          dot.appendChild(svgIcon(icon, 16));
          item.createDiv({ cls: "suiji-cat-name", text: cat });
          item.addEventListener("click", () => {
            this.draft.category = cat;
            this.draft.subcategory = "";
            renderCatItems();
            renderSubPills();
            renderCatSummaryPill();
          });
        }
      };

      renderCatItems();
      renderSubPills();
    };

    if (catSummaryBtn) {
      renderCatSummaryPill();
      catSummaryBtn.addEventListener("click", () => {
        this.catPickerOpen = !this.catPickerOpen;
        renderCatSummaryPill();
        renderCategoryDrawer();
      });
    }
    renderCategoryDrawer();

    // 6. Apple 金融风分组内嵌卡片区（核心账户/时间卡片 + 三列归属维度卡片 + 全宽备注与凭证卡片）
    const formCards = shell.createDiv({ cls: "suiji-form-cards" });
    const coreCard = formCards.createDiv({ cls: "suiji-form-card" });
    const transferContainer = coreCard.createDiv({ cls: "suiji-transfer-rows" });
    const dualTransferHost = formCards.createDiv();

    const renderTransferBlock = (): void => {
      transferContainer.empty();
      dualTransferHost.empty();
      amountInInput = null;
      fxHintEl = null;
      if (this.draft.type !== "转账") return;

      const outRow = transferContainer.createDiv({ cls: "suiji-form-row" });
      outRow.createSpan({ cls: "suiji-form-label", text: "转出账户" });
      const outCtrl = outRow.createDiv({ cls: "suiji-form-ctrl is-inline" });
      const outSelect = this.createGroupedAccountSelect(outCtrl, this.draft.account);
      outSelect.addClass("suiji-form-select");
      const swapBtn = outCtrl.createEl("button", { cls: "suiji-swap-btn", text: "⇄ 互换", attr: { type: "button", title: "互换转出/转入账户" } });

      const inRow = transferContainer.createDiv({ cls: "suiji-form-row" });
      inRow.createSpan({ cls: "suiji-form-label", text: "转入账户" });
      const inCtrl = inRow.createDiv({ cls: "suiji-form-ctrl" });
      const inSelect = this.createGroupedAccountSelect(inCtrl, this.draft.targetAccount);
      inSelect.addClass("suiji-form-select");

      outSelect.addEventListener("change", () => {
        this.draft.account = outSelect.value;
        this.syncCurrencyFromAccount();
        renderFxBar();
        renderTransferBlock();
      });
      inSelect.addEventListener("change", () => {
        this.draft.targetAccount = inSelect.value;
        this.amountInEdited = false;
        renderTransferBlock();
      });
      swapBtn.addEventListener("click", () => {
        const tmp = this.draft.account;
        this.draft.account = this.draft.targetAccount || tmp;
        this.draft.targetAccount = tmp;
        this.amountInEdited = false;
        this.syncCurrencyFromAccount();
        renderFxBar();
        renderTransferBlock();
      });

      const inCur = this.draft.targetAccount ? this.store.accountCurrency(this.draft.targetAccount) : this.baseCurrency;
      if (this.draft.targetAccount && inCur !== this.entryCurrency) {
        const dualBar = dualTransferHost.createDiv({ cls: "suiji-fx-bar" });
        dualBar.createSpan({ text: `跨币种转入 (${inCur}) 实收金额：` });
        const curNative = evalNative() ?? 0;
        const inRate = this.store.rateOf(inCur);
        const defaultIn = this.amountInEdited
          ? this.nativeInAmount
          : roundMoney(curNative * this.entryRate / (inRate || 1));
        this.nativeInAmount = defaultIn;
        amountInInput = dualBar.createEl("input", { type: "number", value: String(defaultIn), attr: { step: "0.01", min: "0" } });
        fxHintEl = dualBar.createSpan({ cls: "suiji-muted" });
        amountInInput.addEventListener("input", () => {
          this.amountInEdited = true;
          this.nativeInAmount = Number(amountInInput!.value) || 0;
          refreshEvalAndFx();
        });
      }
      refreshEvalAndFx();
    };

    amountInput.addEventListener("input", () => {
      this.draft.expression = amountInput.value;
      syncAmountWidth();
      refreshEvalAndFx();
    });

    renderFxBar();
    renderTransferBlock();

    if (this.draft.type !== "转账" && this.settings.enableAccount) {
      const accRow = coreCard.createDiv({ cls: "suiji-form-row" });
      accRow.createSpan({ cls: "suiji-form-label", text: "账户" });
      const accCtrl = accRow.createDiv({ cls: "suiji-form-ctrl" });
      const accSelect = this.createGroupedAccountSelect(accCtrl, this.draft.account);
      accSelect.addClass("suiji-form-select");
      accSelect.addEventListener("change", () => {
        this.draft.account = accSelect.value;
        this.syncCurrencyFromAccount();
        renderFxBar();
        refreshEvalAndFx();
      });
    }

    const timeRow = coreCard.createDiv({ cls: "suiji-form-row" });
    timeRow.createSpan({ cls: "suiji-form-label", text: "时间" });
    const timeCtrls = timeRow.createDiv({ cls: "suiji-time-controls" });
    const dateInput = timeCtrls.createEl("input", { cls: "suiji-inline-input", type: "date", value: this.draft.date });
    const timeInput = timeCtrls.createEl("input", { cls: "suiji-inline-input is-time", type: "time", value: this.draft.time.slice(0, 5) });
    dateInput.addEventListener("change", () => { this.draft.date = dateInput.value; });
    timeInput.addEventListener("change", () => { this.draft.time = timeInput.value; });

    // 归属维度卡片（成员 / 商家 / 项目：三列对称排版，空值“无”自动淡化显示）
    const triCard = formCards.createDiv({ cls: "suiji-form-card is-tri-grid" });
    const syncEmptyTone = (sel: HTMLSelectElement): void => {
      sel.toggleClass("is-empty", !sel.value);
    };

    const memberCell = triCard.createDiv({ cls: "suiji-tri-cell" });
    memberCell.createSpan({ cls: "suiji-tri-label", text: "成员" });
    const memberSelect = memberCell.createEl("select", { cls: "suiji-form-select" });
    memberSelect.createEl("option", { text: "无", value: "" });
    const memberList = this.ranks?.members.length ? this.ranks.members : this.settings.members;
    for (const m of uniqueStrings([...memberList, this.draft.member])) {
      memberSelect.createEl("option", { text: m, value: m });
    }
    memberSelect.value = this.draft.member;
    syncEmptyTone(memberSelect);
    memberSelect.addEventListener("change", () => { this.draft.member = memberSelect.value; syncEmptyTone(memberSelect); });

    const storeCell = triCard.createDiv({ cls: "suiji-tri-cell" });
    storeCell.createSpan({ cls: "suiji-tri-label", text: "商家" });
    const storeSelect = storeCell.createEl("select", { cls: "suiji-form-select" });
    storeSelect.createEl("option", { text: "无", value: "" });
    const storeList = this.ranks?.stores.length ? this.ranks.stores : this.settings.stores;
    for (const s of uniqueStrings([...storeList, this.draft.store])) {
      storeSelect.createEl("option", { text: s, value: s });
    }
    storeSelect.value = this.draft.store;
    syncEmptyTone(storeSelect);
    storeSelect.addEventListener("change", () => { this.draft.store = storeSelect.value; syncEmptyTone(storeSelect); });

    const projCell = triCard.createDiv({ cls: "suiji-tri-cell" });
    projCell.createSpan({ cls: "suiji-tri-label", text: "项目" });
    const projSelect = projCell.createEl("select", { cls: "suiji-form-select" });
    projSelect.createEl("option", { text: "无", value: "" });
    const projList = this.ranks?.projects.length ? this.ranks.projects : this.settings.projects;
    for (const p of uniqueStrings([...projList, this.draft.project])) {
      projSelect.createEl("option", { text: p, value: p });
    }
    projSelect.value = this.draft.project;
    syncEmptyTone(projSelect);
    projSelect.addEventListener("change", () => { this.draft.project = projSelect.value; syncEmptyTone(projSelect); });

    // 说明与凭证卡片（全宽自适应多行备注 + 底部融合图片凭证区）
    const noteCard = formCards.createDiv({ cls: "suiji-form-card is-note-card" });
    const noteHead = noteCard.createDiv({ cls: "suiji-note-card-head" });
    noteHead.createSpan({ cls: "suiji-tri-label", text: "备注 / 说明" });
    noteHead.createSpan({ cls: "suiji-note-hint", text: "支持 #标签" });

    const displayNote = mergeLegacyTitleAndNote(this.draft.title || "", this.draft.note || "", {
      type: this.draft.type,
      category: this.draft.category,
      subcategory: this.draft.subcategory
    });
    const noteInput = noteCard.createEl("textarea", {
      cls: "suiji-note-textarea",
      placeholder: "添加交易说明或备注，如：工作餐 #报销",
      attr: { rows: "1" }
    });
    noteInput.value = [this.draft.tags.map((t) => `#${t}`).join(" "), displayNote].filter(Boolean).join(" ");
    const syncNoteHeight = (): void => {
      noteInput.style.height = "auto";
      if (noteInput.scrollHeight > 0) {
        noteInput.style.height = `${Math.max(26, Math.min(noteInput.scrollHeight, 130))}px`;
      }
    };
    window.setTimeout(syncNoteHeight, 0);
    noteInput.addEventListener("input", () => {
      syncNoteHeight();
      const parsed = parseNoteTags(noteInput.value);
      this.draft.note = parsed.note;
      this.draft.tags = parsed.tags;
      this.draft.title = parsed.note || this.draft.subcategory || this.draft.category || this.draft.type;
    });

    // 内嵌图片凭证条（支持拖拽、点击、Ctrl+V 贴图）
    const attachVisible = this.settings.enableEntryAttachments || this.showAttachZone || this.pendingAttachments.length > 0 || this.draft.attachments.length > 0;
    const attachWrap = noteCard.createDiv({ cls: "suiji-attach-strip" });
    if (!attachVisible) {
      const compactAttach = attachWrap.createEl("button", {
        cls: "suiji-attach-trigger",
        text: "+ 添加图片",
        attr: { type: "button", title: "添加图片凭证（支持拖拽或 Ctrl+V 直接粘贴截图）" }
      });
      compactAttach.addEventListener("click", () => {
        this.showAttachZone = true;
        this.renderForm();
      });
      this.onAttachmentAdded = () => {
        this.showAttachZone = true;
        this.renderForm();
      };
    } else {
      const dropzone = attachWrap.createDiv({ cls: "suiji-dropzone", text: "📎 拖拽图片到此、点击选择，或 Ctrl+V 粘贴截图" });
      const fileInput = attachWrap.createEl("input", { type: "file", attr: { accept: "image/*", multiple: "true", style: "display:none" } });
      const list = attachWrap.createDiv({ cls: "suiji-editor-attachments" });
      list.style.marginTop = "6px";

      const refreshAttachList = (): void => {
        this.previewUrls.forEach((u) => URL.revokeObjectURL(u));
        this.previewUrls = [];
        list.empty();
        for (const p of this.draft.attachments) {
          const chip = list.createSpan({ cls: "suiji-attach-chip" });
          const vf = this.app.vault.getAbstractFileByPath(p);
          if (vf instanceof TFile) {
            chip.createEl("img", { attr: { src: this.app.vault.getResourcePath(vf), title: p } })
              .addEventListener("click", () => void this.app.workspace.getLeaf(false).openFile(vf));
          } else {
            chip.createSpan({ text: p.split("/").pop() ?? p });
          }
          chip.createEl("button", { text: "✕", attr: { type: "button" } }).addEventListener("click", () => {
            this.draft.attachments = this.draft.attachments.filter((x) => x !== p);
            refreshAttachList();
          });
        }
        this.pendingAttachments.forEach((file, idx) => {
          const chip = list.createSpan({ cls: "suiji-attach-chip" });
          const url = URL.createObjectURL(file);
          this.previewUrls.push(url);
          chip.createEl("img", { attr: { src: url, title: file.name } });
          chip.createEl("button", { text: "✕", attr: { type: "button" } }).addEventListener("click", () => {
            this.pendingAttachments.splice(idx, 1);
            refreshAttachList();
          });
        });
      };

      this.onAttachmentAdded = refreshAttachList;
      dropzone.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        if (fileInput.files?.length) this.addPendingFiles(Array.from(fileInput.files));
        fileInput.value = "";
      });
      dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.addClass("is-dragover"); });
      dropzone.addEventListener("dragleave", () => dropzone.removeClass("is-dragover"));
      dropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        dropzone.removeClass("is-dragover");
        if (e.dataTransfer?.files?.length) this.addPendingFiles(Array.from(e.dataTransfer.files));
      });
      refreshAttachList();
    }

    // 若展开了「存为模板」内联保存条，在此绑定当前表单值并渲染
    if (tplCreatorHost && this.tplCreatorOpen) {
      const creator = tplCreatorHost.createDiv({ cls: "suiji-tpl-creator" });
      const suggestedName = this.draft.type === "转账"
        ? `${this.draft.account}→${this.draft.targetAccount || "账户"}`
        : `${this.draft.subcategory || this.draft.category || this.draft.type}${this.draft.account ? ` · ${this.draft.account}` : ""}`;
      const tplNameInput = creator.createEl("input", { type: "text", placeholder: "输入模板名称（如：工作日午餐）", value: suggestedName });
      creator.createEl("button", { cls: "mod-cta", text: "保存模板", attr: { type: "button" } }).addEventListener("click", () => {
        const name = tplNameInput.value.trim();
        if (!name) return void new Notice("请输入模板名称");
        const parsedAmt = evalNative();
        const parsedNote = parseNoteTags(noteInput.value);
        const tplAmt = parsedAmt !== null ? parsedAmt : 0;
        const tplDraft: TransactionDraft = {
          ...this.draft,
          date: today(),
          amount: tplAmt,
          expression: tplAmt > 0 ? String(tplAmt) : "",
          currency: this.entryCurrency,
          rate: this.entryRate,
          baseAmount: roundMoney(tplAmt * this.entryRate),
          note: parsedNote.note,
          tags: parsedNote.tags,
          title: parsedNote.note || this.draft.subcategory || this.draft.category || this.draft.type,
          attachments: [],
          customValues: { ...this.draft.customValues },
          ...(this.entryCurrency !== this.baseCurrency ? {
            finance: { currency: this.entryCurrency, baseCurrency: this.baseCurrency, nativeAmount: tplAmt, rate: this.entryRate, rateDate: today(), rateSource: "manual" as const }
          } : {})
        };
        void (async () => {
          if (this.templateHooks) {
            await this.templateHooks.onSaveTemplate(name, tplDraft);
          } else {
            const list = this.settings.finance.templates ?? (this.settings.finance.templates = []);
            list.unshift({ id: crypto.randomUUID(), name, draft: tplDraft });
          }
          this.tplCreatorOpen = false;
          new Notice(`★ 已存为模板「${name}」`);
          this.renderForm();
        })();
      });
      creator.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => {
        this.tplCreatorOpen = false;
        this.renderForm();
      });
    }

    this.errorEl = shell.createDiv({ cls: "suiji-error-box" });

    // 9. 底部操作栏（新增：默认单笔记账 + 保存并再记；详情编辑：删除(7秒撤销) / 复制再记 / ★ 存为模板 / 取消 / 保存修改）
    const footer = shell.createDiv({ cls: "suiji-entry-footer" });
    if (!this.existing) {
      const contLabel = footer.createEl("label", { cls: "suiji-entry-cont-label" });
      const contCheck = contLabel.createEl("input", { type: "checkbox" });
      contCheck.checked = this.continuousMode;
      contCheck.addEventListener("change", () => { this.continuousMode = contCheck.checked; });
      contLabel.appendText(" 连续记账");
    } else {
      const detailActions = footer.createDiv({ cls: "suiji-entry-detail-actions" });
      detailActions.createEl("button", { cls: "suiji-btn-danger-soft", text: "删除", attr: { type: "button" } }).addEventListener("click", () => {
        const targetTx = this.existing!;
        this.close();
        void (async () => {
          if (this.templateHooks?.onDelete) {
            await this.templateHooks.onDelete(targetTx);
          } else {
            await this.store.stageRemove(targetTx);
            await this.onSaved();
            new Notice(`已删除「${targetTx.title || targetTx.category || targetTx.type}」`);
          }
        })();
      });
      detailActions.createEl("button", { text: "复制再记", attr: { type: "button" } }).addEventListener("click", () => {
        const parsedNote = parseNoteTags(noteInput.value);
        const parsedAmt = evalNative();
        const amt = parsedAmt !== null ? parsedAmt : this.draft.amount;
        const cloned: TransactionDraft = {
          ...this.draft,
          date: today(),
          time: currentTime(),
          amount: amt,
          expression: amt ? String(amt) : "",
          note: parsedNote.note,
          tags: parsedNote.tags,
          title: parsedNote.note || this.draft.subcategory || this.draft.category || this.draft.type,
          attachments: [],
          customValues: { ...this.draft.customValues },
          ...(this.entryCurrency !== this.baseCurrency ? {
            finance: { currency: this.entryCurrency, baseCurrency: this.baseCurrency, nativeAmount: amt, rate: this.entryRate, rateDate: today(), rateSource: "manual" as const }
          } : {})
        };
        this.close();
        this.templateHooks?.onDuplicate?.(cloned);
      });
      detailActions.createEl("button", { text: "★ 存为模板", attr: { type: "button" } }).addEventListener("click", () => {
        const parsedNote = parseNoteTags(noteInput.value);
        const parsedAmt = evalNative();
        const tplAmt = parsedAmt !== null ? parsedAmt : 0;
        const tplName = this.draft.type === "转账"
          ? `${this.draft.account}→${this.draft.targetAccount || "账户"}`
          : `${this.draft.subcategory || this.draft.category || this.draft.type}${this.draft.account ? ` · ${this.draft.account}` : ""}`;
        const tplDraft: TransactionDraft = {
          ...this.draft,
          date: today(),
          amount: tplAmt,
          expression: tplAmt > 0 ? String(tplAmt) : "",
          currency: this.entryCurrency,
          rate: this.entryRate,
          baseAmount: roundMoney(tplAmt * this.entryRate),
          note: parsedNote.note,
          tags: parsedNote.tags,
          title: parsedNote.note || this.draft.subcategory || this.draft.category || this.draft.type,
          attachments: [],
          customValues: { ...this.draft.customValues },
          ...(this.entryCurrency !== this.baseCurrency ? {
            finance: { currency: this.entryCurrency, baseCurrency: this.baseCurrency, nativeAmount: tplAmt, rate: this.entryRate, rateDate: today(), rateSource: "manual" as const }
          } : {})
        };
        void (async () => {
          if (this.templateHooks) {
            await this.templateHooks.onSaveTemplate(tplName, tplDraft);
          } else {
            const list = this.settings.finance.templates ?? (this.settings.finance.templates = []);
            list.unshift({ id: crypto.randomUUID(), name: tplName, draft: tplDraft });
          }
          new Notice(`★ 已存为模板「${tplName}」`);
        })();
      });
    }

    const btns = footer.createDiv({ cls: "suiji-actions" });
    btns.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", () => this.close());
    const saveAndContinue = (stayOpen: boolean): void => {
      void (async () => {
        if (this.saving) return;
        this.saving = true;
        try {
          await this.submit(amountInput, noteInput);
          if (!this.existing && stayOpen) {
            this.resetForNextEntry();
            this.renderForm();
          } else {
            this.close();
          }
        } catch (error) {
          this.errorEl.setText(errorMessageZh(error, "保存失败，请检查输入"));
        } finally {
          this.saving = false;
        }
      })();
    };
    if (!this.existing) {
      btns.createEl("button", { text: "保存并再记", attr: { type: "button" } }).addEventListener("click", () => saveAndContinue(true));
    }
    const saveBtn = btns.createEl("button", {
      cls: "mod-cta",
      text: this.existing ? "保存修改" : "保存账目 (Ctrl+Enter)",
      attr: { type: "button" }
    });

    const handleSave = (): void => saveAndContinue(this.continuousMode);

    saveBtn.addEventListener("click", handleSave);
    shell.addEventListener("keydown", (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        handleSave();
      }
    });

    if (!this.existing) {
      window.setTimeout(() => {
        amountInput.focus();
      }, 30);
    }
  }

  private onAttachmentAdded: (() => void) | null = null;

  private addPendingFiles(files: File[]): void {
    const keys = new Set(this.pendingAttachments.map((f) => `${f.name}|${f.size}|${f.lastModified}`));
    for (const file of files) {
      const k = `${file.name}|${file.size}|${file.lastModified}`;
      if (!keys.has(k)) {
        this.pendingAttachments.push(file);
        keys.add(k);
      }
    }
    this.onAttachmentAdded?.();
  }

  private createGroupedAccountSelect(parent: HTMLElement, current: string): HTMLSelectElement {
    const select = parent.createEl("select");
    const accounts = this.settings.accounts;
    const rankOrder = this.ranks?.accounts ?? [];
    const orderIdx = new Map(rankOrder.map((n, i) => [n, i]));

    const groups = new Map<string, typeof accounts>();
    for (const acc of accounts) {
      if (acc.hidden && acc.name !== current) continue;
      const g = acc.group ?? "现金账户";
      const list = groups.get(g) ?? [];
      list.push(acc);
      groups.set(g, list);
    }

    for (const g of ACCOUNT_GROUPS) {
      const list = groups.get(g);
      if (!list?.length) continue;
      list.sort((a, b) => (orderIdx.get(a.name) ?? 999) - (orderIdx.get(b.name) ?? 999));
      const optgroup = select.createEl("optgroup", { attr: { label: g } });
      for (const acc of list) {
        const cur = acc.currency ?? this.baseCurrency;
        const label = `${acc.name}${cur !== this.baseCurrency ? ` (${cur})` : ""}`;
        optgroup.createEl("option", { text: label, value: acc.name });
      }
    }
    if (current) select.value = current;
    return select;
  }

  private syncCurrencyFromAccount(): void {
    const cur = this.store.accountCurrency(this.draft.account);
    this.entryCurrency = cur;
    this.entryRate = cur === this.baseCurrency ? 1 : this.store.rateOf(cur);
  }

  private syncDefaultCategoryForType(): void {
    if (NEUTRAL_TYPES.has(this.draft.type) || DEBT_TYPES.includes(this.draft.type)) return;
    const isIncome = this.store.typeEffect(this.draft.type) === "positive";
    const list = isIncome ? this.settings.incomeCategories : this.settings.categories;
    if (!list.includes(this.draft.category)) {
      this.draft.category = isIncome
        ? (this.settings.defaultIncomeCategory || list[0] || "其他收入")
        : (this.settings.defaultCategory || list[0] || "未分类");
      this.draft.subcategory = "";
    }
  }

  private resetForNextEntry(): void {
    this.draft.title = "";
    this.draft.amount = 0;
    this.draft.expression = "";
    this.draft.note = "";
    this.draft.tags = [];
    this.draft.attachments = [];
    this.draft.finance = undefined;
    this.pendingAttachments = [];
    this.amountInEdited = false;
    this.nativeInAmount = 0;
    this.syncCurrencyFromAccount();
  }

  private async submit(amountInput: HTMLInputElement, noteInput: HTMLInputElement | HTMLTextAreaElement): Promise<void> {
    this.errorEl.empty();
    const date = normalizeDate(this.draft.date);
    const errors: string[] = [];
    if (!date) errors.push("请选择真实存在的有效日期");
    else this.draft.date = date;

    const time = this.draft.time.match(/^(\d{2}):(\d{2})/);
    if (!time || Number(time[1]) > 23 || Number(time[2]) > 59) errors.push("请选择有效时间");

    if (this.settings.enableAccount && !this.draft.account) {
      errors.push("请选择账户");
    }
    if (this.draft.type === "转账" && (!this.draft.targetAccount || this.draft.targetAccount === this.draft.account)) {
      errors.push("转出账户和转入账户不能相同");
    }

    const expr = amountInput.value.trim();
    const isAdjust = ADJUST_TYPES.includes(this.draft.type);
    let nativeAmount = 0;
    if (!expr && this.settings.allowEmptyAmount) {
      nativeAmount = 0;
    } else if (!expr) {
      errors.push("金额不得为空");
    } else {
      try {
        nativeAmount = isAdjust ? evaluateSignedAmount(expr) : evaluateAmount(expr);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : "金额或算式无效");
      }
    }

    if (this.entryCurrency !== this.baseCurrency && (!Number.isFinite(this.entryRate) || this.entryRate <= 0)) {
      errors.push("汇率必须大于 0");
    }

    if (errors.length) throw new Error(errors.join("\n"));

    const parsedNote = parseNoteTags(noteInput.value);
    this.draft.note = parsedNote.note;
    this.draft.tags = parsedNote.tags;
    this.draft.title = "";

    for (const file of this.pendingAttachments) {
      const stored = await this.store.saveAttachment(file, this.draft);
      this.draft.attachments = [...new Set([...this.draft.attachments, stored.path])];
    }
    this.pendingAttachments = [];

    const inCur = this.draft.type === "转账" && this.draft.targetAccount
      ? this.store.accountCurrency(this.draft.targetAccount)
      : this.baseCurrency;
    const isCrossTransfer = this.draft.type === "转账" && this.draft.targetAccount !== "" && inCur !== this.entryCurrency;

    this.draft.amount = nativeAmount;
    this.draft.currency = this.entryCurrency;
    this.draft.rate = this.entryRate;
    this.draft.baseAmount = roundMoney(nativeAmount * this.entryRate);

    if (this.entryCurrency !== this.baseCurrency || isCrossTransfer) {
      const nativeIn = isCrossTransfer
        ? roundMoney(this.amountInEdited ? this.nativeInAmount : (nativeAmount * this.entryRate / (this.store.rateOf(inCur) || 1)))
        : undefined;
      this.draft.finance = {
        ...(this.draft.finance ?? {}),
        currency: this.entryCurrency,
        baseCurrency: this.baseCurrency,
        nativeAmount,
        rate: this.entryRate,
        rateDate: date ?? today(),
        rateSource: "manual",
        ...(typeof nativeIn === "number" ? { nativeAmountIn: nativeIn, rateIn: this.store.rateOf(inCur) } : {})
      };
    } else {
      this.draft.finance = undefined;
    }

    if (this.existing) await this.store.update(this.existing, this.draft);
    else await this.store.create(this.draft);

    new Notice(
      this.existing
        ? "账目已更新"
        : `已记录：${this.draft.note || this.draft.subcategory || this.draft.category || this.draft.type} ${formatMoney(roundMoney(nativeAmount * this.entryRate), this.settings.currency, this.settings.numberGrouping)}`
    );
    await this.onSaved();
  }

  onClose(): void {
    this.previewUrls.forEach((url) => URL.revokeObjectURL(url));
    this.previewUrls = [];
    this.contentEl.empty();
  }

  private emptyDraft(): TransactionDraft {
    const accountNames = this.settings.accounts.map((account) => account.name);
    const account = accountNames.includes(this.settings.defaultAccount) ? this.settings.defaultAccount : (accountNames[0] ?? "默认账户");
    const month = /^\d{4}-\d{2}$/.test(this.targetMonth) ? this.targetMonth : today().slice(0, 7);
    const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    const day = String(Math.min(Number(today().slice(8, 10)), days)).padStart(2, "0");
    const type = usableDefaultType(this.settings);
    return {
      date: `${month}-${day}`,
      time: currentTime(),
      type,
      necessity: this.settings.defaultNecessity,
      category: this.settings.typeEffects[type] === "positive" ? this.settings.defaultIncomeCategory : this.settings.defaultCategory,
      subcategory: "",
      member: "",
      store: "",
      project: "",
      account,
      targetAccount: accountNames.find((name) => name !== account) ?? account,
      title: "",
      amount: 0,
      expression: "",
      note: "",
      tags: [],
      attachments: [],
      customValues: {}
    };
  }

  private copyExisting(transaction: Transaction): TransactionDraft {
    return {
      ...(transaction.finance ? { finance: { ...transaction.finance } } : {}),
      date: transaction.date,
      time: transaction.time,
      type: transaction.type,
      necessity: transaction.necessity,
      category: transaction.category,
      subcategory: transaction.subcategory,
      member: transaction.member,
      store: transaction.store,
      project: transaction.project,
      account: transaction.account,
      targetAccount: transaction.targetAccount,
      title: transaction.title,
      amount: transaction.amount,
      expression: transaction.expression || String(transaction.finance?.nativeAmount ?? transaction.amount),
      note: transaction.note,
      tags: [...transaction.tags],
      attachments: [...transaction.attachments],
      customValues: { ...transaction.customValues }
    };
  }
}
