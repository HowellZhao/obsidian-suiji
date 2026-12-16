import { App, normalizePath, TFile } from "obsidian";
import * as XLSX from "xlsx";
import type { BookkeepingSettings, Transaction, TransactionDraft } from "./types";
import { escapeCsv, currentTime, decodeCsvBytes, normalizeDate, parseCsv, roundMoney, safeFolder, today, uniqueStrings } from "./utils";
import { LedgerEngine } from "./engine";

export interface ImportFailure {
  index: number;
  reason: string;
  row: Record<string, string>;
}

export interface ImportResult {
  added: number;
  skipped: number;
  failed: ImportFailure[];
}

export interface ExportOptions {
  month?: string;
  ids?: string[];
  folder?: string;
  name?: string;
}

export interface PendingDelete {
  id: string;
  transaction: Transaction;
  expires: number;
  /** 兼容旧 Markdown 存储的回收字段（表格存储下为 null 与 csv 路径） */
  file: TFile | null;
  originalPath: string;
  undo(): Promise<void>;
}

export interface CsvMetadataAnalysis {
  rowCount: number;
  columns: string[];
}

export interface SuiJiImportOptions {
  /** 账本内账户的币种与汇率映射：账户名 -> {currency, rate}（1 外币 = rate 本位币） */
  accounts: Record<string, { currency: string; rate: number }>;
  /** 导入后是否把新账户/分类/成员/商家/项目写入设置（默认 true） */
  enrich?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface SuiJiImportResult {
  added: number;
  skipped: number;
  errors: string[];
  /** 新发现的账户/分类/成员/商家/项目 */
  discovered: {
    accounts: string[];
    categories: string[];
    subcategories: string[];
    incomeCategories: string[];
    incomeSubcategories: string[];
    members: string[];
    stores: string[];
    projects: string[];
  };
}

/** 统一表格列：18 列（已将原 M 列“内容”与 Q 列“备注”无损合并为唯一“备注”列） */
export const SUiji_COLUMNS = ["账目ID", "交易类型", "日期", "时刻", "一级分类", "二级分类", "账户", "目标账户", "金额", "币种", "汇率", "本位币金额", "成员", "商家", "项目", "备注", "标签", "附件"];

const SUiJi_TYPES: Record<string, string> = { "支出": "支出", "收入": "收入", "转账": "转账", "余额变更": "余额变更", "债权变更": "债权变更" };
const DEBT_TYPES = new Set(["代付", "借入", "借出", "还款", "收债"]);
const NEUTRAL_TYPES = new Set(["转账", "余额变更", "债权变更"]);

function csvEscapeAll(cells: unknown[]): string {
  return cells.map((cell) => escapeCsv(cell)).join(",");
}

function tagsFromCell(value: string): string[] {
  return value ? uniqueStrings(value.split(/[|#\s]/)) : [];
}

function tagsToCell(tags: string[]): string {
  return [...new Set(tags)].join("|");
}

function attachmentsFromCell(value: string): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    // 兼容旧格式：竖线分隔
  }
  return value.split("|").map((item) => item.trim()).filter(Boolean);
}

function attachmentsToCell(attachments: string[]): string {
  return JSON.stringify([...new Set(attachments.filter(Boolean))]);
}

function pickTime(value: string): string {
  const match = value.match(/(\d{1,2}):(\d{2})(?::\d{2})?/);
  return match && match[1] && match[2] ? `${match[1].padStart(2, "0")}:${match[2]}` : "00:00";
}

/** 无损合并旧版“内容(M)”与“备注(Q)”为唯一“备注”字段（保留所有有效信息，去除自动分类占位与“无”） */
export function mergeLegacyTitleAndNote(
  rawTitle: string,
  rawNote: string,
  meta: { type: string; category: string; subcategory: string }
): string {
  const note = rawNote.trim() === "无" ? "" : rawNote.trim();
  const title = rawTitle.trim() === "无" ? "" : rawTitle.trim();
  const autoSet = new Set([meta.subcategory, meta.category, meta.type, ""].map((s) => (s || "").trim()));
  if (!note) return autoSet.has(title) ? "" : title;
  if (!title || autoSet.has(title) || title === note) return note;
  if (note.includes(title)) return note;
  if (title.includes(note)) return title;
  return `${title}｜${note}`;
}

export class TransactionStore {
  private cache: Transaction[] | null = null;
  private cachedMtime: number | null = null;
  private cachedEngine: LedgerEngine | null = null;
  private pendingDeletes = new Map<string, PendingDelete>();
  private writeChain: Promise<unknown> = Promise.resolve();
  private lastInternalWriteAt = 0;
  private healingEncoding = false;

  constructor(
    private readonly app: App,
    private readonly getSettings: () => BookkeepingSettings,
    private readonly onMutate?: () => Promise<void> | void
  ) {}

  /** 当前账本目录（多账本切换后自动变化） */
  get folder(): string {
    const folder = safeFolder(this.getSettings().ledgerFolder);
    if (!folder) throw new Error("请先在设置中配置账本目录");
    return folder;
  }

  get csvPath(): string {
    return normalizePath(`${this.folder}/records.csv`);
  }

  isRecentInternalWrite(windowMs = 1500): boolean {
    return Date.now() - this.lastInternalWriteAt < windowMs;
  }

  invalidate(path?: string): void {
    if (!path) {
      this.cache = null;
      this.cachedMtime = null;
      this.cachedEngine = null;
      return;
    }
    const folder = safeFolder(this.getSettings().ledgerFolder);
    if (path.startsWith(`${folder}/`) || path === this.csvPath) {
      this.cache = null;
      this.cachedMtime = null;
      this.cachedEngine = null;
    }
  }

  invalidateEngine(): void {
    this.cachedEngine = null;
  }

  private async ensureFolder(targetFolder = this.folder): Promise<void> {
    let current = "";
    for (const part of targetFolder.split("/")) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        try { await this.app.vault.createFolder(current); } catch { /* ignore existing */ }
      }
    }
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  private rowToTransaction(row: string[], header: Record<string, number>): Transaction {
    const get = (name: string): string => row[header[name] ?? -1] ?? "";
    const number = (value: string): number => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const settings = this.getSettings();
    const baseCurrency = settings.finance.baseCurrency || "CNY";
    const account = get("账户");
    const currency = get("币种") || this.accountCurrency(account) || baseCurrency;
    const rawRate = number(get("汇率"));
    const rate = currency === baseCurrency ? 1 : (rawRate > 0 ? rawRate : this.rateOf(currency));
    const nativeAmount = number(get("金额"));
    const rawBase = get("本位币金额");
    const baseAmount = rawBase !== "" && Number.isFinite(Number(rawBase))
      ? Number(rawBase)
      : roundMoney(nativeAmount * rate);
    const id = get("账目ID") || crypto.randomUUID();
    const type = SUiJi_TYPES[get("交易类型")] ?? (get("交易类型") || "支出");
    const isTransfer = type === "转账";
    const targetAccount = get("目标账户");
    const nativeAmountIn = isTransfer ? settings.transferIns?.[id] : undefined;
    const inCur = targetAccount ? this.accountCurrency(targetAccount) : baseCurrency;
    const finance = currency !== baseCurrency || typeof nativeAmountIn === "number" || (isTransfer && inCur !== currency)
      ? {
        currency,
        baseCurrency,
        nativeAmount,
        rate,
        rateDate: get("日期"),
        rateSource: "manual" as const,
        ...(typeof nativeAmountIn === "number" ? { nativeAmountIn, rateIn: this.rateOf(inCur) } : {})
      }
      : undefined;

    const category = get("一级分类") || (NEUTRAL_TYPES.has(type) ? "" : "未分类");
    const subcategory = get("二级分类");
    const mergedNote = mergeLegacyTitleAndNote(get("内容"), get("备注"), { type, category, subcategory });

    return {
      id,
      type,
      date: normalizeDate(get("日期")) ?? get("日期"),
      time: get("时刻") ? pickTime(get("时刻")) : currentTime(),
      category,
      subcategory,
      account,
      targetAccount,
      amount: baseAmount,
      expression: String(nativeAmount),
      currency,
      rate,
      baseAmount,
      title: mergedNote || subcategory || category || type,
      member: get("成员"),
      store: get("商家"),
      project: get("项目"),
      note: mergedNote,
      tags: tagsFromCell(get("标签")),
      attachments: attachmentsFromCell(get("附件")),
      customValues: {},
      necessity: "非必需",
      finance,
      file: null,
      legacy: false
    };
  }

  private transactionToRow(item: Transaction): string[] {
    const baseCurrency = this.getSettings().finance.baseCurrency || "CNY";
    const nativeAmount = item.finance?.nativeAmount ?? item.amount;
    const currency = item.finance?.currency ?? item.currency ?? baseCurrency;
    const rate = item.finance?.rate ?? item.rate ?? (currency === baseCurrency ? 1 : this.rateOf(currency));
    return [
      item.id,
      item.type,
      item.date,
      item.time,
      item.category,
      item.subcategory,
      item.account,
      item.targetAccount,
      String(roundMoney(nativeAmount)),
      currency,
      String(rate),
      String(roundMoney(item.amount).toFixed(2)),
      item.member,
      item.store,
      item.project,
      item.note === "无" ? "" : (item.note || ""),
      tagsToCell(item.tags),
      attachmentsToCell(item.attachments)
    ];
  }

  /** 兼容 UTF-8 / UTF-8 BOM / UTF-16 / GBK(GB18030) 的原始字节读取与解码 */
  private async readCsvText(file: TFile): Promise<{ text: string; needsUtf8Heal: boolean }> {
    const vault = this.app.vault as typeof this.app.vault & { readBinary?: (f: TFile) => Promise<ArrayBuffer> };
    if (typeof vault.readBinary === "function") {
      try {
        const bin = await vault.readBinary(file);
        const decoded = decodeCsvBytes(bin);
        return { text: decoded.text, needsUtf8Heal: decoded.needsUtf8Heal };
      } catch {
        // 回退至 Obsidian 默认文本读取
      }
    }
    return { text: await this.app.vault.cachedRead(file), needsUtf8Heal: false };
  }

  /** 若检测到当前账本仍为旧版 19 列（含独立“内容”列），先备份再无损合并升级为 18 列 */
  async migrateLegacy19ColIfNeeded(): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(this.csvPath);
    if (!(file instanceof TFile)) return false;
    const { text } = await this.readCsvText(file);
    const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
    if (!firstLine.split(",").some((col) => col.trim().replace(/^"|"$/g, "") === "内容")) return false;

    return this.enqueueWrite(async () => {
      const { items } = await this.readRows(false);
      const adapter = this.app.vault.adapter;
      if (adapter?.exists && adapter?.write) {
        const backupDir = normalizePath(`${this.folder}/.backups`);
        if (adapter.mkdir && !(await adapter.exists(backupDir))) await adapter.mkdir(backupDir);
        const prePath = normalizePath(`${backupDir}/records-pre-merge-19col.csv`);
        if (!(await adapter.exists(prePath))) {
          await adapter.write(prePath, text);
        }
      }
      await this.writeAll(items);
      return true;
    });
  }

  private async readRows(allowHeal = false): Promise<{ items: Transaction[]; mtime: number | null; needsUtf8Heal?: boolean }> {
    const path = this.csvPath;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return { items: [], mtime: null };
    const { text, needsUtf8Heal } = await this.readCsvText(file);
    const rows = parseCsv(text);
    const mtime = file.stat?.mtime ?? null;
    if (!rows.length) return { items: [], mtime };
    const headerRow = rows[0] ?? [];
    const header: Record<string, number> = {};
    headerRow.forEach((cell, index) => { header[cell] = index; });
    if (header["账目ID"] === undefined && header["日期"] === undefined) return { items: [], mtime };
    const coreCols = ["日期", "交易类型", "金额", "账户"].map((k) => header[k]).filter((i): i is number => i !== undefined);
    const items = rows.slice(1)
      .filter((row) => (coreCols.length ? coreCols.some((i) => Boolean((row[i] ?? "").trim())) : row.some((c) => Boolean(c.trim()))))
      .map((row) => this.rowToTransaction(row, header));

    // 当 Excel 等外部程序将 CSV 保存为 GBK/UTF-16 时，在写锁内重读最新状态并安全写回标准 UTF-8 BOM（保留全部手工修改）
    if (allowHeal && needsUtf8Heal && items.length > 0 && !this.healingEncoding) {
      this.healingEncoding = true;
      void this.enqueueWrite(async () => {
        try {
          const latest = await this.readRows(false);
          if (latest.needsUtf8Heal && latest.items.length > 0) {
            await this.writeAll(latest.items);
          }
        } finally {
          this.healingEncoding = false;
        }
      }).catch(() => { this.healingEncoding = false; });
    }
    return { items, mtime, needsUtf8Heal };
  }

  async list(): Promise<Transaction[]> {
    const file = this.app.vault.getAbstractFileByPath(this.csvPath);
    const diskMtime = file instanceof TFile ? (file.stat?.mtime ?? null) : null;
    if (!this.cache || (diskMtime !== null && this.cachedMtime !== null && diskMtime !== this.cachedMtime)) {
      const { items, mtime } = await this.readRows(true);
      this.cache = items;
      this.cachedMtime = mtime;
      this.cachedEngine = null;
    }
    return [...this.cache];
  }

  async engine(): Promise<LedgerEngine> {
    const items = await this.list();
    if (!this.cachedEngine) {
      this.cachedEngine = new LedgerEngine(items, this.getSettings());
    }
    return this.cachedEngine;
  }

  async transactionById(id: string): Promise<Transaction | null> {
    return (await this.list()).find((item) => item.id === id) ?? null;
  }

  /** 自动滚动备份至 <folder>/.backups/，保留最近 10 份 */
  async backupIfNeeded(force = false): Promise<void> {
    const settings = this.getSettings();
    if (settings.autoBackup === false) return;
    const adapter = this.app.vault.adapter;
    if (!adapter?.exists || !adapter?.read || !adapter?.write) return;
    try {
      const csvExists = await adapter.exists(this.csvPath);
      if (!csvExists) return;
      const backupDir = normalizePath(`${this.folder}/.backups`);
      if (adapter.mkdir && !(await adapter.exists(backupDir))) {
        await adapter.mkdir(backupDir);
      }
      const dailyPath = normalizePath(`${backupDir}/records-${today()}.csv`);
      const targetPath = force
        ? normalizePath(`${backupDir}/records-${today()}-${Date.now()}.csv`)
        : dailyPath;
      if (!force && (await adapter.exists(dailyPath))) return;
      const content = await adapter.read(this.csvPath);
      await adapter.write(targetPath, content);

      // 清理多余历史备份，仅保留最近 10 份
      if (adapter.list && adapter.remove) {
        const listed = await adapter.list(backupDir);
        const backups = listed.files
          .filter((f) => /records-\d{4}-\d{2}-\d{2}/.test(f))
          .sort()
          .reverse();
        for (const stale of backups.slice(10)) {
          await adapter.remove(stale);
        }
      }
    } catch {
      // 备份失败绝不阻断正常记账流程
    }
  }

  private async writeAll(items: Transaction[]): Promise<TFile> {
    await this.ensureFolder();
    await this.backupIfNeeded(false);
    const header = SUiji_COLUMNS.join(",");
    const body = items.map((item) => csvEscapeAll(this.transactionToRow(item))).join("\n");
    const content = `\uFEFF${header}\n${body}${body ? "\n" : ""}`;
    const path = this.csvPath;
    this.lastInternalWriteAt = Date.now();
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) await this.app.vault.modify(existing, content);
    else if (this.app.vault.adapter?.exists && await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.write(path, content);
    else await this.app.vault.create(path, content);
    const rawUpdated = this.app.vault.getAbstractFileByPath(path);
    if (!(rawUpdated instanceof TFile)) throw new Error("保存记录文件失败");
    const updatedFile = rawUpdated;
    this.cache = [...items];
    this.cachedMtime = updatedFile?.stat?.mtime ?? null;
    this.cachedEngine = null;
    this.syncTransferIns(items);
    if (this.onMutate) await this.onMutate();
    return updatedFile;
  }

  /** 转账双金额（转入账户原币金额）同步到账本配置 transferIns */
  private syncTransferIns(items: Transaction[]): void {
    const settings = this.getSettings();
    const map: Record<string, number> = { ...(settings.transferIns ?? {}) };
    const live = new Set<string>();
    for (const item of items) {
      if (item.type !== "转账") continue;
      const nativeIn = item.finance?.nativeAmountIn;
      if (typeof nativeIn === "number" && Number.isFinite(nativeIn)) {
        map[item.id] = nativeIn;
        live.add(item.id);
      }
    }
    for (const id of Object.keys(map)) if (!live.has(id)) delete map[id];
    settings.transferIns = map;
  }

  /** 将草稿规范化为完整账目：精确绑定账户币种、当笔手动汇率、折合本位币与跨币种转入额 */
  normalizeDraft(draft: TransactionDraft): Transaction {
    const settings = this.getSettings();
    const date = normalizeDate(draft.date);
    if (!date) throw new Error("日期无效");
    const baseCurrency = settings.finance.baseCurrency || "CNY";
    const accountCurrency = this.accountCurrency(draft.account);
    const currency = draft.finance?.currency || draft.currency || accountCurrency || baseCurrency;

    const rawNative = draft.finance?.nativeAmount ?? draft.amount;
    if (!Number.isFinite(rawNative)) throw new Error("金额无效");
    const nativeAmount = roundMoney(rawNative);

    const candidateRate = currency === baseCurrency
      ? 1
      : (draft.finance?.rate ?? draft.rate ?? this.rateOf(currency));
    if (!Number.isFinite(candidateRate) || candidateRate <= 0) throw new Error("汇率无效");
    const rate = candidateRate;
    const baseAmount = roundMoney(nativeAmount * rate);

    const isTransfer = draft.type === "转账";
    const targetAccount = isTransfer ? (draft.targetAccount || "") : "";
    const inCurrency = targetAccount ? this.accountCurrency(targetAccount) : baseCurrency;
    const hasNativeIn = isTransfer && typeof draft.finance?.nativeAmountIn === "number" && Number.isFinite(draft.finance.nativeAmountIn);
    const isCrossCurrencyTransfer = isTransfer && targetAccount !== "" && inCurrency !== currency;

    let finance: Transaction["finance"] = undefined;
    if (currency !== baseCurrency || hasNativeIn || isCrossCurrencyTransfer || draft.finance?.kind || draft.finance?.claim || draft.finance?.relatedId || draft.finance?.occurrence) {
      const nativeAmountIn = hasNativeIn
        ? roundMoney(draft.finance!.nativeAmountIn!)
        : (isCrossCurrencyTransfer ? roundMoney(baseAmount / (this.rateOf(inCurrency) || 1)) : undefined);
      const rateIn = isTransfer && targetAccount ? this.rateOf(inCurrency) : undefined;
      finance = {
        ...draft.finance,
        currency,
        baseCurrency,
        nativeAmount,
        rate,
        rateDate: draft.finance?.rateDate || date,
        rateSource: draft.finance?.rateSource || "manual",
        ...(typeof nativeAmountIn === "number" ? { nativeAmountIn, rateIn } : {})
      };
      if (!isTransfer) {
        delete finance.nativeAmountIn;
        delete finance.rateIn;
      }
    }

    const category = NEUTRAL_TYPES.has(draft.type) ? "" : (draft.category || "未分类");
    const subcategory = NEUTRAL_TYPES.has(draft.type) ? "" : (draft.subcategory || "");
    const cleanNote = mergeLegacyTitleAndNote(draft.title || "", draft.note || "", {
      type: draft.type,
      category,
      subcategory
    });
    return {
      id: crypto.randomUUID(),
      date,
      time: /^\d{2}:\d{2}(:\d{2})?$/.test(draft.time) ? draft.time.slice(0, 5) : currentTime(),
      type: draft.type,
      necessity: draft.necessity || "非必需",
      category,
      subcategory,
      member: draft.member || "",
      store: draft.store || "",
      project: draft.project || "",
      account: draft.account || "",
      targetAccount,
      amount: baseAmount,
      expression: "",
      currency,
      rate,
      baseAmount,
      title: cleanNote || subcategory || category || draft.type,
      note: cleanNote,
      tags: [...(draft.tags ?? [])],
      attachments: [...(draft.attachments ?? [])],
      customValues: { ...(draft.customValues ?? {}) },
      finance,
      file: null,
      legacy: false
    };
  }

  async create(draft: TransactionDraft, _skipContentCheck = false, _preserveFields = false, importedId = ""): Promise<TFile> {
    return this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const item = this.normalizeDraft(draft);
      if (importedId) item.id = importedId;
      items.push(item);
      items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      return this.writeAll(items);
    });
  }

  /** 批量创建多笔账目（一次读、一次排序、一次写入，彻底避免逐笔重写与死锁） */
  async createMany(drafts: TransactionDraft[]): Promise<Transaction[]> {
    if (!drafts.length) return [];
    return this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const created: Transaction[] = [];
      for (const draft of drafts) {
        const item = this.normalizeDraft(draft);
        items.push(item);
        created.push(item);
      }
      items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      await this.writeAll(items);
      return created;
    });
  }

  async commitDrafts(drafts: TransactionDraft[], replace?: Transaction, occurrence = "", related?: Transaction): Promise<string[]> {
    return this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const ids: string[] = [];
      if (replace) {
        const index = items.findIndex((item) => item.id === replace.id);
        const item = this.normalizeDraft(drafts[0] ?? { ...replace });
        item.id = replace.id;
        if (index >= 0) items[index] = item;
        else items.push(item);
        ids.push(replace.id);
      }
      for (const draft of replace ? drafts.slice(1) : drafts) {
        const item = this.normalizeDraft(draft);
        if (related) {
          if (item.finance) {
            item.finance.kind = item.finance.kind ?? "refund";
            item.finance.relatedId = related.id;
          } else {
            const baseCurrency = this.getSettings().finance.baseCurrency || "CNY";
            item.finance = {
              currency: item.currency ?? baseCurrency,
              baseCurrency,
              nativeAmount: roundMoney(item.amount),
              rate: item.rate ?? 1,
              rateDate: item.date,
              rateSource: "manual",
              kind: "refund",
              relatedId: related.id
            };
          }
        }
        if (occurrence && item.finance) item.finance.occurrence = occurrence;
        items.push(item);
        ids.push(item.id);
      }
      items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      await this.writeAll(items);
      return ids;
    });
  }

  async settleRelated(source: Transaction, draft: TransactionDraft): Promise<string[]> {
    return this.commitDrafts([draft], undefined, undefined, source);
  }

  async update(transaction: Transaction, draft: TransactionDraft): Promise<void> {
    await this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const index = items.findIndex((item) => item.id === transaction.id);
      if (index < 0) throw new Error("找不到账目，可能已被删除");
      const item = this.normalizeDraft(draft);
      item.id = transaction.id;
      items[index] = item;
      items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
      await this.writeAll(items);
    });
  }

  async remove(transaction: Transaction): Promise<void> {
    await this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const rest = items.filter((item) => item.id !== transaction.id);
      await this.writeAll(rest);
    });
  }

  async stageRemove(transaction: Transaction): Promise<PendingDelete> {
    await this.remove(transaction);
    const pending: PendingDelete = {
      id: transaction.id,
      transaction,
      expires: Date.now() + (this.getSettings().undoDeleteSeconds ?? 8) * 1000,
      file: null,
      originalPath: this.csvPath,
      undo: async () => {
        await this.enqueueWrite(async () => {
          const { items } = await this.readRows();
          if (!items.some((item) => item.id === transaction.id)) {
            items.push(transaction);
            items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
            await this.writeAll(items);
          }
        });
        this.pendingDeletes.delete(transaction.id);
      }
    };
    this.pendingDeletes.set(transaction.id, pending);
    window.setTimeout(() => { void this.finalizeRemove(pending); }, Math.max(100, pending.expires - Date.now()));
    return pending;
  }

  async undoRemove(pending: PendingDelete): Promise<void> {
    await pending.undo();
  }

  async finalizeRemove(pending: PendingDelete): Promise<void> {
    this.pendingDeletes.delete(pending.id);
  }

  async cleanupPendingDeletes(): Promise<void> {
    for (const [id, pending] of this.pendingDeletes) {
      if (pending.expires <= Date.now()) this.pendingDeletes.delete(id);
    }
  }

  typeEffect(type: string): "positive" | "negative" | "neutral" {
    return this.getSettings().typeEffects[type] ?? "negative";
  }

  /** 币种 -> 本位币汇率（基准值来自账本配置 finance.rates） */
  rateOf(currency: string): number {
    const settings = this.getSettings();
    const base = settings.finance?.baseCurrency || "CNY";
    if (!currency || currency === base) return 1;
    const rate = settings.finance?.rates?.[currency]?.rate;
    return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  /** 账户币种（未配置视为本位币） */
  accountCurrency(account: string): string {
    const settings = this.getSettings();
    return settings.accounts.find((item) => item.name === account)?.currency ?? (settings.finance?.baseCurrency || "CNY");
  }

  summarize(transactions: Transaction[], month: string): {
    income: number;
    expense: number;
    balance: number;
    expenseCount: number;
    incomeCount: number;
    byCategory: Map<string, number>;
    byDay: Map<string, number>;
    bySubcategory?: Record<string, number>;
  } {
    const income = transactions.filter((item) => this.typeEffect(item.type) === "positive" && item.date.startsWith(month));
    const expense = transactions.filter((item) => this.typeEffect(item.type) === "negative" && item.date.startsWith(month));
    const byCategory = new Map<string, number>();
    const bySubcategory: Record<string, number> = {};
    const byDay = new Map<string, number>();
    for (const item of expense) {
      const category = item.category || "未分类";
      byCategory.set(category, roundMoney((byCategory.get(category) ?? 0) + item.amount));
      if (item.subcategory) bySubcategory[`${category}/${item.subcategory}`] = roundMoney((bySubcategory[`${category}/${item.subcategory}`] ?? 0) + item.amount);
    }
    for (const item of [...income, ...expense]) {
      const value = (byDay.get(item.date) ?? 0) + (this.typeEffect(item.type) === "positive" ? item.amount : -item.amount);
      byDay.set(item.date, roundMoney(value));
    }
    const incomeTotal = roundMoney(income.reduce((total, item) => total + item.amount, 0));
    const expenseTotal = roundMoney(expense.reduce((total, item) => total + item.amount, 0));
    return {
      income: incomeTotal,
      expense: expenseTotal,
      balance: roundMoney(incomeTotal - expenseTotal),
      expenseCount: expense.length,
      incomeCount: income.length,
      byCategory,
      byDay,
      bySubcategory
    };
  }

  accountMonthlyBalances(transactions: Transaction[], month: string): {
    opening: Map<string, number>;
    closing: Map<string, number>;
  } {
    const settings = this.getSettings();
    const engine = new LedgerEngine(transactions, settings);
    const monthStart = `${month}-01`;
    const closingDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    const monthEnd = `${month}-${String(closingDay).padStart(2, "0")}`;
    const openMap = engine.accountBalancesAt(this.dayBefore(monthStart));
    const closeMap = engine.accountBalancesAt(monthEnd);
    const opening = new Map<string, number>();
    const closing = new Map<string, number>();
    for (const acc of settings.accounts) {
      const explicit = settings.monthlyOpeningBalances[month]?.[acc.name];
      opening.set(acc.name, explicit ?? (openMap.get(acc.name)?.native ?? 0));
      closing.set(acc.name, closeMap.get(acc.name)?.native ?? 0);
    }
    return { opening, closing };
  }

  private dayBefore(date: string): string {
    const d = new Date(`${date}T00:00:00`);
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /** 公开的账户余额查询（默认到今天，原币口径） */
  async accountBalance(account: string, date = today()): Promise<number> {
    const engine = await this.engine();
    return engine.accountBalancesAt(date).get(account)?.native ?? 0;
  }

  async buildCsv(options?: ExportOptions): Promise<string> {
    const items = await this.list();
    const ids = options?.ids;
    const month = options?.month;
    const selected = ids?.length ? items.filter((item) => ids.includes(item.id)) : month ? items.filter((item) => item.date.startsWith(month)) : items;
    const header = SUiji_COLUMNS.join(",");
    const body = selected.map((item) => csvEscapeAll(this.transactionToRow(item))).join("\n");
    return `\uFEFF${header}\n${body}${body ? "\n" : ""}`;
  }

  async exportCsv(options?: ExportOptions): Promise<TFile> {
    await this.ensureFolder();
    const folder = safeFolder(options?.folder ?? `${this.folder}/导出`);
    await this.ensureFolder(folder);
    const monthTag = options?.month ?? "全部";
    const name = options?.name ?? `${this.getSettings().bookName || "账本"}-${monthTag}.csv`;
    let path = `${folder}/${name}`;
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = `${folder}/${name.replace(/\.csv$/, "")}-${suffix++}.csv`;
    return this.app.vault.create(path, await this.buildCsv(options));
  }

  /** 修复旧版死锁：在同一个 write lock 中直接批量合并写入 */
  importCsv(text: string, onProgress?: (done: number, total: number) => void, _normalizeMetadata = false): Promise<ImportResult> {
    return this.enqueueWrite(async () => {
      const rows = parseCsv(text);
      if (!rows.length) return { added: 0, skipped: 0, failed: [] };
      const header: Record<string, number> = {};
      (rows[0] ?? []).forEach((cell, index) => { header[cell] = index; });
      const get = (row: string[], name: string): string => row[header[name] ?? -1] ?? "";
      const { items: existing } = await this.readRows();
      const fingerprints = new Set(existing.map((item) => `${item.date}|${item.time}|${item.type}|${item.amount}|${item.title}|${item.account}`));
      const result: ImportResult = { added: 0, skipped: 0, failed: [] };
      const newItems: Transaction[] = [];
      const total = rows.length - 1;
      const baseCurrency = this.getSettings().finance.baseCurrency || "CNY";
      for (let index = 1; index < rows.length; index++) {
        try {
          const row = rows[index] ?? [];
          const type = get(row, "交易类型") || "支出";
          const dateText = get(row, "日期");
          const date = normalizeDate(dateText);
          if (!date) throw new Error(`日期无效: ${dateText}`);
          const account = get(row, "账户");
          const currency = get(row, "币种") || this.accountCurrency(account) || baseCurrency;
          const rawRate = Number(get(row, "汇率"));
          const rate = currency === baseCurrency ? 1 : (Number.isFinite(rawRate) && rawRate > 0 ? rawRate : this.rateOf(currency));
          const nativeAmount = Number(get(row, "金额")) || 0;
          const impCat = get(row, "一级分类") || "未分类";
          const impSub = get(row, "二级分类");
          const mergedImpNote = mergeLegacyTitleAndNote(get(row, "内容"), get(row, "备注"), {
            type,
            category: impCat,
            subcategory: impSub
          });
          const draft: TransactionDraft = {
            date,
            time: pickTime(get(row, "时刻") || dateText),
            type,
            necessity: "非必需",
            category: impCat,
            subcategory: impSub,
            member: get(row, "成员"),
            store: get(row, "商家"),
            project: get(row, "项目"),
            account,
            targetAccount: get(row, "目标账户"),
            title: "",
            amount: nativeAmount,
            expression: "",
            currency,
            rate,
            baseAmount: roundMoney(nativeAmount * rate),
            note: mergedImpNote,
            tags: tagsFromCell(get(row, "标签")),
            attachments: attachmentsFromCell(get(row, "附件")),
            customValues: {},
            finance: currency === baseCurrency ? undefined : { currency, baseCurrency, nativeAmount, rate, rateDate: date, rateSource: "manual" }
          };
          const normalized = this.normalizeDraft(draft);
          const csvId = get(row, "账目ID");
          if (csvId && !existing.some((x) => x.id === csvId)) normalized.id = csvId;
          const fingerprint = `${normalized.date}|${normalized.time}|${normalized.type}|${normalized.amount}|${normalized.title}|${normalized.account}`;
          if (fingerprints.has(fingerprint)) {
            result.skipped++;
          } else {
            fingerprints.add(fingerprint);
            newItems.push(normalized);
          }
        } catch (error) {
          result.failed.push({ index, reason: error instanceof Error ? error.message : "解析失败", row: {} });
        }
        onProgress?.(index, total);
      }
      if (newItems.length) {
        await this.backupIfNeeded(true);
        const merged = [...existing, ...newItems].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
        await this.writeAll(merged);
      }
      result.added = newItems.length;
      return result;
    });
  }

  // ================= 随手记 XLS 导入导出 =================

  async importSuiJiXls(buffer: ArrayBuffer, options: SuiJiImportOptions): Promise<SuiJiImportResult> {
    return this.enqueueWrite(async () => {
      const workbook = XLSX.read(buffer, { type: "array", cellDates: false });
      const result: SuiJiImportResult = {
        added: 0, skipped: 0, errors: [],
        discovered: { accounts: [], categories: [], subcategories: [], incomeCategories: [], incomeSubcategories: [], members: [], stores: [], projects: [] }
      };
      const { items: existing } = await this.readRows();
      const fingerprints = new Set(existing.map((item) => `${item.date}|${item.time}|${item.type}|${item.amount}|${item.title}|${item.account}`));
      const settings = this.getSettings();
      const baseCurrency = settings.finance.baseCurrency || "CNY";
      const newItems: Transaction[] = [];
      const seen = new Set<string>();
      const sheetOrder = ["支出", "收入", "转账", "余额变更", "债权变更"];
      for (const sheetName of sheetOrder) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "" });
        if (!rows.length) continue;
        const headerRow = (rows[0] ?? []).map((cell) => String(cell).trim());
        const col = (name: string): number => headerRow.indexOf(name);
        const type = sheetName;
        for (let r = 1; r < rows.length; r++) {
          try {
            const row = rows[r] ?? [];
            const text = (index: number): string => String(row[index] ?? "").trim();
            const dateText = text(col("日期"));
            if (!dateText) continue;
            const date = normalizeDate(dateText);
            if (!date) throw new Error(`日期无效: ${dateText}`);
            let account = "";
            let targetAccount = "";
            if (type === "支出") account = text(col("支出账户"));
            else if (type === "收入") account = text(col("收入账户"));
            else if (type === "转账") { account = text(col("转出账户")); targetAccount = text(col("转入账户")); }
            else account = text(col("账户1"));
            const nativeAmount = Number(row[col("金额")] ?? 0);
            if (!Number.isFinite(nativeAmount)) throw new Error("金额无效");
            const accountInfo = options.accounts[account] ?? { currency: baseCurrency, rate: 1 };
            const currency = accountInfo.currency;
            const rate = accountInfo.rate || 1;
            const category = text(col("一级分类"));
            const subcategory = text(col("二级分类"));
            const member = text(col("成员"));
            const store = text(col("商家"));
            const project = text(col("项目"));
            const note = text(col("备注"));
            const baseAmount = roundMoney(nativeAmount * rate);
            let finance: TransactionDraft["finance"] = currency === baseCurrency ? undefined : { currency, baseCurrency, nativeAmount, rate, rateDate: date, rateSource: "manual" };
            if (type === "转账" && targetAccount) {
              const inInfo = options.accounts[targetAccount] ?? { currency: baseCurrency, rate: 1 };
              const inCurrency = inInfo.currency ?? baseCurrency;
              const inRate = inInfo.rate ?? 1;
              const nativeIn = inCurrency === currency ? nativeAmount : roundMoney(nativeAmount * rate / (inRate || 1));
              finance = { currency, baseCurrency, nativeAmount, rate, rateDate: date, rateSource: "manual", nativeAmountIn: nativeIn, rateIn: inRate };
            }
            const draft: TransactionDraft = {
              date,
              time: pickTime(dateText),
              type,
              necessity: "非必需",
              category,
              subcategory,
              member, store, project,
              account,
              targetAccount,
              title: note || subcategory || category || type,
              amount: nativeAmount,
              expression: "",
              currency, rate, baseAmount,
              note: note === "无" ? "" : note,
              tags: [],
              attachments: [],
              customValues: {},
              finance
            };
            const normalized = this.normalizeDraft(draft);
            const fingerprint = `${normalized.date}|${normalized.time}|${normalized.type}|${normalized.amount}|${normalized.title}|${normalized.account}`;
            if (fingerprints.has(fingerprint) || seen.has(fingerprint)) {
              result.skipped++;
              continue;
            }
            seen.add(fingerprint);
            newItems.push(normalized);
            if (account && !result.discovered.accounts.includes(account)) result.discovered.accounts.push(account);
            if (targetAccount && !result.discovered.accounts.includes(targetAccount)) result.discovered.accounts.push(targetAccount);
            if (member && !result.discovered.members.includes(member)) result.discovered.members.push(member);
            if (store && !result.discovered.stores.includes(store)) result.discovered.stores.push(store);
            if (project && !result.discovered.projects.includes(project)) result.discovered.projects.push(project);
            if (type === "支出") {
              if (category && !result.discovered.categories.includes(category)) result.discovered.categories.push(category);
              if (subcategory && !result.discovered.subcategories.includes(subcategory)) result.discovered.subcategories.push(subcategory);
            }
            if (type === "收入") {
              if (category && !result.discovered.incomeCategories.includes(category)) result.discovered.incomeCategories.push(category);
              if (subcategory && !result.discovered.incomeSubcategories.includes(subcategory)) result.discovered.incomeSubcategories.push(subcategory);
            }
          } catch (error) {
            result.errors.push(`第${r + 1}行: ${error instanceof Error ? error.message : "解析失败"}`);
          }
          options.onProgress?.(r, rows.length);
        }
      }
      if (newItems.length) {
        await this.backupIfNeeded(true);
        const merged = [...existing, ...newItems].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
        await this.writeAll(merged);
      }
      result.added = newItems.length;
      return result;
    });
  }

  async buildSuiJiXls(options?: ExportOptions): Promise<ArrayBuffer> {
    const items = await this.list();
    const ids = options?.ids;
    const month = options?.month;
    const selected = ids?.length ? items.filter((item) => ids.includes(item.id)) : month ? items.filter((item) => item.date.startsWith(month)) : items;
    const native = (item: Transaction): number => item.finance?.nativeAmount ?? item.amount;
    const stamp = (item: Transaction): string => `${item.date} ${item.time}:00`;
    const workbook = XLSX.utils.book_new();
    const push = (name: string, header: string[], rows: unknown[][]): void => {
      const sheet = XLSX.utils.aoa_to_sheet([header, ...rows]);
      XLSX.utils.book_append_sheet(workbook, sheet, name);
    };
    const expenseRows = selected.filter((item) => item.type === "支出").map((item) => [item.type, stamp(item), item.category, item.subcategory, item.account, native(item), item.member, item.store, item.project, item.note || "无"]);
    const incomeRows = selected.filter((item) => item.type === "收入").map((item) => [item.type, stamp(item), item.category, item.subcategory, item.account, native(item), item.member, item.store, item.project, item.note || "无"]);
    const transferRows = selected.filter((item) => item.type === "转账").map((item) => [item.type, stamp(item), item.account, item.targetAccount, native(item), item.member, item.store, item.project, item.note || "无"]);
    const balanceRows = selected.filter((item) => item.type === "余额变更").map((item) => [item.type, stamp(item), item.category, item.subcategory, item.account, item.targetAccount, native(item), item.member, item.store, item.project, item.note || "无"]);
    const debtRows = selected.filter((item) => item.type === "债权变更").map((item) => [item.type, stamp(item), item.category, item.subcategory, item.account, item.targetAccount, native(item), item.member, item.store, item.project, item.note || "无"]);
    if (expenseRows.length) push("支出", ["交易类型", "日期", "一级分类", "二级分类", "支出账户", "金额", "成员", "商家", "项目", "备注"], expenseRows);
    if (incomeRows.length) push("收入", ["交易类型", "日期", "一级分类", "二级分类", "收入账户", "金额", "成员", "商家", "项目", "备注"], incomeRows);
    if (transferRows.length) push("转账", ["交易类型", "日期", "转出账户", "转入账户", "金额", "成员", "商家", "项目", "备注"], transferRows);
    if (balanceRows.length) push("余额变更", ["交易类型", "日期", "一级分类", "二级分类", "账户1", "账户2", "金额", "成员", "商家", "项目", "备注"], balanceRows);
    if (debtRows.length) push("债权变更", ["交易类型", "日期", "一级分类", "二级分类", "账户1", "账户2", "金额", "成员", "商家", "项目", "备注"], debtRows);
    return XLSX.write(workbook, { bookType: "xls", type: "array" }) as ArrayBuffer;
  }

  async exportSuiJiXls(options?: ExportOptions): Promise<TFile> {
    await this.ensureFolder();
    const folder = safeFolder(options?.folder ?? `${this.folder}/导出`);
    await this.ensureFolder(folder);
    const name = options?.name ?? `${this.getSettings().bookName || "账本"}-${options?.month ?? "全部"}-随手记.xls`;
    const buffer = await this.buildSuiJiXls(options);
    let path = `${folder}/${name}`;
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = `${folder}/${name.replace(/\.xls$/, "")}-${suffix++}.xls`;
    return this.app.vault.createBinary(path, buffer);
  }

  async saveAttachment(file: File, _draft: TransactionDraft): Promise<TFile> {
    await this.ensureFolder();
    const now = new Date();
    const folder = `${this.folder}/附件/${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}`;
    await this.ensureFolder(folder);
    const base = (file.name || `paste-${Date.now()}.png`).replace(/[\\/:*?"<>|]/g, "-");
    let path = `${folder}/${base}`;
    let suffix = 2;
    while (this.app.vault.getAbstractFileByPath(path)) {
      const dot = base.lastIndexOf(".");
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : ".png";
      path = `${folder}/${stem}-${suffix++}${ext}`;
    }
    return this.app.vault.createBinary(path, await file.arrayBuffer());
  }

  // ================= 全局修改与批量操作 =================

  private async rewrite(predicate: (item: Transaction) => boolean, mutate: (item: Transaction) => void, backupForce = false): Promise<number> {
    return this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      let count = 0;
      for (const item of items) {
        if (predicate(item)) { mutate(item); count++; }
      }
      if (count) {
        if (backupForce) await this.backupIfNeeded(true);
        await this.writeAll(items);
      }
      return count;
    });
  }

  /** 批量修改指定账目（多选批量操作） */
  batchPatch(ids: Iterable<string>, mutate: (item: Transaction) => void): Promise<number> {
    const set = new Set(ids);
    return this.rewrite((item) => set.has(item.id), mutate);
  }

  /** 批量修改账户（同步更新币种、汇率、本位币金额） */
  batchChangeAccount(ids: Iterable<string>, targetAccountName: string): Promise<number> {
    const set = new Set(ids);
    const baseCurrency = this.getSettings().finance.baseCurrency || "CNY";
    const newCur = this.accountCurrency(targetAccountName);
    const newRate = this.rateOf(newCur);
    return this.rewrite(
      (item) => set.has(item.id) && item.type !== "转账" && item.type !== "余额变更" && item.type !== "债权变更",
      (item) => {
        item.account = targetAccountName;
        const native = item.finance?.nativeAmount ?? item.amount;
        item.currency = newCur;
        item.rate = newRate;
        item.baseAmount = roundMoney(native * newRate);
        item.amount = item.baseAmount;
        if (newCur === baseCurrency) {
          item.finance = undefined;
        } else {
          item.finance = {
            ...(item.finance ?? {}),
            currency: newCur,
            baseCurrency,
            nativeAmount: native,
            rate: newRate,
            rateDate: item.finance?.rateDate || item.date,
            rateSource: item.finance?.rateSource || "manual"
          };
        }
      },
      true
    );
  }

  /** 批量删除指定账目（多选批量操作，强制备份） */
  batchRemove(ids: Iterable<string>): Promise<number> {
    const set = new Set(ids);
    return this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const rest = items.filter((item) => !set.has(item.id));
      if (rest.length !== items.length) {
        await this.backupIfNeeded(true);
        await this.writeAll(rest);
      }
      return items.length - rest.length;
    });
  }

  updateTagGlobally(oldTag: string, newTag: string, onProgress?: (done: number, total: number) => void): Promise<number> {
    return this.rewrite((item) => item.tags.includes(oldTag), (item) => {
      item.tags = [...new Set(item.tags.map((tag) => tag === oldTag ? newTag : tag))];
      onProgress?.(1, 1);
    });
  }

  /** 安全移除标签：仅从相关账目的 tags 列剥离该标签，绝不删除账目记录本身 */
  removeTagGlobally(tag: string, onProgress?: (done: number, total: number) => void): Promise<number> {
    return this.rewrite(
      (item) => item.tags.includes(tag),
      (item) => {
        item.tags = item.tags.filter((t) => t !== tag);
        onProgress?.(1, 1);
      },
      true
    );
  }

  deleteTransactionsWithTag(tag: string, onProgress?: (done: number, total: number) => void): Promise<number> {
    return this.enqueueWrite(async () => {
      const { items } = await this.readRows();
      const rest = items.filter((item) => {
        const hit = item.tags.includes(tag);
        if (hit) onProgress?.(1, 1);
        return !hit;
      });
      if (rest.length !== items.length) {
        await this.backupIfNeeded(true);
        await this.writeAll(rest);
      }
      return items.length - rest.length;
    });
  }

  private matchesCategoryScope(type: string, scope?: "expense" | "income"): boolean {
    if (!scope) return true;
    if (scope === "income") return type === "收入";
    return type !== "收入" && !["转账", "余额变更", "债权变更", "借入", "借出", "还款", "收债"].includes(type);
  }

  renameAccountGlobally(oldName: string, newName: string, _onProgress?: (done: number, total: number) => void): Promise<number> {
    return this.rewrite((item) => item.account === oldName || item.targetAccount === oldName, (item) => {
      if (item.account === oldName) item.account = newName;
      if (item.targetAccount === oldName) item.targetAccount = newName;
    }, true);
  }

  renameCategoryGlobally(
    oldName: string,
    newName: string,
    scopeOrProgress?: "expense" | "income" | ((done: number, total: number) => void),
    _onProgress?: (done: number, total: number) => void
  ): Promise<number> {
    const scope = typeof scopeOrProgress === "string" ? scopeOrProgress : undefined;
    return this.rewrite(
      (item) => item.category === oldName && this.matchesCategoryScope(item.type, scope),
      (item) => { item.category = newName; },
      true
    );
  }

  renameSubcategoryGlobally(
    scope: "expense" | "income",
    parentCategory: string,
    oldSub: string,
    newSub: string
  ): Promise<number> {
    return this.rewrite(
      (item) => item.category === parentCategory && item.subcategory === oldSub && this.matchesCategoryScope(item.type, scope),
      (item) => { item.subcategory = newSub; },
      true
    );
  }

  renameMemberGlobally(oldName: string, newName: string): Promise<number> {
    return this.rewrite((item) => item.member === oldName, (item) => { item.member = newName; }, true);
  }

  renameStoreGlobally(oldName: string, newName: string): Promise<number> {
    return this.rewrite((item) => item.store === oldName, (item) => { item.store = newName; }, true);
  }

  renameProjectGlobally(oldName: string, newName: string): Promise<number> {
    return this.rewrite((item) => item.project === oldName, (item) => { item.project = newName; }, true);
  }

  renameCustomFieldValueGlobally(_key: string, _oldValue: string, _newValue: string, _onProgress?: (done: number, total: number) => void): Promise<number> {
    return Promise.resolve(0);
  }

  clearCustomFieldProperties(_onProgress?: (done: number, total: number) => void): Promise<number> {
    return Promise.resolve(0);
  }

  updateAttachmentPath(_oldPath: string, _newPath: string): Promise<number> {
    return Promise.resolve(0);
  }

  inspectCsvMetadata(text: string): CsvMetadataAnalysis {
    const rows = parseCsv(text);
    return { rowCount: Math.max(0, rows.length - 1), columns: rows[0] ?? [] };
  }

  validateCsvImportStructure(text: string): void {
    const rows = parseCsv(text);
    if (!rows.length || !rows[0]?.some((cell) => cell === "日期" || cell === "账目ID" || cell === "交易类型")) throw new Error("CSV 缺少表头（需要 日期 或 账目ID 列）");
  }
}

export function supportedSuijiType(type: string): boolean {
  return SUiJi_TYPES[type] !== undefined || DEBT_TYPES.has(type);
}
