import { App, Modal } from "obsidian";
import * as XLSX from "xlsx";
import type BookkeepingPlugin from "./main";
import type { AccountGroup, BookkeepingSettings } from "./types";
import { errorMessageZh, today, uniqueStrings } from "./utils";

function guessAccountGroup(name: string): AccountGroup {
  if (/现金|钱包/.test(name)) return "现金账户";
  if (/支付宝|微信|PayPal|钱包|陆金所|余额宝|京东/.test(name)) return "虚拟账户";
  if (/花呗|白条|信用卡/.test(name)) return "信用账户";
  if (/股票|基金|理财|投资|证券/.test(name)) return "投资账户";
  if (/贷款|借款|欠/.test(name)) return "负债账户";
  if (/应收|借出/.test(name)) return "债权账户";
  if (/保险|医保/.test(name)) return "保险账户";
  if (/银行|招行|农行|建行|中信|工商|交通|民生|浦发|公积金|存折/.test(name)) return "金融账户";
  return "现金账户";
}

function guessCurrency(name: string): { currency: string; rate: number } {
  const base = (settings: BookkeepingSettings) => settings.finance.baseCurrency === "CNY" ? 1 : 1;
  if (/saudi|sab|沙/i.test(name)) return { currency: "SAR", rate: 1.78 };
  if (/mmk|缅/i.test(name)) return { currency: "MMK", rate: 0.0034 };
  if (/uae|迪拉姆|aed|阿联/i.test(name)) return { currency: "AED", rate: 1.94 };
  if (/dollar|美元|usd/i.test(name)) return { currency: "USD", rate: 7.15 };
  if (/pakistan|pkr|巴基/i.test(name)) return { currency: "PKR", rate: 0.026 };
  void base;
  return { currency: "CNY", rate: 1 };
}

const CURRENCY_OPTIONS = ["CNY", "SAR", "USD", "EUR", "AED", "MMK", "PKR", "GBP", "JPY", "HKD", "KRW", "THB", "VND", "IDR", "MYR", "RUB", "AUD", "CAD", "SGD", "CHF"];

export class SuiJiImportModal extends Modal {
  private buffer: ArrayBuffer | null = null;
  private accountNames: string[] = [];
  private accountConfigs = new Map<string, { currency: string; rate: number }>();
  private baseCurrency: string;
  private busy = false;

  constructor(app: App, private readonly plugin: BookkeepingPlugin) {
    super(app);
    this.baseCurrency = plugin.settings.finance.baseCurrency;
  }

  onOpen(): void {
    this.modalEl.addClass("bookkeeping-modal", "suiji-import-modal");
    this.setTitle("导入随手记数据（XLS/XLSX）");
    this.render();
  }

  onClose(): void { this.contentEl.empty(); }

  private render(): void {
    const content = this.contentEl;
    content.empty();
    const picker = content.createDiv({ cls: "suiji-import-picker" });
    const pickButton = picker.createEl("button", { text: "选择随手记导出的 XLS 文件" });
    const input = picker.createEl("input", { type: "file", attr: { accept: ".xls,.xlsx" } });
    input.style.display = "none";
    pickButton.addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      void this.loadFile(file);
    });
    content.createEl("p", { text: "说明：随手记官网/客户端“数据导出”生成的 Excel 文件（含 支出/收入/转账/余额变更/债权变更 工作表）均可导入。导入前请确认外币账户的币种与汇率。" });

    if (this.accountNames.length) {
      content.createEl("h3", { text: `检测到 ${this.accountNames.length} 个账户，请确认币种与汇率（1 外币 = ? ${this.baseCurrency}）` });
      for (const name of this.accountNames) {
        const config = this.accountConfigs.get(name) ?? { currency: "CNY", rate: 1 };
        const row = content.createDiv({ cls: "suiji-import-account-row" });
        row.createSpan({ text: name, cls: "suiji-import-account-name" });
        const currencySelect = row.createEl("select");
        for (const code of [...new Set([config.currency, ...CURRENCY_OPTIONS])]) {
          currencySelect.createEl("option", { text: code, value: code });
        }
        currencySelect.value = config.currency;
        const rateInput = row.createEl("input", { type: "number", value: String(config.rate), attr: { step: "0.000001", min: "0" } });
        rateInput.style.width = "120px";
        const sync = (): void => {
          this.accountConfigs.set(name, { currency: currencySelect.value, rate: Number(rateInput.value) || 1 });
        };
        currencySelect.addEventListener("change", () => { rateInput.disabled = currencySelect.value === this.baseCurrency; if (rateInput.disabled) rateInput.value = "1"; sync(); });
        rateInput.addEventListener("input", sync);
        rateInput.disabled = config.currency === this.baseCurrency;
        row.createSpan({ text: `→ ${this.baseCurrency}` });
      }
      const actions = content.createDiv({ cls: "bookkeeping-modal-actions" });
      const run = actions.createEl("button", { text: "开始导入" });
      actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
      run.addEventListener("click", () => { void this.run(); });
    }
  }

  private async loadFile(file: File): Promise<void> {
    this.buffer = await file.arrayBuffer();
    try {
      const workbook = XLSX.read(this.buffer, { type: "array" });
      const names = new Set<string>();
      for (const sheetName of ["支出", "收入", "转账", "余额变更", "债权变更"]) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" }) as unknown[][];
        const header = (rows[0] ?? []).map((cell) => String(cell));
        const col = (name: string): number => header.indexOf(name);
        const keyCols = sheetName === "支出" ? ["支出账户"] : sheetName === "收入" ? ["收入账户"] : sheetName === "转账" ? ["转出账户", "转入账户"] : ["账户1", "账户2"];
        for (let r = 1; r < rows.length; r++) {
          for (const key of keyCols) {
            const value = String(rows[r]?.[col(key)] ?? "").trim();
            if (value && value !== "无") names.add(value);
          }
        }
      }
      this.accountNames = [...names].sort((a, b) => a.localeCompare(b, "zh-CN"));
      for (const name of this.accountNames) {
        const guessed = guessCurrency(name);
        this.accountConfigs.set(name, guessed);
      }
      this.render();
    } catch (error) {
      this.plugin.notice(errorMessageZh(error, "无法解析该文件，请确认是随手记导出的 Excel"));
    }
  }

  private async run(): Promise<void> {
    if (this.busy || !this.buffer) return;
    this.busy = true;
    try {
      const accounts = Object.fromEntries(this.accountNames.map((name) => [name, this.accountConfigs.get(name) ?? { currency: "CNY", rate: 1 }]));
      const result = await this.plugin.store.importSuiJiXls(this.buffer, { accounts, onProgress: undefined });
      // 将新发现的账户/分类/成员等写入设置
      const settings = this.plugin.settings;
      const existingAccounts = new Set(settings.accounts.map((account) => account.name));
      let code = settings.accounts.length + 1;
      for (const name of result.discovered.accounts) {
        if (existingAccounts.has(name)) continue;
        existingAccounts.add(name);
        settings.accounts.push({
          name,
          initialBalance: 0,
          code: String(code++),
          group: guessAccountGroup(name),
          currency: accounts[name]?.currency ?? this.baseCurrency
        });
      }
      settings.categories = uniqueStrings([...settings.categories, ...result.discovered.categories]);
      settings.incomeCategories = uniqueStrings([...settings.incomeCategories, ...result.discovered.incomeCategories]);
      settings.members = uniqueStrings([...settings.members, ...result.discovered.members]);
      settings.stores = uniqueStrings([...settings.stores, ...result.discovered.stores]);
      settings.projects = uniqueStrings([...settings.projects, ...result.discovered.projects]);
      for (const info of Object.values(accounts)) {
        if (info.currency !== this.baseCurrency) {
          settings.finance.rates[info.currency] = { rate: info.rate, date: today(), source: "manual" };
        }
      }
      await this.plugin.saveSettingsQuietly();
      await this.plugin.flushLedgerConfig();
      await this.plugin.refreshDashboards();
      this.plugin.notice(`导入完成：新增 ${result.added} 笔，跳过 ${result.skipped} 笔${result.errors.length ? `，失败 ${result.errors.length} 笔` : ""}`);
      if (result.errors.length) console.warn("Suiji import errors", result.errors);
      this.close();
    } catch (error) {
      this.plugin.notice(errorMessageZh(error, "导入失败"));
    } finally {
      this.busy = false;
    }
  }
}
