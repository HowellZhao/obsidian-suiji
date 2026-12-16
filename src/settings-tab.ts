import { App, PluginSettingTab, Setting } from "obsidian";
import type BookkeepingPlugin from "./main";
import { ConfirmModal, setMoneyGrouping } from "./ui-kit";
import { PLUGIN_VERSION, errorMessageZh } from "./utils";
import { ACCOUNT_GROUPS, type NumberGrouping } from "./types";
import { SuiJiReportsModal } from "./views-reports";

export class BookkeepingSettingTab extends PluginSettingTab {
  plugin: BookkeepingPlugin;

  constructor(app: App, plugin: BookkeepingPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("suiji-settings");

    // ============ 通用 ============
    new Setting(containerEl).setName("通用与隐私").setHeading();
    new Setting(containerEl).setName("货币符号").setDesc("账本本位币符号（报表与余额显示用）")
      .addText((text) => text.setValue(this.plugin.settings.currency).onChange(async (value) => {
        this.plugin.settings.currency = value.trim() || "¥";
        await this.plugin.saveSettingsQuietly();
        await this.plugin.refreshDashboards();
      }));
    new Setting(containerEl).setName("本位币代码").setDesc("用于汇率换算的三位币种代码（如 CNY、SAR）")
      .addText((text) => text.setValue(this.plugin.settings.finance.baseCurrency).onChange(async (value) => {
        this.plugin.settings.finance.baseCurrency = value.trim().toUpperCase() || "CNY";
        await this.plugin.saveSettingsQuietly();
        await this.plugin.refreshDashboards();
      }));
    new Setting(containerEl).setName("隐私模式（隐藏金额）").setDesc("将界面中的金额数字显示为 ****，可在主界面右上角一键切换")
      .addToggle((toggle) => toggle.setValue(Boolean(this.plugin.settings.privacyMode)).onChange(async (value) => {
        this.plugin.settings.privacyMode = value;
        await this.plugin.saveSettingsQuietly();
        await this.plugin.refreshDashboards();
      }));
    new Setting(containerEl).setName("收入颜色").addColorPicker((picker) => picker
      .setValue(this.plugin.settings.incomeColor)
      .onChange(async (value) => { this.plugin.settings.incomeColor = value; await this.plugin.saveSettingsQuietly(); await this.plugin.refreshDashboards(); }));
    new Setting(containerEl).setName("支出颜色").addColorPicker((picker) => picker
      .setValue(this.plugin.settings.expenseColor)
      .onChange(async (value) => { this.plugin.settings.expenseColor = value; await this.plugin.saveSettingsQuietly(); await this.plugin.refreshDashboards(); }));
    new Setting(containerEl).setName("数字分组").addDropdown((dropdown) => dropdown
      .addOptions({ "thousand": "千（1,000）", "wan": "万（1,0000）", "none": "不分组" })
      .setValue(this.plugin.settings.numberGrouping)
      .onChange(async (value) => {
        this.plugin.settings.numberGrouping = value as NumberGrouping;
        setMoneyGrouping(this.plugin.settings.numberGrouping);
        await this.plugin.saveSettingsQuietly();
        await this.plugin.refreshDashboards();
      }));
    new Setting(containerEl).setName("日历周起始日").addDropdown((dropdown) => dropdown
      .addOptions({ "sunday": "周日", "monday": "周一" })
      .setValue(this.plugin.settings.calendarWeekStart)
      .onChange(async (value) => {
        this.plugin.settings.calendarWeekStart = value as "sunday" | "monday";
        await this.plugin.saveSettingsQuietly();
        await this.plugin.refreshDashboards();
      }));
    new Setting(containerEl).setName("每月起始日").setDesc("支持自定义周期起始日（如工资发放日）；设为 1 即自然月")
      .addText((text) => text.setValue(String(this.plugin.settings.monthStartDay)).onChange(async (value) => {
        const day = Number(value);
        if (Number.isInteger(day) && day >= 1 && day <= 28) {
          this.plugin.settings.monthStartDay = day;
          await this.plugin.saveSettingsQuietly();
          await this.plugin.refreshDashboards();
        }
      }));

    // ============ 记账 ============
    new Setting(containerEl).setName("记账体验").setHeading();
    new Setting(containerEl).setName("默认记账方式").addDropdown((dropdown) => dropdown
      .addOptions({ "mobile": "可视化极速记账弹窗（推荐）", "desktop": "一句话自然语言快记" })
      .setValue(this.plugin.settings.entryMode === "desktop" ? "desktop" : "mobile")
      .onChange(async (value) => {
        this.plugin.settings.entryMode = value as "desktop" | "mobile";
        await this.plugin.saveSettingsQuietly();
      }));
    new Setting(containerEl).setName("默认类型").addDropdown((dropdown) => dropdown
      .addOptions(Object.fromEntries(this.plugin.settings.typeOrder.map((type) => [type, this.plugin.settings.typeLabels[type] ?? type])))
      .setValue(this.plugin.settings.defaultType)
      .onChange(async (value) => { this.plugin.settings.defaultType = value; await this.plugin.saveSettingsQuietly(); }));
    new Setting(containerEl).setName("默认账户").addDropdown((dropdown) => {
      const accounts = this.plugin.settings.accounts.map((account) => account.name);
      dropdown.addOptions(Object.fromEntries(accounts.map((name) => [name, name])));
      if (accounts.includes(this.plugin.settings.defaultAccount)) dropdown.setValue(this.plugin.settings.defaultAccount);
      dropdown.onChange(async (value) => { this.plugin.settings.defaultAccount = value; await this.plugin.saveSettingsQuietly(); });
    });
    new Setting(containerEl).setName("连续记账").setDesc("保存一笔后自动清空金额并继续记下一笔")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.mobileContinuousEntry).onChange(async (value) => {
        this.plugin.settings.mobileContinuousEntry = value;
        this.plugin.settings.desktopContinuousEntry = value;
        await this.plugin.saveSettingsQuietly();
      }));
    new Setting(containerEl).setName("启用附件").setDesc("记账时支持拖拽、选择或 Ctrl+V 直接粘贴图片凭证")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.enableEntryAttachments).onChange(async (value) => {
        this.plugin.settings.enableEntryAttachments = value;
        await this.plugin.saveSettingsQuietly();
      }));

    // ============ 数据安全与 AI Agent 桥接 ============
    new Setting(containerEl).setName("数据安全与 AI Agent 接口").setHeading();
    new Setting(containerEl).setName("自动滚动备份").setDesc("每日或批量删除/导入前自动备份 records.csv 至账本 .backups 目录（保留最近 10 份）")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.autoBackup !== false).onChange(async (value) => {
        this.plugin.settings.autoBackup = value;
        await this.plugin.saveSettingsQuietly();
      }));
    new Setting(containerEl).setName("AI Agent 数据库接口").setDesc("自动维护 summary.json（精确查询快照）、AI_GUIDE.md（规范文档），并监听 inbox.jsonl 自动入账")
      .addToggle((toggle) => toggle.setValue(this.plugin.settings.aiBridgeEnabled !== false).onChange(async (value) => {
        this.plugin.settings.aiBridgeEnabled = value;
        await this.plugin.saveSettingsQuietly();
        if (value) void this.plugin.runAiBridge(true, true);
      }));

    // ============ 账本 ============
    new Setting(containerEl).setName("账本（多账本）").setHeading();
    for (const ledger of this.plugin.settings.ledgers) {
      const active = ledger.id === this.plugin.settings.activeLedgerId;
      const setting = new Setting(containerEl).setName(active ? `${ledger.name}（当前）` : ledger.name).setDesc(`文件夹：${ledger.folder} · 币种：${ledger.currency}`);
      if (!active) {
        setting.addButton((button) => button.setButtonText("切换").onClick(async () => {
          await this.plugin.switchLedger(ledger.id);
          this.display();
        }));
      }
      setting.addButton((button) => {
        button.setButtonText("删除").onClick(() => {
          new ConfirmModal(
            this.app,
            `确定从账本列表移除「${ledger.name}」？`,
            () => {
              void this.plugin.deleteLedger(ledger.id)
                .then(() => {
                  this.plugin.notice(`已移除账本「${ledger.name}」`);
                  this.display();
                })
                .catch((error) => this.plugin.notice(errorMessageZh(error)));
            },
            {
              title: "移除账本确认",
              detail: `本地目录 ${ledger.folder} 及其 CSV 文件会完整保留，不会从磁盘删除。`,
              confirmText: "确认移除"
            }
          ).open();
        });
        button.buttonEl.addClass("mod-warning");
      });
    }

    let draftLedgerName = "";
    let draftLedgerFolder = "";
    new Setting(containerEl)
      .setName("新建账本")
      .setDesc("输入新账本名称与独立存储目录，确认后创建并自动切换")
      .addText((text) => text.setPlaceholder("账本名称（如：副业账本）").onChange((v) => { draftLedgerName = v; }))
      .addText((text) => text.setPlaceholder("文件夹（如：记账/副业）").onChange((v) => { draftLedgerFolder = v; }))
      .addButton((button) => button.setButtonText("新增账本").setCta().onClick(() => {
        const name = draftLedgerName.trim();
        const folder = draftLedgerFolder.trim();
        if (!name || !folder) return void this.plugin.notice("请填写新账本名称与存储文件夹");
        new ConfirmModal(
          this.app,
          `确定新建账本「${name}」并切换到该账本？`,
          () => {
            void this.plugin.createLedger(name, folder)
              .then(() => {
                this.plugin.notice(`已创建并切换至账本「${name}」`);
                this.display();
              })
              .catch((error) => this.plugin.notice(errorMessageZh(error)));
          },
          { title: "新建账本确认", detail: `数据存储目录：${folder}`, confirmText: "确认创建", danger: false }
        ).open();
      }));

    const manageSetting = new Setting(containerEl)
      .setName("管理中心快捷入口")
      .setDesc(`账户 (${this.plugin.settings.accounts.length}) · 分类 (${this.plugin.settings.categories.length + this.plugin.settings.incomeCategories.length}) · 成员 (${this.plugin.settings.members.length}) · 商家 (${this.plugin.settings.stores.length}) · 项目 (${this.plugin.settings.projects.length})`);
    manageSetting.controlEl.addClass("suiji-settings-quick-grid");
    for (const [label, page] of [
      ["账户管理", "accounts"],
      ["分类·成员·商家·项目", "categories"],
      ["记账模板", "templates"],
      ["汇率管理", "rates"],
      ["预算管理", "budget"],
      ["周期账", "recurring"],
      ["借贷中心", "debts"],
      ["账本·AI", "ledgers"]
    ] as const) {
      manageSetting.addButton((button) => button.setButtonText(label).onClick(() => this.plugin.openManage(page)));
    }

    // ============ 数据 ============
    new Setting(containerEl).setName("数据导入导出").setHeading();
    new Setting(containerEl).setName("导入 / 导出随手记 XLS").setDesc("与随手记官方 5 工作表 Excel 格式双向兼容")
      .addButton((button) => button.setButtonText("导入XLS").onClick(() => this.plugin.openImportSuiJi()))
      .addButton((button) => button.setButtonText("导出XLS").onClick(() => this.plugin.openExportSuiJi()));
    new Setting(containerEl).setName("导出 / 导入 CSV").setDesc("CSV 即账本核心数据库（records.csv）")
      .addButton((button) => button.setButtonText("导出CSV").onClick(async () => {
        const file = await this.plugin.store.exportCsv({});
        this.plugin.notice(`已导出：${file.path}`);
      }))
      .addButton((button) => button.setButtonText("导入CSV").onClick(() => this.plugin.openCsvImporter()));
    new Setting(containerEl).setName("财务报表").setDesc("10 类交互式可下钻报表与 Markdown 复盘导出")
      .addButton((button) => button.setButtonText("打开报表").onClick(() => new SuiJiReportsModal(this.app, this.plugin).open()));

    // ============ 关于 ============
    new Setting(containerEl).setName(`关于 Suiji v${PLUGIN_VERSION}`).setHeading();
    const usage = containerEl.createDiv({ cls: "suiji-settings-usage" });
    usage.createDiv({ cls: "suiji-settings-usage-title", text: "笔记内嵌账目代码块" });
    usage.createEl("pre", { text: "```suiji\nmonth: 2026-12\ntype: 支出\nlimit: 30\n```" });
    usage.createEl("p", { text: "支持参数：month、from、to、type、account、category、member、project、store、tag、limit（最大500）、mode: summary。" });
    new Setting(containerEl).setName("刷新账本数据").addButton((button) => button.setButtonText("立即刷新").onClick(() => void this.plugin.reloadLedgerAndViews()));
    void ACCOUNT_GROUPS;
  }
}
