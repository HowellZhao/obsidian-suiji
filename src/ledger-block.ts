import { MarkdownRenderChild } from "obsidian";
import type BookkeepingPlugin from "./main";
import { errorMessageZh, safeFolder } from "./utils";
import { fmtMoney, fmtMoneyMasked } from "./ui-kit";

/** 只读表格嵌入：`suiji` 代码块支持按 month/from/to/account/type/category/member/project/store/tag/limit/mode 嵌入笔记 */
export class LedgerBlock extends MarkdownRenderChild {
  private version = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(container: HTMLElement, private readonly plugin: BookkeepingPlugin, private readonly source: string) {
    super(container);
  }

  onload(): void {
    const refresh = (file?: { path: string }): void => {
      const p = file?.path;
      const folder = safeFolder(this.plugin.settings.ledgerFolder);
      if (p) {
        if (!p.startsWith(`${folder}/`)) return;
        if (p.endsWith("/summary.json") || p.endsWith("/AI_GUIDE.md") || p.includes("/.backups/")) return;
      }
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.render(), 200);
    };
    this.registerEvent(this.plugin.app.vault.on("modify", refresh));
    this.registerEvent(this.plugin.app.vault.on("create", refresh));
    this.registerEvent(this.plugin.app.vault.on("delete", refresh));
    this.registerEvent(this.plugin.app.vault.on("rename", (f) => refresh(f)));
    this.register(() => { clearTimeout(this.timer); this.version++; });
    void this.render();
  }

  private async render(): Promise<void> {
    const version = ++this.version;
    try {
      const query = Object.fromEntries(
        this.source
          .split(/\r?\n/)
          .map((line) => {
            const index = line.indexOf(":");
            return index < 0 ? [] : [line.slice(0, index).trim(), line.slice(index + 1).trim()];
          })
          .filter((row) => row.length === 2)
      );
      const requested = Number(query.limit ?? 20);
      const limit = Number.isFinite(requested) ? Math.min(500, Math.max(1, Math.floor(requested))) : 20;
      const items = (await this.plugin.store.list()).filter((item) =>
        (!query.month || item.date.startsWith(query.month)) &&
        (!query.from || item.date >= query.from) &&
        (!query.to || item.date <= query.to) &&
        (!query.account || item.account === query.account || item.targetAccount === query.account) &&
        (!query.type || item.type === query.type) &&
        (!query.category || item.category === query.category) &&
        (!query.member || item.member === query.member) &&
        (!query.project || item.project === query.project) &&
        (!query.store || item.store === query.store) &&
        (!query.tag || item.tags.includes(query.tag))
      ).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));

      if (version !== this.version) return;
      this.containerEl.empty();
      const card = this.containerEl.createDiv({ cls: "suiji-block-card" });
      const m = Boolean(this.plugin.settings.privacyMode);
      const engine = await this.plugin.store.engine();
      const s = engine.summarizeItems(items);

      const summary = card.createEl("p", { cls: "suiji-block-summary" });
      summary.setText(`Suiji 账目 ${s.count} 笔 · 收入 +${fmtMoneyMasked(s.income, m)} · 支出 -${fmtMoneyMasked(s.expense, m)} · 结余 ${fmtMoneyMasked(s.balance, m)} (${engine.baseCurrency})`);

      if (query.mode === "summary") return;

      const tableWrap = card.createDiv({ cls: "suiji-table-scroll" });
      const table = tableWrap.createEl("table", { cls: "suiji-block-table" });
      const header = table.createEl("tr");
      for (const label of ["日期", "内容", "类型", "分类", "账户", "金额"]) header.createEl("th", { text: label });
      for (const item of items.slice(0, limit)) {
        const row = table.createEl("tr");
        row.createEl("td", { text: item.date });
        const titleLink = row.createEl("td");
        titleLink.createEl("a", { text: item.title, href: `obsidian://suiji?id=${encodeURIComponent(item.id)}`, cls: "bookkeeping-user-text" });
        if (item.attachments.length) titleLink.createSpan({ cls: "suiji-attach-count", text: ` 📎${item.attachments.length}` });
        row.createEl("td", { text: this.plugin.settings.typeLabels[item.type] ?? item.type });
        row.createEl("td", { text: item.subcategory ? `${item.category}/${item.subcategory}` : item.category });
        row.createEl("td", { text: item.targetAccount ? `${item.account}→${item.targetAccount}` : item.account });
        row.createEl("td", { text: m ? "****" : `${fmtMoney(item.amount)} ${engine.baseCurrency}` });
      }
    } catch (error) {
      if (version === this.version) this.containerEl.setText(errorMessageZh(error));
    }
  }
}
