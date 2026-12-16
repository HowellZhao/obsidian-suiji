// Spotlight 一句话自然语言快记：输入如 "昨天 外币卡 1000 工资 @7.2 #薪资" 回车 1 秒入账
import { App, Modal, Notice } from "obsidian";
import type BookkeepingPlugin from "./main";
import type { TransactionDraft } from "./types";
import { currentTime, errorMessageZh, evaluateAmount, evaluateSignedAmount, normalizeDate, roundMoney, today } from "./utils";
import { fmtMoney } from "./ui-kit";

const SYNONYMS: Array<[RegExp, string]> = [
  [/打车|滴滴|出租|地铁|公交|油费|加油|高铁|机票|火车|停车/, "行车交通"],
  [/午饭|午餐|晚饭|晚餐|早饭|早餐|夜宵|奶茶|咖啡|外卖|买菜|水果|聚餐/, "食品酒水"],
  [/水电|物业|房租|燃气|煤气|宽带/, "居家物业"],
  [/话费|手机费|流量/, "交流通讯"],
  [/医院|买药|体检|挂号|看病/, "医疗护理"],
  [/红包|礼物|请客|份子/, "人情往来"],
  [/电影|游戏|健身|旅游|门票/, "休闲娱乐"],
  [/工资|薪水|薪酬|发薪/, "职业收入"],
  [/奖金|年终奖|补助/, "职业收入"],
  [/分红|利息|理财|股票|基金/, "投资收益"]
];

export class QuickParseModal extends Modal {
  private inputEl!: HTMLInputElement;
  private previewEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private saving = false;

  constructor(
    app: App,
    private readonly plugin: BookkeepingPlugin,
    private readonly targetMonth = today().slice(0, 7)
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClasses(["bookkeeping-modal", "suiji-quick-modal"]);
    this.setTitle("⚡ 一句话快记");
    const content = this.contentEl;
    content.empty();

    this.inputEl = content.createEl("input", {
      type: "text",
      cls: "suiji-quick-input",
      placeholder: "例：银行卡 45.5 午餐 美团 与同事 #工作餐   或   外币卡 1000 工资 @7.2"
    });

    this.previewEl = content.createDiv({ cls: "suiji-quick-preview" });
    const tpls = this.plugin.settings.finance?.templates ?? [];
    if (tpls.length) {
      const tplBar = content.createDiv({ cls: "suiji-tpl-bar" });
      tplBar.createSpan({ cls: "suiji-tpl-label", text: "模板" });
      const wrap = tplBar.createDiv({ cls: "suiji-tpl-chips" });
      for (const tpl of tpls.slice(0, 6)) {
        const chip = wrap.createDiv({ cls: "suiji-tpl-chip is-saved" });
        const amtBadge = tpl.draft.amount > 0 ? ` · ${fmtMoney(tpl.draft.amount)}` : "";
        chip.createEl("button", { text: `★ ${tpl.name}${amtBadge}`, attr: { type: "button" } }).addEventListener("click", () => {
          this.close();
          this.plugin.openEntryFromDraft({ ...tpl.draft, date: today() });
        });
      }
    }
    this.errorEl = content.createDiv({ cls: "suiji-error-box" });
    content.createDiv({
      cls: "suiji-quick-help",
      text: "Enter 直接入账 · Tab 转入完整弹窗微调 · 支持：今天/昨天、账户名、A->B 转账、@汇率、到账金额、分类/商家/成员/项目、#标签、算式"
    });

    const actions = content.createDiv({ cls: "bookkeeping-modal-actions" });
    actions.createEl("button", { text: "转到完整表单 (Tab)" }).addEventListener("click", () => {
      const parsed = this.parse(this.inputEl.value);
      this.close();
      this.plugin.openEntryFromDraft(parsed.draft);
    });
    actions.createEl("button", { cls: "mod-cta", text: "立即记账 (Enter)" }).addEventListener("click", () => {
      void this.submit();
    });

    this.inputEl.addEventListener("input", () => this.renderPreview());
    this.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.submit();
      } else if (event.key === "Tab") {
        event.preventDefault();
        const parsed = this.parse(this.inputEl.value);
        this.close();
        this.plugin.openEntryFromDraft(parsed.draft);
      }
    });

    this.renderPreview();
    window.setTimeout(() => this.inputEl.focus(), 20);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderPreview(): void {
    this.errorEl.empty();
    const { draft, nativeAmount, currency, rate, baseAmount, amountIn, error } = this.parse(this.inputEl.value);
    this.previewEl.empty();
    const row = (k: string, v: string): void => {
      const box = this.previewEl.createDiv({ cls: "suiji-quick-kv" });
      box.createSpan({ cls: "suiji-quick-k", text: k });
      box.createSpan({ cls: "suiji-quick-v", text: v });
    };
    row("类型", draft.type);
    row("日期", draft.date);
    row("账户", draft.type === "转账" ? `${draft.account} → ${draft.targetAccount || "未指定"}` : draft.account);
    row("金额", nativeAmount !== null ? `${fmtMoney(nativeAmount)} ${currency}${currency !== this.baseCur ? ` (×${rate} = ${this.plugin.currencySymbol()}${fmtMoney(baseAmount)})` : ""}` : "待输入金额");
    if (draft.type === "转账") {
      row("转入实收", amountIn != null ? `${fmtMoney(amountIn)} ${this.plugin.store.accountCurrency(draft.targetAccount)}` : "默认按汇率");
    } else {
      row("分类", draft.subcategory ? `${draft.category} / ${draft.subcategory}` : (draft.category || "—"));
    }
    row("成员 / 商家", [draft.member || "—", draft.store || "—"].join(" · "));
    row("备注 / 标签", [draft.note || draft.title || "—", draft.tags.map((t) => `#${t}`).join(" ")].filter(Boolean).join(" "));
    if (error && this.inputEl.value.trim()) {
      this.errorEl.setText(error);
    }
  }

  private get baseCur(): string {
    return this.plugin.settings.finance.baseCurrency || "CNY";
  }

  parse(rawText: string): {
    draft: TransactionDraft;
    nativeAmount: number | null;
    currency: string;
    rate: number;
    baseAmount: number;
    amountIn: number | null;
    error: string | null;
  } {
    const settings = this.plugin.settings;
    const baseCur = this.baseCur;
    let tokens = rawText.trim().split(/\s+/).filter(Boolean);

    let date = today();
    if (/^\d{4}-\d{2}$/.test(this.targetMonth) && this.targetMonth !== today().slice(0, 7)) {
      date = `${this.targetMonth}-01`;
    }
    let type = settings.defaultType || "支出";
    let account = settings.defaultAccount || settings.accounts[0]?.name || "";
    let targetAccount = "";
    let customRate: number | null = null;
    let customAmountIn: number | null = null;
    let nativeAmount: number | null = null;
    let category = "";
    let subcategory = "";
    let member = "";
    let store = "";
    let project = "";
    const tags: string[] = [];
    const leftover: string[] = [];

    const accNames = settings.accounts.map((a) => a.name).sort((a, b) => b.length - a.length);
    const findAcc = (t: string): string | undefined =>
      accNames.find((n) => n.toLowerCase() === t.toLowerCase()) ??
      accNames.find((n) => t.length >= 2 && n.toLowerCase().includes(t.toLowerCase()));

    const shiftDate = (delta: number): string => {
      const d = new Date();
      d.setDate(d.getDate() + delta);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };

    const allCats = [...settings.categories, ...settings.incomeCategories];

    for (const tok of tokens) {
      // 1. 标签 #xxx
      if (tok.startsWith("#") && tok.length > 1) {
        tags.push(tok.slice(1));
        continue;
      }
      // 2. 日期
      if (tok === "今天" || tok === "今日") { date = shiftDate(0); continue; }
      if (tok === "昨天") { date = shiftDate(-1); continue; }
      if (tok === "前天") { date = shiftDate(-2); continue; }
      const iso = normalizeDate(tok);
      if (iso) { date = iso; continue; }
      const md = /^(\d{1,2})[-/](\d{1,2})$/.exec(tok);
      if (md) {
        const candidate = normalizeDate(`${today().slice(0, 4)}-${md[1]}-${md[2]}`);
        if (candidate) { date = candidate; continue; }
      }

      // 3. 显式汇率 @1.91 或 汇率1.91
      const rateMatch = /^(?:@|汇率)(\d+(?:\.\d+)?)$/.exec(tok);
      if (rateMatch && Number(rateMatch[1]) > 0) {
        customRate = Number(rateMatch[1]);
        continue;
      }

      // 4. 转入金额 到账18800 或 转入18800
      const inMatch = /^(?:到账|转入)(\d+(?:\.\d+)?)$/.exec(tok);
      if (inMatch && Number(inMatch[1]) >= 0) {
        customAmountIn = Number(inMatch[1]);
        continue;
      }

      // 5. A->B 或 A→B 转账语法
      const arrow = /^(.+?)(?:->|→)(.+)$/.exec(tok);
      if (arrow) {
        const a1 = findAcc(arrow[1]!.trim());
        const a2 = findAcc(arrow[2]!.trim());
        if (a1 && a2) {
          type = "转账";
          account = a1;
          targetAccount = a2;
          continue;
        }
      }

      // 6. 类型关键字
      if (["支出", "收入", "转账", "借出", "借入", "代付", "还款", "收债", "余额变更"].includes(tok)) {
        type = tok;
        continue;
      }

      // 7. 金额或算式
      if (nativeAmount === null && /^[+\-]?[\d.]+(?:[+\-*/×÷][\d.]+)*$/.test(tok)) {
        try {
          nativeAmount = type === "余额变更" ? evaluateSignedAmount(tok) : evaluateAmount(tok);
          continue;
        } catch { /* fallthrough */ }
      }

      // 8. 账户匹配
      const hitAcc = findAcc(tok);
      if (hitAcc) {
        if (type === "转账" && account && hitAcc !== account && !targetAccount) targetAccount = hitAcc;
        else account = hitAcc;
        continue;
      }

      // 9. 成员 / 商家 / 项目
      if (settings.members.includes(tok)) { member = tok; continue; }
      if (settings.stores.includes(tok)) { store = tok; continue; }
      if (settings.projects.includes(tok)) { project = tok; continue; }

      // 10. 分类 / 二级分类
      if (allCats.includes(tok)) {
        category = tok;
        if (settings.incomeCategories.includes(tok)) type = "收入";
        continue;
      }
      let matchedSub = false;
      for (const [k, subs] of Object.entries(settings.subcategories ?? {})) {
        if (subs.includes(tok)) {
          const [kind, parent] = k.split(":");
          category = parent ?? category;
          subcategory = tok;
          if (kind === "income" && type === "支出") type = "收入";
          matchedSub = true;
          break;
        }
      }
      if (matchedSub) continue;

      // 11. 同义词推断分类（同时保留词汇到备注）
      for (const [re, cat] of SYNONYMS) {
        if (re.test(tok) && !category) {
          category = cat;
          if (settings.incomeCategories.includes(cat)) type = "收入";
          break;
        }
      }
      leftover.push(tok);
    }

    const isNeutral = ["转账", "余额变更", "债权变更"].includes(type);
    if (!category && !isNeutral) {
      category = this.plugin.store.typeEffect(type) === "positive"
        ? (settings.defaultIncomeCategory || settings.incomeCategories[0] || "职业收入")
        : (settings.defaultCategory || settings.categories[0] || "未分类");
    }

    const note = leftover.join(" ");
    const currency = this.plugin.store.accountCurrency(account);
    const rate = currency === baseCur ? 1 : (customRate ?? this.plugin.store.rateOf(currency));
    const baseAmount = nativeAmount !== null ? roundMoney(nativeAmount * rate) : 0;
    const inCur = targetAccount ? this.plugin.store.accountCurrency(targetAccount) : baseCur;
    const isCross = type === "转账" && targetAccount !== "" && inCur !== currency;

    const draft: TransactionDraft = {
      date,
      time: currentTime(),
      type,
      necessity: "非必需",
      category: isNeutral ? "" : category,
      subcategory: isNeutral ? "" : subcategory,
      member,
      store,
      project,
      account,
      targetAccount,
      title: note || subcategory || category || type,
      amount: nativeAmount ?? 0,
      expression: nativeAmount !== null ? String(nativeAmount) : "",
      currency,
      rate,
      baseAmount,
      note,
      tags,
      attachments: [],
      customValues: {},
      finance: (currency !== baseCur || isCross || customAmountIn !== null)
        ? {
          currency,
          baseCurrency: baseCur,
          nativeAmount: nativeAmount ?? 0,
          rate,
          rateDate: date,
          rateSource: "manual",
          ...(customAmountIn !== null ? { nativeAmountIn: roundMoney(customAmountIn), rateIn: this.plugin.store.rateOf(inCur) } : {})
        }
        : undefined
    };

    let error: string | null = null;
    if (nativeAmount === null) error = "请输入金额";
    else if (type === "转账" && (!targetAccount || targetAccount === account)) error = "请用 A->B 指定不同的转入账户";

    return { draft, nativeAmount, currency, rate, baseAmount, amountIn: customAmountIn, error };
  }

  private async submit(): Promise<void> {
    if (this.saving) return;
    const parsed = this.parse(this.inputEl.value);
    if (parsed.error) {
      this.errorEl.setText(parsed.error);
      return;
    }
    this.saving = true;
    try {
      await this.plugin.store.create(parsed.draft);
      await this.plugin.refreshDashboards();
      new Notice(`⚡ 已记账：${parsed.draft.title} ${this.plugin.currencySymbol()}${fmtMoney(parsed.baseAmount)}`);
      this.close();
    } catch (error) {
      this.errorEl.setText(errorMessageZh(error));
    } finally {
      this.saving = false;
    }
  }
}
