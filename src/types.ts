import type { TFile } from "obsidian";
import { DEFAULT_BETA, type BetaSettings } from "./beta";

export type TransactionType = string;
export type Necessity = string;
export type EntryMode = "auto" | "desktop" | "mobile";
export type OptionField = "account" | "type" | "necessity" | "category" | "subcategory" | "member" | "store" | "project" | "attachments";
export type BuiltinEntryField = "date" | OptionField | "title" | "amount" | "note";
export type CustomFieldKey = `custom:${string}`;
export type EntryField = BuiltinEntryField | CustomFieldKey;
export type FilterPersistenceMode = "none" | "current" | "monthly";
export type Language = "zh-CN" | "zh-TW" | "en" | "fr" | "ru" | "es" | "ar" | "ja" | "ko" | "de" | "pt" | "fa";
export type BuiltinTableColumn = "date" | "title" | "type" | "necessity" | "category" | "subcategory" | "account" | "member" | "store" | "project" | "amount" | "note" | "tags" | "attachments" | "actions";
export type TableColumn = BuiltinTableColumn | CustomFieldKey;
export type TrendMetric = "expense" | "income" | "net" | "balance";
export type ChartType = "line" | "area" | "bar";
export type PieMetric = "expenseCategory" | "incomeCategory" | "necessityExpense" | "accountExpense" | "accountIncome" | "accountBalance";
export type TagMetric = "expense" | "income" | "net" | "count";
export type TagSort = "amountDesc" | "amountAsc" | "nameAsc" | "nameDesc";
export type CalendarMetric = "expense" | "income" | "net";
export type ChartKind = "trend" | "pie" | "tag" | "calendar" | "budget" | "account";
export type ChartWidth = "half" | "full";
export type ChartMetric = TrendMetric | PieMetric | TagMetric | CalendarMetric | "budget" | "account";
export type HeaderAction = "export" | "import" | "period" | "refresh" | "tags" | "settings";
export type AnnualChartMetric = "monthlyNet" | "monthlyIncome" | "monthlyExpense" | "tagExpense" | "tagIncome" | "tagNet" | "tagCount" | "accountBalance";
export type NumberGrouping = "none" | "thousand" | "wan";
export type YearMonthDisplayFormat = "YYYY-MM" | "YYYY/MM" | "YYYY.MM" | "YYYY年MM月" | "MM/YYYY" | "MM-YYYY" | "MMM YYYY";
export type DateDisplayFormat = "MM-DD" | "MM/DD" | "MM.DD" | "MM月DD日" | "DD-MM" | "DD/MM" | "DD.MM" | "YYYY-MM-DD" | "YYYY/MM/DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "DD.MM.YYYY" | "YYYY年MM月DD日";
export type TimeDisplayFormat = "24h" | "12h";
export type TypeEffect = "positive" | "negative" | "neutral";
export type CalendarWeekStart = "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday";
/** A vault remains Markdown-first; this only changes how records are grouped. */
export type MarkdownStorageFormat = "single" | "daily";
export type AiProvider = "openai-compatible" | "anthropic" | "gemini";

export interface FinanceDetails {
  currency: string;
  baseCurrency: string;
  nativeAmount: number;
  rate: number;
  rateDate: string;
  rateSource?: string;
  /** 转账转入账户的原币金额（随手记双金额；XLS 导出丢失，存于账本配置 transferIns） */
  nativeAmountIn?: number;
  /** 转入账户币种汇率 */
  rateIn?: number;
  kind?: "borrow" | "lend" | "repayment" | "collection" | "refund" | "reimbursement" | "split";
  relatedId?: string;
  party?: string;
  dueDate?: string;
  cashEffect?: "positive" | "negative";
  occurrence?: string;
  splitId?: string;
  claim?: { kind: "refund" | "reimbursement"; amount: number; dueDate: string; closed: boolean };
}
export interface EntryTemplate { id: string; name: string; draft: TransactionDraft; }
export interface RecurringRule {
  id: string; name: string; draft: TransactionDraft;
  startDate: string; nextDate: string; endDate: string;
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  enabled: boolean;
}
export interface FinanceSettings {
  baseCurrency: string;
  rates: Record<string, { rate: number; date: string; source: string }>;
  templates: EntryTemplate[];
  recurring: RecurringRule[];
}

export interface SavedLedgerView { id: string; name: string; month: string; filters: DashboardFilterState; }
export interface SavingsGoal { id: string; name: string; target: number; saved: number; dueDate: string; }
export interface PlanningSettings {
  claimsEnabled: boolean;
  forecastEnabled: boolean;
  goalsEnabled: boolean;
  viewsEnabled: boolean;
  showDueSummary: boolean;
  dueDays: number;
  forecastDays: number;
  includeClaims: boolean;
  includeLoans: boolean;
  includeRecurring: boolean;
  rollover: "off" | "positive" | "all";
  rolloverStart: string;
  budgetBases: Record<string, Record<string, number>>;
  goals: SavingsGoal[];
  views: SavedLedgerView[];
  reportFolder: string;
  reportDetails: boolean;
  pageSize: number;
  embedLimit: number;
  healthLimit: number;
}
export const DEFAULT_PLANNING: PlanningSettings = {
  claimsEnabled: true, forecastEnabled: true, goalsEnabled: true, viewsEnabled: true,
  showDueSummary: false, dueDays: 7, forecastDays: 90,
  includeClaims: true, includeLoans: true, includeRecurring: true,
  rollover: "off", rolloverStart: "", budgetBases: {}, goals: [], views: [],
  reportFolder: "", reportDetails: false, pageSize: 100, embedLimit: 20, healthLimit: 100
};

export interface DashboardChartConfig {
  id: string;
  title: string;
  kind: ChartKind;
  visible: boolean;
  width: ChartWidth;
  metric: ChartMetric;
  chartType?: ChartType;
  tagSort?: TagSort;
}

export interface AnnualChartConfig {
  id: string;
  title: string;
  metric: AnnualChartMetric;
  visible: boolean;
}

export interface KeyboardShortcutConfig {
  confirm: string;
  previous: string;
  next: string;
  back: string;
  close: string;
}

export interface AccountConfig {
  name: string;
  initialBalance: number;
  code: string;
  group?: AccountGroup;
  currency?: string;
  hidden?: boolean;
  note?: string;
}

/** 随手记八大账户组 */
export type AccountGroup = "现金账户" | "金融账户" | "虚拟账户" | "信用账户" | "负债账户" | "债权账户" | "投资账户" | "保险账户";
export const ACCOUNT_GROUPS: AccountGroup[] = ["现金账户", "金融账户", "虚拟账户", "信用账户", "负债账户", "债权账户", "投资账户", "保险账户"];

/** 账本（多账本支持） */
export interface LedgerInfo {
  id: string;
  name: string;
  folder: string;
  currency: string;
  createdAt: string;
}

export type CustomFieldKind = "text" | "select";

export interface CategoryIconConfig {
  icon: string;
  color: string;
}

export interface CustomFieldConfig {
  id: string;
  name: string;
  property: string;
  kind: CustomFieldKind;
  options: string[];
  optionCodes: Record<string, string>;
  defaultValue: string;
  initialOptions: string[];
  initialOptionCodes: Record<string, string>;
  initialDefaultValue: string;
  enabled: boolean;
}

const RESERVED_TRANSACTION_PROPERTIES = new Set([
  "记账插件", "账目ID", "账目列表", "财务扩展", "_bookkeepingBody", "_bookkeepingDaily", "时间", "日期", "时刻", "类型", "标签", "分类", "账户", "目标账户", "内容", "金额", "算式", "备注", "附件", "tags"
].map((property) => property.toLocaleLowerCase("zh-CN")));

export const isReservedTransactionProperty = (property: string): boolean => RESERVED_TRANSACTION_PROPERTIES.has(property.trim().toLocaleLowerCase("zh-CN"));

export const customFieldDefaultValue = (field: CustomFieldConfig): string => field.kind === "select"
  ? (field.options.includes(field.defaultValue) ? field.defaultValue : (field.options[0] ?? ""))
  : "";

export const customFieldKey = (id: string): CustomFieldKey => `custom:${id}`;
export const isCustomFieldKey = (value: string): value is CustomFieldKey => value.startsWith("custom:");
export const customFieldId = (key: CustomFieldKey): string => key.slice("custom:".length);

export interface DashboardFilterState {
  types: TransactionType[];
  necessities: Necessity[];
  categories: string[];
  accounts: string[];
  customFields: Record<string, string[]>;
  keyword: string;
  amountMin: string;
  amountMax: string;
  dateFrom: string;
  dateTo: string;
  tags: string;
  crossMonth: boolean;
  calendarDate: string;
}

export interface BookkeepingSettings {
  beta: BetaSettings;
  ledgerFolder: string;
  /** 账本名称（用于导出文件命名与界面展示） */
  bookName: string;
  exportFolder: string;
  currency: string;
  finance: FinanceSettings;
  planning: PlanningSettings;
  incomeColor: string;
  expenseColor: string;
  numberGrouping: NumberGrouping;
  yearMonthDisplayFormat: YearMonthDisplayFormat;
  dateDisplayFormat: DateDisplayFormat;
  timeDisplayFormat: TimeDisplayFormat;
  entryMode: EntryMode;
  enableCategory: boolean;
  enableAccount: boolean;
  enableType: boolean;
  enableNecessity: boolean;
  enableNote: boolean;
  customFields: CustomFieldConfig[];
  optionFieldOrder: EntryField[];
  /** 账本列表与当前账本（多账本） */
  ledgers: LedgerInfo[];
  activeLedgerId: string;
  /** 每月第一天（影响统计口径），1-28 */
  monthStartDay: number;
  members: string[];
  stores: string[];
  projects: string[];
  /** 二级分类：key 为 `expense:一级分类` 或 `income:一级分类` */
  subcategories: Record<string, string[]>;
  categories: string[];
  incomeCategories: string[];
  typeCodes: Record<TransactionType, string>;
  necessityCodes: Record<Necessity, string>;
  typeLabels: Record<TransactionType, string>;
  necessityLabels: Record<Necessity, string>;
  typeOrder: TransactionType[];
  necessityOrder: Necessity[];
  typeEffects: Record<TransactionType, TypeEffect>;
  categoryCodes: Record<string, string>;
  incomeCategoryCodes: Record<string, string>;
  accounts: AccountConfig[];
  /** 跨币种转账转入金额覆盖表（账目ID -> 转入账户原币金额；随手记 XLS 丢失转入金额） */
  transferIns?: Record<string, number>;
  monthlyBudgets: Record<string, number>;
  monthlyOpeningBalances: Record<string, Record<string, number>>;
  defaultType: TransactionType;
  defaultNecessity: Necessity;
  defaultCategory: string;
  defaultIncomeCategory: string;
  defaultAccount: string;
  desktopContinuousEntry: boolean;
  mobileContinuousEntry: boolean;
  continuousMigratedV32?: boolean;
  groupingMigratedV35?: boolean;
  openDashboardAfterEntry: boolean;
  allowNumericTitle: boolean;
  allowEmptyAmount: boolean;
  tableColumnOrder: TableColumn[];
  visibleTableColumns: TableColumn[];
  tableColumnLabels: Record<string, string>;
  tableColumnWidths: Partial<Record<string, number>>;
  chartConfigs: DashboardChartConfig[];
  annualChartConfigs: AnnualChartConfig[];
  showBudgetPanel: boolean;
  showAccountPanel: boolean;
  enableInlineEditing: boolean;
  editableColumns: TableColumn[];
  enableEntryAttachments: boolean;
  attachmentFolder: string;
  saveExpressionInNote: boolean;
  undoDeleteSeconds: number;
  confirmDelete: boolean;
  showEditAction: boolean;
  showOpenAction: boolean;
  showDeleteAction: boolean;
  keyboardShortcuts: KeyboardShortcutConfig;
  collapsedHeaderActions: HeaderAction[];
  headerActionOrder: HeaderAction[];
  calendarWeekStart: CalendarWeekStart;
  showFloatingBackToTop: boolean;
  language: Language;
  filterPersistence: FilterPersistenceMode;
  saveFiltersOnExit: boolean;
  lastDashboardMonth: string;
  savedDashboardAdvancedFilters: boolean;
  savedMonthlyDashboardAdvancedFilters: Record<string, boolean>;
  savedDashboardFilters: DashboardFilterState;
  savedMonthlyDashboardFilters: Record<string, DashboardFilterState>;
  disabledLanguages: Language[];
  ribbonPosition: number;
  allowDuplicateContent: boolean;
  customTags: string[];
  /** v3 record backend: one Markdown file per record, or one file per day. */
  storageFormat: MarkdownStorageFormat;
  /** Kept local in Obsidian plugin data. Never included in exports or AI prompts. */
  aiProvider: AiProvider;
  aiEndpoint: string;
  aiApiKey: string;
  aiModel: string;
  aiAnalysisPrompt: string;
  /** 隐私模式：隐藏首页/流水/报表的金额明文 */
  privacyMode?: boolean;
  /** 自动备份到账本 .backups 目录 */
  autoBackup?: boolean;
  /** 自动监听并吞吐 AI 收件箱 inbox.jsonl */
  aiBridgeEnabled?: boolean;
  /** 流水各维度中已手动隐藏的分组名称（仅隐藏分组卡片，不篡改总计） */
  hiddenDimensionItems?: Partial<Record<LedgerDimensionKey, string[]>>;
  /** 「按账户」维度中隐藏当前原币余额为 0 的账户 */
  hideZeroAccountsInLedger?: boolean;
  /** 概览仪表盘自定义指标、模块显示开关、排序与半宽/全宽排版 */
  overviewLayout?: OverviewLayoutConfig;
  /** 自定义分类图标与配色：key 为 `expense:一级`、`expense:一级:二级`、`income:一级`、`income:一级:二级` */
  categoryIcons?: Record<string, CategoryIconConfig>;
}

export type LedgerDimensionKey = "account" | "category" | "project" | "store" | "member";

export type OverviewKpiId =
  | "monthBalance"
  | "monthIO"
  | "yearSummary"
  | "dailyExpense"
  | "netWorthDelta"
  | "savingRateYear"
  | "fxExposure"
  | "maxExpenseMonth";

export type OverviewCardId =
  | "hero"
  | "assetDonut"
  | "topAccounts"
  | "periodTable"
  | "trend12m"
  | "netWorth12m"
  | "dailyRhythm"
  | "categoryDonut"
  | "brief";

export interface OverviewCardLayout {
  id: OverviewCardId;
  visible: boolean;
  span: "half" | "full";
}

export interface OverviewLayoutConfig {
  kpis: OverviewKpiId[];
  cards: OverviewCardLayout[];
}

export const DEFAULT_OVERVIEW_LAYOUT: OverviewLayoutConfig = {
  kpis: ["monthBalance", "monthIO", "yearSummary", "dailyExpense"],
  cards: [
    { id: "hero", visible: true, span: "full" },
    { id: "assetDonut", visible: true, span: "half" },
    { id: "topAccounts", visible: true, span: "half" },
    { id: "periodTable", visible: true, span: "full" },
    { id: "trend12m", visible: true, span: "half" },
    { id: "netWorth12m", visible: true, span: "half" },
    { id: "dailyRhythm", visible: true, span: "full" },
    { id: "categoryDonut", visible: true, span: "full" },
    { id: "brief", visible: true, span: "full" }
  ]
};

export function canRecordTransfer(settings: Pick<BookkeepingSettings, "enableType" | "enableAccount" | "accounts">): boolean {
  return settings.enableType && settings.enableAccount && settings.accounts.length > 1;
}

export function usableDefaultType(settings: Pick<BookkeepingSettings, "defaultType" | "typeOrder" | "enableType" | "enableAccount" | "accounts">): TransactionType {
  if (settings.defaultType !== "转账" || canRecordTransfer(settings)) return settings.defaultType;
  return settings.typeOrder.find((type) => type !== "转账") ?? "支出";
}

export interface TransactionDraft {
  finance?: FinanceDetails;
  date: string;
  time: string;
  type: TransactionType;
  necessity: Necessity;
  category: string;
  subcategory: string;
  member: string;
  store: string;
  project: string;
  currency?: string;
  rate?: number;
  baseAmount?: number;
  account: string;
  targetAccount: string;
  title: string;
  amount: number;
  expression: string;
  note: string;
  tags: string[];
  attachments: string[];
  customValues: Record<string, string>;
  customProperties?: Record<string, string>;
}

export interface Transaction extends TransactionDraft {
  id: string;
  /** 表格存储模式下无对应文件；仅兼容旧 Markdown 存储时存在。 */
  file?: TFile | null;
  legacy: boolean;
  /** Read snapshot used to reject stale edits rather than overwrite external changes. */
  rawProperties?: Record<string, unknown>;
}

export interface MonthSummary {
  income: number;
  expense: number;
  balance: number;
  expenseCount: number;
  incomeCount: number;
  byCategory: Map<string, number>;
  byDay: Map<string, number>;
}

export const DEFAULT_SETTINGS: BookkeepingSettings = {
  beta: DEFAULT_BETA,
  ledgerFolder: "记账",
  bookName: "主账本",
  exportFolder: "记账/导出",
  currency: "¥",
  finance: { baseCurrency: "CNY", rates: {}, templates: [], recurring: [] },
  planning: JSON.parse(JSON.stringify(DEFAULT_PLANNING)) as PlanningSettings,
  incomeColor: "#ea580c",
  expenseColor: "#059669",
  numberGrouping: "thousand",
  yearMonthDisplayFormat: "YYYY年MM月",
  dateDisplayFormat: "MM-DD",
  timeDisplayFormat: "24h",
  entryMode: "mobile",
  enableCategory: true,
  enableAccount: true,
  enableType: true,
  enableNecessity: false,
  enableNote: true,
  customFields: [],
  optionFieldOrder: ["date", "type", "category", "subcategory", "account", "amount", "member", "store", "project", "note", "attachments"],
  /** 多账本默认值：首次运行由插件初始化 */
  ledgers: [],
  activeLedgerId: "",
  monthStartDay: 1,
  members: [],
  stores: [],
  projects: [],
  subcategories: {},
  categories: ["未分类", "餐饮", "交通", "购物", "居住", "医疗", "学习", "娱乐", "人情", "其他"],
  incomeCategories: ["工资", "奖金", "报销", "理财", "兼职", "其他收入"],
  typeCodes: { "支出": "1", "收入": "2", "转账": "3", "代付": "4", "借入": "5", "借出": "6", "还款": "7", "收债": "8", "余额变更": "9", "债权变更": "10" },
  necessityCodes: { "必需": "1", "非必需": "2" },
  typeLabels: { "支出": "支出", "收入": "收入", "转账": "转账", "代付": "代付", "借入": "借入", "借出": "借出", "还款": "还款", "收债": "收债", "余额变更": "余额变更", "债权变更": "债权变更" },
  necessityLabels: { "必需": "必需", "非必需": "非必需" },
  typeOrder: ["支出", "收入", "转账", "代付", "借入", "借出", "还款", "收债", "余额变更", "债权变更"],
  necessityOrder: ["必需", "非必需"],
  typeEffects: { "支出": "negative", "收入": "positive", "转账": "neutral", "代付": "negative", "借入": "positive", "借出": "negative", "还款": "negative", "收债": "positive", "余额变更": "neutral", "债权变更": "neutral" },
  categoryCodes: { "未分类": "0", "餐饮": "1", "交通": "2", "购物": "3", "居住": "4", "医疗": "5", "学习": "6", "娱乐": "7", "人情": "8", "其他": "9" },
  incomeCategoryCodes: { "工资": "1", "奖金": "2", "报销": "3", "理财": "4", "兼职": "5", "其他收入": "6" },
  accounts: [{ name: "默认账户", initialBalance: 0, code: "1" }],
  transferIns: {},
  monthlyBudgets: {},
  monthlyOpeningBalances: {},
  defaultType: "支出",
  defaultNecessity: "必需",
  defaultCategory: "未分类",
  defaultIncomeCategory: "工资",
  defaultAccount: "默认账户",
  desktopContinuousEntry: false,
  mobileContinuousEntry: false,
  continuousMigratedV32: true,
  openDashboardAfterEntry: true,
  allowNumericTitle: false,
  allowEmptyAmount: false,
  tableColumnOrder: ["date", "title", "type", "category", "subcategory", "account", "member", "store", "project", "amount", "note", "tags", "attachments", "actions"],
  visibleTableColumns: ["date", "title", "type", "category", "subcategory", "account", "amount", "note", "actions"],
  tableColumnLabels: {
    date: "日期",
    title: "内容",
    type: "类型",
    necessity: "必要性",
    category: "分类",
    subcategory: "二级分类",
    account: "账户",
    member: "成员",
    store: "商家",
    project: "项目",
    amount: "金额",
    note: "备注",
    tags: "标签",
    attachments: "附件",
    actions: "操作"
  },
  tableColumnWidths: {},
  chartConfigs: [
    { id: "trend", title: "每日结余趋势", kind: "trend", visible: true, width: "half", chartType: "line", metric: "net" },
    { id: "calendar", title: "日历收支", kind: "calendar", visible: true, width: "half", metric: "net" },
    { id: "category-pie", title: "支出分类占比", kind: "pie", visible: false, width: "half", metric: "expenseCategory" },
    { id: "tag-summary", title: "标签汇总", kind: "tag", visible: false, width: "half", metric: "expense" },
    { id: "budget", title: "预算进度", kind: "budget", visible: false, width: "half", metric: "budget" },
    { id: "account", title: "账户余额", kind: "account", visible: false, width: "half", metric: "account" }
  ],
  annualChartConfigs: [
    { id: "annual-monthly-net", title: "月份结余趋势", metric: "monthlyNet", visible: true }
  ],
  showBudgetPanel: true,
  showAccountPanel: true,
  enableInlineEditing: false,
  editableColumns: ["date", "title", "type", "necessity", "category", "account", "amount", "note", "tags"],
  enableEntryAttachments: true,
  attachmentFolder: "记账/附件",
  saveExpressionInNote: false,
  undoDeleteSeconds: 5,
  confirmDelete: true,
  showEditAction: true,
  showOpenAction: true,
  showDeleteAction: true,
  keyboardShortcuts: {
    confirm: "Enter",
    previous: "ArrowUp",
    next: "ArrowDown",
    back: "Ctrl+Z",
    close: "Escape"
  },
  collapsedHeaderActions: ["export", "import"],
  headerActionOrder: ["export", "import", "period", "refresh", "tags", "settings"],
  calendarWeekStart: "sunday",
  showFloatingBackToTop: true,
  language: "zh-CN",
  filterPersistence: "current",
  saveFiltersOnExit: true,
  lastDashboardMonth: "",
  savedDashboardAdvancedFilters: false,
  savedMonthlyDashboardAdvancedFilters: {},
  savedDashboardFilters: {
    types: [], necessities: [], categories: [], accounts: [], customFields: {}, keyword: "",
    amountMin: "", amountMax: "", dateFrom: "", dateTo: "", tags: "", crossMonth: false, calendarDate: ""
  },
  savedMonthlyDashboardFilters: {},
  disabledLanguages: [],
  ribbonPosition: -1,
  allowDuplicateContent: true,
  customTags: [],
  storageFormat: "single",
  aiProvider: "openai-compatible",
  aiEndpoint: "",
  aiApiKey: "",
  aiModel: "",
  aiAnalysisPrompt: "",
  privacyMode: false,
  autoBackup: true,
  aiBridgeEnabled: true,
  hiddenDimensionItems: {},
  hideZeroAccountsInLedger: false,
  overviewLayout: DEFAULT_OVERVIEW_LAYOUT,
  categoryIcons: {}
};

export const OPTION_FIELD_LABELS: Record<OptionField, string> = {
  account: "账户",
  type: "类型",
  necessity: "必要性",
  category: "一级分类",
  subcategory: "二级分类",
  member: "成员",
  store: "商家",
  project: "项目",
  attachments: "附件"
};

export const ENTRY_FIELD_LABELS: Record<BuiltinEntryField, string> = {
  date: "日期",
  account: "账户",
  type: "类型",
  necessity: "必要性",
  category: "一级分类",
  subcategory: "二级分类",
  member: "成员",
  store: "商家",
  project: "项目",
  attachments: "附件",
  title: "内容",
  amount: "金额",
  note: "备注"
};

export const TABLE_COLUMN_LABELS: Record<BuiltinTableColumn, string> = {
  date: "日期",
  title: "内容",
  type: "类型",
  necessity: "必要性",
  category: "分类",
  subcategory: "二级分类",
  account: "账户",
  member: "成员",
  store: "商家",
  project: "项目",
  amount: "金额",
  note: "备注",
  tags: "标签",
  attachments: "附件",
  actions: "操作"
};
