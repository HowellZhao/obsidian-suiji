// icons.ts — 现代极简金融风分类图标、精选色板与自定义图标继承解析器
import type { CategoryIconConfig, Transaction } from "./types";

export type IconName =
  | "utensils" | "coffee" | "apple"
  | "home" | "zap" | "wrench"
  | "car" | "bus" | "plane" | "fuel"
  | "shopping-bag" | "laptop" | "tv" | "shirt" | "smartphone"
  | "medical" | "pill" | "dumbbell" | "flower" | "scissors"
  | "book" | "graduation-cap" | "gamepad" | "film" | "paw" | "baby"
  | "briefcase" | "trending-up" | "coins" | "credit-card" | "piggy-bank" | "receipt"
  | "heart" | "users" | "shield" | "gift" | "tag" | "dots"
  | "transfer" | "wallet" | "file" | "send" | "arrow-down-circle"
  | "arrow-up-circle" | "file-check" | "circle";

const PATHS: Record<IconName, string> = {
  "utensils": "M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7",
  "coffee": "M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4ZM6 2v3M10 2v3M14 2v3",
  "apple": "M12 6c1.5-2 4-2 5.5-.5C19 7 19.5 9.5 19 12c-.7 3.5-2.5 8-5 8-1 0-1.5-.5-2-.5s-1 .5-2 .5c-2.5 0-4.3-4.5-5-8-.5-2.5 0-5 1.5-6.5C8 4 10.5 4 12 6ZM12 6c0-2 1-3.5 2.5-4",
  "home": "M3 10.5 12 3l9 7.5M5 9.5V21h14V9.5M9 21v-6h6v6",
  "zap": "M13 2 4 14h7l-1 8 9-12h-7Z",
  "wrench": "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.7-3.7a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9Z",
  "car": "M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2M7 17m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M17 17m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  "bus": "M6 6v9a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V6a3 3 0 0 0-3-3H9a3 3 0 0 0-3 3ZM6 11h12M8 17v2M16 17v2M9 14h.01M15 14h.01",
  "plane": "M17.8 19.2 16 11l3.5-3.5C21 6 21 4 20 3c-1-1-3-1-4.5.5L12 7 3.8 5.2c-.5-.1-1 .1-1.3.5l-.4.5c-.2.4-.1.9.3 1.2L9 11l-4 4-2.5-.5-.9.9L5 18l2.6 3.4.9-.9L8 18l4-4 3.6 6.6c.3.4.8.5 1.2.3l.5-.4c.4-.3.6-.8.5-1.3Z",
  "fuel": "M4 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16M3 21h13M5 9h9M15 11h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 1 1 0 0 0 1-1V9l-3-3",
  "shopping-bag": "M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4ZM3 6h18M16 10a4 4 0 0 1-8 0",
  "laptop": "M4 5h16a1 1 0 0 1 1 1v10H3V6a1 1 0 0 1 1-1ZM2 19h20",
  "tv": "M4 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM16 3l-4 4-4-4",
  "shirt": "M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z",
  "smartphone": "M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM12 18h.01",
  "medical": "M12 5v14M5 12h14",
  "pill": "M10.5 20.5 20.5 10.5a4.95 4.95 0 0 0-7-7L3.5 13.5a4.95 4.95 0 0 0 7 7ZM8.5 8.5l7 7",
  "dumbbell": "M6.5 6.5h2v11h-2zM15.5 6.5h2v11h-2zM8.5 12h7M4 8.5v7M20 8.5v7",
  "flower": "M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.5-4 6.5S5 13 5 15a7 7 0 0 0 7 7zM12 22V12",
  "scissors": "M6 6m-3 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0M6 18m-3 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12",
  "book": "M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z",
  "graduation-cap": "M22 10 12 5 2 10l10 5 10-5ZM6 12v5c3 3 9 3 12 0v-5M22 10v6",
  "gamepad": "M6 11h4M8 9v4M15 12h.01M18 10h.01M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z",
  "film": "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7 4v16M17 4v16M2 12h20M2 8h5M2 16h5M17 8h5M17 16h5",
  "paw": "M12 13c-2.5 0-4.5 2-5 4-.4 1.5.7 3 2.3 3h5.4c1.6 0 2.7-1.5 2.3-3-.5-2-2.5-4-5-4ZM7.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM16.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM10.5 7.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM13.5 7.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
  "baby": "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM9 10h.01M15 10h.01M9.5 14a3.5 3.5 0 0 0 5 0M12 4c-1 0-1.8.8-1.5 1.8.3.8 1.2 1.2 2 1",
  "briefcase": "M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16M2 9h20v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z",
  "trending-up": "M22 7l-8.5 8.5-5-5L2 17M16 7h6v6",
  "coins": "M2 6h20v12H2zM12 12m-3 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0M6 12h.01M18 12h.01",
  "credit-card": "M3 5h18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2 10h20M6 15h4",
  "piggy-bank": "M19 10a7 7 0 0 0-13.5-2.5L3 8v4l2 1a7 7 0 0 0 3 4.5V20h3v-2h4v2h3v-3a6.5 6.5 0 0 0 2-4h1.5v-3ZM16 8.5h.01M10 6h3",
  "receipt": "M5 3v18l2.5-1.5L10 21l2.5-1.5L15 21l2.5-1.5L20 21V3l-2.5 1.5L15 3l-2.5 1.5L10 3 7.5 4.5ZM8 9h8M8 13h8M8 17h5",
  "heart": "M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z",
  "users": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  "shield": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
  "gift": "M20 12v10H4V12M2 7h20v5H2ZM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7ZM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7Z",
  "tag": "M12 2H4a2 2 0 0 0-2 2v8l9.5 9.5a2 2 0 0 0 2.8 0l6.2-6.2a2 2 0 0 0 0-2.8L12 2ZM7 7h.01",
  "dots": "M5 12h.01M12 12h.01M19 12h.01",
  "transfer": "M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4",
  "wallet": "M21 12V7H5a2 2 0 0 1 0-4h14v4M3 5v14a2 2 0 0 0 2 2h16v-5M18 12a2 2 0 0 0 0 4h4v-4Z",
  "file": "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M16 13H8M16 17H8M10 9H8",
  "send": "m22 2-7 20-4-9-9-4ZM22 2 11 13",
  "arrow-down-circle": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v8M8 12l4 4 4-4",
  "arrow-up-circle": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 16V8M8 12l4-4 4 4",
  "file-check": "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4M9 15l2 2 4-4",
  "circle": "M12 12m-9 0a9 9 0 1 0 18 0 9 9 0 1 0-18 0"
};

export interface IconCatalogEntry {
  name: IconName;
  label: string;
  group: string;
}

export const ICON_CATALOG: IconCatalogEntry[] = [
  { name: "utensils", label: "餐饮美食", group: "餐饮生活" },
  { name: "coffee", label: "咖啡茶饮", group: "餐饮生活" },
  { name: "apple", label: "水果生鲜", group: "餐饮生活" },
  { name: "home", label: "居家房租", group: "居家出行" },
  { name: "zap", label: "水电能源", group: "居家出行" },
  { name: "wrench", label: "维修装修", group: "居家出行" },
  { name: "car", label: "驾车打车", group: "居家出行" },
  { name: "bus", label: "公共交通", group: "居家出行" },
  { name: "plane", label: "机票差旅", group: "居家出行" },
  { name: "fuel", label: "加油停车", group: "居家出行" },
  { name: "shopping-bag", label: "日常购物", group: "数码购物" },
  { name: "laptop", label: "数码电脑", group: "数码购物" },
  { name: "tv", label: "家用电器", group: "数码购物" },
  { name: "shirt", label: "衣服饰品", group: "数码购物" },
  { name: "smartphone", label: "通讯手机", group: "数码购物" },
  { name: "medical", label: "医疗护理", group: "健康个护" },
  { name: "pill", label: "药品保健", group: "健康个护" },
  { name: "dumbbell", label: "运动健身", group: "健康个护" },
  { name: "flower", label: "美妆护肤", group: "健康个护" },
  { name: "scissors", label: "理发护理", group: "健康个护" },
  { name: "book", label: "学习书籍", group: "学习娱乐" },
  { name: "graduation-cap", label: "培训进修", group: "学习娱乐" },
  { name: "gamepad", label: "休闲游戏", group: "学习娱乐" },
  { name: "film", label: "电影演出", group: "学习娱乐" },
  { name: "paw", label: "宠物园艺", group: "学习娱乐" },
  { name: "baby", label: "育儿亲子", group: "学习娱乐" },
  { name: "briefcase", label: "工资职业", group: "金融人情" },
  { name: "trending-up", label: "投资理财", group: "金融人情" },
  { name: "coins", label: "现金收入", group: "金融人情" },
  { name: "credit-card", label: "银行卡/会员", group: "金融人情" },
  { name: "piggy-bank", label: "储蓄存款", group: "金融人情" },
  { name: "receipt", label: "报销票据", group: "金融人情" },
  { name: "heart", label: "人情关怀", group: "金融人情" },
  { name: "users", label: "家庭成员", group: "金融人情" },
  { name: "shield", label: "保险保障", group: "金融人情" },
  { name: "gift", label: "礼金红包", group: "金融人情" },
  { name: "tag", label: "通用标签", group: "金融人情" },
  { name: "dots", label: "其他杂项", group: "金融人情" }
];

export const ICON_COLOR_SWATCHES: string[] = [
  "#0284c7", "#2563eb", "#4f46e5", "#7c3aed",
  "#9333ea", "#db2777", "#e11d48", "#ea580c",
  "#d97706", "#ca8a04", "#65a30d", "#059669",
  "#0d9488", "#0891b2", "#475569", "#334155"
];

const TYPE_ICONS: Record<string, IconName> = {
  "转账": "transfer",
  "余额变更": "wallet",
  "债权变更": "file",
  "代付": "send",
  "借入": "arrow-down-circle",
  "借出": "arrow-up-circle",
  "还款": "file-check",
  "收债": "file-check"
};

const CATEGORY_ICONS: Array<[RegExp, IconName, string]> = [
  [/咖啡|奶茶|饮品/, "coffee", "#d97706"],
  [/水果|零食|营养|牛奶|蔬菜|菜/, "apple", "#65a30d"],
  [/食品|酒水|餐饮|吃喝|买菜|茶|外卖|早午晚餐/, "utensils", "#f59e0b"],
  [/APP|软件|培训|教育|辅导|知识付费/i, "graduation-cap", "#4f46e5"],
  [/学习|进修|书|文具|杂志/, "book", "#6366f1"],
  [/衣服|饰品|服饰|穿戴|鞋|帽|包|眼镜|化妆/, "shirt", "#6366f1"],
  [/送礼|礼金|红包/, "gift", "#e11d48"],
  [/人情|往来|慈善|请客|孝敬/, "heart", "#e11d48"],
  [/宠物|园艺/, "paw", "#059669"],
  [/玩具|育儿|宝宝|孩子/, "baby", "#ea580c"],
  [/家庭支出|家人|亲耐/, "users", "#ea580c"],
  [/水电|煤气|电费|取暖/, "zap", "#0284c7"],
  [/装修|维修/, "wrench", "#0284c7"],
  [/居家|物业|家庭|房租|家居|日用|买房/, "home", "#0284c7"],
  [/药品|体检|保健品/, "pill", "#059669"],
  [/医疗|护理|医院|挂号|诊疗|器材/, "medical", "#059669"],
  [/机票|旅游|度假|旅店/, "plane", "#0d9488"],
  [/公交|地铁|火车/, "bus", "#0d9488"],
  [/行车|交通|加油|停车|出行|打车|租车|驾车/, "car", "#0d9488"],
  [/通讯|交流|话费|手机费|宽带|流量|上网|邮寄/, "smartphone", "#2563eb"],
  [/电影/, "film", "#4f46e5"],
  [/运动|健身/, "dumbbell", "#059669"],
  [/娱乐|休闲|游戏|摄影|聚会|会员费/, "gamepad", "#4f46e5"],
  [/Electronics|数码|电脑/i, "laptop", "#7c3aed"],
  [/家电|电器/, "tv", "#7c3aed"],
  [/shopping|购物|网购|电商/i, "shopping-bag", "#7c3aed"],
  [/保险/, "shield", "#0891b2"],
  [/理发/, "scissors", "#d97706"],
  [/美容|美发|护肤|保健|美保/, "flower", "#d97706"],
  [/报销/, "receipt", "#ea580c"],
  [/工资|职业|薪水|薪酬|奖金|补助/, "briefcase", "#ea580c"],
  [/投资|理财|收益|基金|股票|利息|分红/, "trending-up", "#ca8a04"],
  [/收入|兼职|杂项收入|卖二手|经营/, "coins", "#d97706"],
  [/其他|杂项|杂费/, "dots", "#475569"]
];

const CURATED_COLORS = [
  "#0284c7", "#059669", "#d97706", "#4f46e5", "#0d9488",
  "#0891b2", "#ea580c", "#475569", "#e11d48", "#65a30d"
];

let customCategoryIcons: Record<string, CategoryIconConfig> = {};

function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

export function isValidIconName(name: string): name is IconName {
  return Object.prototype.hasOwnProperty.call(PATHS, name);
}

export function categoryIconKey(scope: "expense" | "income", category: string, subcategory = ""): string {
  return subcategory ? `${scope}:${category}:${subcategory}` : `${scope}:${category}`;
}

export function setCustomCategoryIcons(map?: Record<string, CategoryIconConfig>): void {
  if (!map || typeof map !== "object") {
    customCategoryIcons = {};
    return;
  }
  const next: Record<string, CategoryIconConfig> = {};
  for (const [k, v] of Object.entries(map)) {
    if (v && isValidIconName(v.icon) && isHexColor(v.color)) {
      next[k] = { icon: v.icon, color: v.color };
    }
  }
  customCategoryIcons = next;
}

export function getCustomCategoryIcon(
  scope: "expense" | "income",
  category: string,
  subcategory = ""
): { icon: IconName; color: string } | null {
  if (!category) return null;
  const entry = customCategoryIcons[categoryIconKey(scope, category, subcategory)];
  if (!entry || !isValidIconName(entry.icon) || !isHexColor(entry.color)) return null;
  return { icon: entry.icon, color: entry.color };
}

function hashStr(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** 跳过自定义覆盖，返回内置推荐图标与颜色（用于恢复默认与继承预览） */
export function defaultIconForCategory(category: string, subcategory = "", type = "支出"): { icon: IconName; color: string } {
  const typeIcon = TYPE_ICONS[type];
  if (typeIcon) {
    const typeColor = type === "转账" ? "#64748b" : type === "余额变更" || type === "债权变更" ? "#6366f1" : "#0ea5e9";
    return { icon: typeIcon, color: typeColor };
  }
  const text = `${subcategory} ${category}`;
  for (const [pattern, icon, color] of CATEGORY_ICONS) {
    if (pattern.test(text)) return { icon, color };
  }
  const fallbackColor = CURATED_COLORS[hashStr(category || type) % CURATED_COLORS.length] ?? "#64748b";
  return { icon: "circle", color: fallbackColor };
}

export function iconNameForCategory(category: string, subcategory = "", type = "支出"): { icon: IconName; color: string } {
  const typeIcon = TYPE_ICONS[type];
  if (typeIcon) {
    return defaultIconForCategory(category, subcategory, type);
  }
  const scope: "expense" | "income" = type === "收入" ? "income" : "expense";
  if (subcategory) {
    const subCustom = getCustomCategoryIcon(scope, category, subcategory);
    if (subCustom) return subCustom;
  }
  if (category) {
    const catCustom = getCustomCategoryIcon(scope, category);
    if (catCustom) return catCustom;
  }
  return defaultIconForCategory(category, subcategory, type);
}

export function iconNameOf(item: Transaction): IconName {
  return iconNameForCategory(item.category ?? "", item.subcategory ?? "", item.type).icon;
}

export function categoryColor(item: Transaction): string {
  return iconNameForCategory(item.category ?? "", item.subcategory ?? "", item.type).color;
}

/** 创建 18×18 白色线性图标（现代极简风格） */
export function categoryIcon(item: Transaction): SVGSVGElement {
  return svgIcon(iconNameOf(item));
}

export function svgIcon(name: IconName, size = 18): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.style.display = "block";
  svg.style.flexShrink = "0";
  svg.style.overflow = "visible";
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name] ?? PATHS.circle);
  svg.append(path);
  return svg;
}
