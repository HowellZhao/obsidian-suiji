import { App, Modal } from "obsidian";
import type BookkeepingPlugin from "./main";
import { ConfirmModal } from "./ui-kit";

/** 标签批量管理 */
export class TagManagerModal extends Modal {
  private busy = false;
  constructor(app: App, private readonly plugin: BookkeepingPlugin, private readonly focusTag?: string) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("bookkeeping-modal", "suiji-manage-modal");
    this.setTitle("标签批量管理");
    void this.render();
  }
  onClose(): void { this.contentEl.empty(); }

  private async render(): Promise<void> {
    const content = this.contentEl;
    content.empty();
    const items = await this.plugin.store.list();
    const counts = new Map<string, number>();
    for (const item of items) {
      for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    if (!counts.size) {
      content.createEl("p", { text: "暂无标签。在记账备注中以 #标签 开头即可添加标签。" });
      return;
    }
    const table = content.createEl("table", { cls: "suiji-manage-table" });
    const header = table.createEl("tr");
    for (const label of ["标签", "账目数", "重命名", "操作"]) header.createEl("th", { text: label });
    for (const [tag, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
      const row = table.createEl("tr");
      row.createEl("td", { text: `#${tag}` });
      row.createEl("td", { text: String(count) });
      const renameCell = row.createEl("td");
      const input = renameCell.createEl("input", { type: "text", placeholder: "新标签名", value: this.focusTag === tag ? tag : "" });
      renameCell.createEl("button", { text: "重命名" }).addEventListener("click", () => {
        const next = input.value.trim().replace(/^#/, "");
        if (!next || next === tag) return;
        void this.run(() => this.plugin.store.updateTagGlobally(tag, next), `已将 ${count} 笔账目的标签 #${tag} 改为 #${next}`);
      });
      const actions = row.createEl("td");
      actions.createEl("button", { text: "移除标签" }).addEventListener("click", () => {
        new ConfirmModal(this.app, `确定从全部 ${count} 笔账目中移除标签 #${tag}？（账目本身会完整保留）`, () => {
          void this.run(() => this.plugin.store.removeTagGlobally(tag), `已从 ${count} 笔账目移除标签 #${tag}`);
        }).open();
      });
    }
  }

  private async run(action: () => Promise<number>, message: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await action();
      this.plugin.notice(message);
      await this.plugin.saveSettingsQuietly();
      await this.plugin.refreshDashboards();
      await this.render();
    } catch (error) {
      this.plugin.notice(error instanceof Error ? error.message : "操作失败");
    } finally {
      this.busy = false;
    }
  }
}
