// 脱机单元测试：完全不依赖外部 Vault，覆盖 CSV 引号空格、自定义起止日、外币/转账核算、inbox 并发防丢、数字分组
import test, { after } from "node:test";
import assert from "node:assert/strict";
import esbuild from "esbuild";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const manifest = JSON.parse(readFileSync(path.resolve("manifest.json"), "utf-8"));
const TMP_BIN = path.resolve(".tmp-unit-bin");
mkdirSync(TMP_BIN, { recursive: true });
const utilsBundle = path.join(TMP_BIN, "utils.mjs");
const engineBundle = path.join(TMP_BIN, "engine.mjs");
const aiBundle = path.join(TMP_BIN, "ai-bridge.mjs");
const uiBundle = path.join(TMP_BIN, "ui-kit.mjs");
const typesBundle = path.join(TMP_BIN, "types.mjs");
const financeBundle = path.join(TMP_BIN, "finance.mjs");
const storeBundle = path.join(TMP_BIN, "transaction-store.mjs");
const iconsBundle = path.join(TMP_BIN, "icons.mjs");
const mockObsidianBundle = path.resolve("./tests/mock-obsidian.mjs");

for (const [entry, outfile] of [
  ["src/utils.ts", utilsBundle],
  ["src/engine.ts", engineBundle],
  ["src/ai-bridge.ts", aiBundle],
  ["src/ui-kit.ts", uiBundle],
  ["src/types.ts", typesBundle],
  ["src/finance.ts", financeBundle],
  ["src/icons.ts", iconsBundle]
]) {
  esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    alias: { obsidian: mockObsidianBundle },
    define: { __PLUGIN_VERSION__: JSON.stringify(manifest.version) },
    outfile
  });
}

esbuild.buildSync({
  stdin: {
    contents: `export * from "./src/transaction-store.ts";\nexport { TFile } from "./tests/mock-obsidian.mjs";`,
    resolveDir: process.cwd(),
    loader: "ts"
  },
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
  alias: { obsidian: mockObsidianBundle },
  define: { __PLUGIN_VERSION__: JSON.stringify(manifest.version) },
  outfile: storeBundle
});

const { parseCsv, escapeCsv, decodeCsvBytes, PLUGIN_VERSION } = await import(pathToFileURL(utilsBundle).href);
const { LedgerEngine } = await import(pathToFileURL(engineBundle).href);
const { processInbox } = await import(pathToFileURL(aiBundle).href);
const { fmtMoney, setMoneyGrouping, unbindDropdownGlobalListeners } = await import(pathToFileURL(uiBundle).href);
const { DEFAULT_SETTINGS } = await import(pathToFileURL(typesBundle).href);
const { transactionLink } = await import(pathToFileURL(financeBundle).href);
const { TransactionStore, SUiji_COLUMNS, mergeLegacyTitleAndNote, TFile } = await import(pathToFileURL(storeBundle).href);
const { iconNameForCategory, setCustomCategoryIcons, categoryIconKey, defaultIconForCategory, ICON_CATALOG } = await import(pathToFileURL(iconsBundle).href);

after(() => {
  rmSync(TMP_BIN, { recursive: true, force: true });
});

test("parseCsv 保留双引号单元格首尾空格并裁剪未加引号单元格", () => {
  const csv = [
    "a, b ,c",
    '  plain  ,"  leading-trailing  ","line1\n  line2  "',
    'x,"with ""quotes"" and space ",y'
  ].join("\n");
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], ["a", "b", "c"]);
  assert.deepEqual(rows[1], ["plain", "  leading-trailing  ", "line1\n  line2  "]);
  assert.deepEqual(rows[2], ["x", 'with "quotes" and space ', "y"]);
  const serialized = `${escapeCsv("  keep  ")},${escapeCsv("trimmed")}`;
  assert.deepEqual(parseCsv(serialized)[0], ["  keep  ", "trimmed"]);
});

test("LedgerEngine 支持自定义 monthStartDay 预算周期与跨币种汇率核算", () => {
  const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  settings.monthStartDay = 10;
  settings.finance.baseCurrency = "CNY";
  settings.finance.rates = { SAR: { rate: 1.8, date: "2026-12-01", source: "manual" } };
  settings.accounts = [
    { name: "SAB", initialBalance: 1000, code: "1", currency: "SAR", group: "金融账户" },
    { name: "招行", initialBalance: 0, code: "2", currency: "CNY", group: "金融账户" }
  ];
  settings.transferIns = { t1: 1850 };

  const txns = [
    {
      id: "e1", date: "2026-12-09", time: "10:00", type: "支出", necessity: "必需",
      category: "餐饮", subcategory: "午餐", member: "", store: "", project: "",
      account: "招行", targetAccount: "", title: "周期边界前",
      amount: 50, expression: "", currency: "CNY", rate: 1, baseAmount: 50,
      note: "", tags: [], attachments: [], customValues: {}
    },
    {
      id: "e2", date: "2026-12-10", time: "12:00", type: "支出", necessity: "必需",
      category: "餐饮", subcategory: "晚餐", member: "", store: "", project: "",
      account: "SAB", targetAccount: "", title: "外币支出",
      amount: 185, expression: "", currency: "SAR", rate: 1.85, baseAmount: 185,
      note: "", tags: [], attachments: [], customValues: {},
      finance: { currency: "SAR", baseCurrency: "CNY", nativeAmount: 100, rate: 1.85, rateDate: "2026-12-10", rateSource: "manual" }
    },
    {
      id: "t1", date: "2026-12-10", time: "15:00", type: "转账", necessity: "非必需",
      category: "", subcategory: "", member: "", store: "", project: "",
      account: "SAB", targetAccount: "招行", title: "跨境转账",
      amount: 1800, expression: "", currency: "SAR", rate: 1.8, baseAmount: 1800,
      note: "", tags: [], attachments: [], customValues: {},
      finance: { currency: "SAR", baseCurrency: "CNY", nativeAmount: 1000, nativeAmountIn: 1850, rate: 1.8, rateDate: "2026-12-10", rateSource: "manual" }
    }
  ];

  const engine = new LedgerEngine(txns, settings);
  assert.deepEqual(engine.cycleRangeForMonth("2026-12"), ["2026-12-10", "2027-01-09"]);
  assert.deepEqual(engine.periodRange("this-month", "2026-12-05"), ["2026-11-10", "2026-12-05"]);

  const assets = engine.assetSummary("2026-12-10");
  // SAB 原币: 1000 - 100 - 1000 = -100 SAR (*1.8 = -180 CNY); 招行: 0 - 50 + 1850 = 1800 CNY; 总计 1620
  assert.equal(assets.accounts.get("SAB")?.native, -100);
  assert.equal(assets.accounts.get("招行")?.native, 1800);
  assert.equal(assets.netWorth, 1620);
});

test("processInbox 在写盘并发追加时不丢失新行", async () => {
  const files = new Map([
    ["记账/主账本/inbox.jsonl", '{"date":"2026-12-10","type":"支出","account":"默认账户","amount":25,"category":"餐饮","note":"第一笔"}\n']
  ]);
  const adapter = {
    exists: async (p) => files.has(p),
    read: async (p) => files.get(p) ?? "",
    write: async (p, content) => { files.set(p, content); },
    mkdir: async () => {}
  };
  const fakeApp = { vault: { adapter } };
  const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  let createdCount = 0;
  const fakeStore = {
    folder: "记账/主账本",
    accountCurrency: () => "CNY",
    rateOf: () => 1,
    typeEffect: () => "negative",
    createMany: async (drafts) => {
      createdCount = drafts.length;
      // 模拟写 records.csv 窗口期内，外部 AI Agent 追加第二笔到 inbox.jsonl
      const cur = files.get("记账/主账本/inbox.jsonl") ?? "";
      files.set("记账/主账本/inbox.jsonl", `${cur}{"date":"2026-12-10","type":"支出","account":"默认账户","amount":88,"category":"餐饮","note":"并发第二笔"}\n`);
    }
  };

  const res = await processInbox(fakeStore, settings, fakeApp);
  assert.equal(res.ingested, 1);
  assert.equal(createdCount, 1);
  const leftover = files.get("记账/主账本/inbox.jsonl") ?? "";
  assert.match(leftover, /并发第二笔/);
  assert.doesNotMatch(leftover, /第一笔/);
});

test("fmtMoney 遵循全局 numberGrouping 配置且版本号单一来源同步 manifest.json", () => {
  assert.equal(PLUGIN_VERSION, manifest.version);
  assert.equal(PLUGIN_VERSION, "3.9.0");
  setMoneyGrouping("thousand");
  assert.equal(fmtMoney(123456.78), "123,456.78");
  setMoneyGrouping("wan");
  assert.equal(fmtMoney(123456.78), "12,3456.78");
  setMoneyGrouping("none");
  assert.equal(fmtMoney(123456.78), "123456.78");
  setMoneyGrouping("thousand");
});

test("decodeCsvBytes 自动识别 UTF-8 BOM / UTF-8 / Excel GBK(GB18030) 并修复图标越界路径", () => {
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("账目ID,交易类型", "utf8")]).buffer;
  assert.deepEqual(decodeCsvBytes(utf8Bom), { text: "账目ID,交易类型", encoding: "utf-8", needsUtf8Heal: false });

  const plainUtf8 = Buffer.from("账目ID,交易类型", "utf8");
  assert.deepEqual(
    decodeCsvBytes(plainUtf8.buffer.slice(plainUtf8.byteOffset, plainUtf8.byteOffset + plainUtf8.byteLength)),
    { text: "账目ID,交易类型", encoding: "utf-8", needsUtf8Heal: false }
  );

  // 实测 Excel 另存为 GBK 头部字节：账目ID,交易类型,日期,时刻
  const gbkBytes = new Uint8Array([
    0xd5, 0xcb, 0xc4, 0xbf, 0x49, 0x44, 0x2c,
    0xbd, 0xbb, 0xd2, 0xd7, 0xc0, 0xe0, 0xd0, 0xcd, 0x2c,
    0xc8, 0xd5, 0xc6, 0xda, 0x2c,
    0xca, 0xb1, 0xbf, 0xcc
  ]).buffer;
  assert.deepEqual(decodeCsvBytes(gbkBytes), { text: "账目ID,交易类型,日期,时刻", encoding: "gb18030", needsUtf8Heal: true });

  const iconsSrc = readFileSync(path.resolve("src/icons.ts"), "utf-8");
  assert.doesNotMatch(iconsSrc, /M9 7a4 4 0 1 0 0-8/);
  assert.match(iconsSrc, /M9 3a4 4 0 1 0 0 8/);
});

test("transactionLink 使用 obsidian://suiji 协议且 unbindDropdownGlobalListeners 安全可重入", () => {
  assert.equal(transactionLink("Howell", "id-1"), "obsidian://suiji?vault=Howell&id=id-1");
  assert.doesNotThrow(() => {
    unbindDropdownGlobalListeners();
    unbindDropdownGlobalListeners();
  });
});

test("18列 CSV 无损合并“内容”与“备注”并拒绝输出占位符'无'", () => {
  assert.equal(SUiji_COLUMNS.length, 18);
  assert.equal(SUiji_COLUMNS.includes("内容"), false);
  assert.equal(SUiji_COLUMNS[15], "备注");

  assert.equal(mergeLegacyTitleAndNote("维生素B", "维生素B", { type: "支出", category: "医疗护理", subcategory: "药品费" }), "维生素B");
  assert.equal(mergeLegacyTitleAndNote("药品费", "无", { type: "支出", category: "医疗护理", subcategory: "药品费" }), "");
  assert.equal(mergeLegacyTitleAndNote("自定义标题", "无", { type: "支出", category: "医疗护理", subcategory: "药品费" }), "自定义标题");
  assert.equal(
    mergeLegacyTitleAndNote("亲情卡自动扣款", "花呗付款，交易对象示例商家", { type: "支出", category: "家庭支出", subcategory: "亲耐滴" }),
    "亲情卡自动扣款｜花呗付款，交易对象示例商家"
  );

  const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const store = new TransactionStore({}, () => settings);
  const tx = store.normalizeDraft({
    date: "2026-12-15", time: "10:00", type: "支出", necessity: "必需",
    category: "食品酒水", subcategory: "午餐", member: "", store: "", project: "",
    account: "默认账户", targetAccount: "", title: "", amount: 35, expression: "",
    note: "", tags: [], attachments: [], customValues: {}
  });
  assert.equal(tx.note, "");
  assert.equal(tx.title, "午餐");
  const row = store.transactionToRow(tx);
  assert.equal(row.length, 18);
  assert.equal(row[15], "");
});

test("自定义分类图标与配色支持二级继承一级、二级独立覆盖与收支隔离", () => {
  setCustomCategoryIcons({
    [categoryIconKey("expense", "餐饮")]: { icon: "coffee", color: "#ea580c" },
    [categoryIconKey("expense", "餐饮", "水果")]: { icon: "apple", color: "#65a30d" },
    [categoryIconKey("income", "餐饮")]: { icon: "coins", color: "#0284c7" },
    "expense:损坏": { icon: "not-a-real-icon", color: "red" }
  });

  // 一级命中
  assert.deepEqual(iconNameForCategory("餐饮", "", "支出"), { icon: "coffee", color: "#ea580c" });
  // 二级未覆盖时继承一级自定义
  assert.deepEqual(iconNameForCategory("餐饮", "早午晚餐", "支出"), { icon: "coffee", color: "#ea580c" });
  // 二级独立覆盖优先级最高
  assert.deepEqual(iconNameForCategory("餐饮", "水果", "支出"), { icon: "apple", color: "#65a30d" });
  // 同名收入分类隔离
  assert.deepEqual(iconNameForCategory("餐饮", "", "收入"), { icon: "coins", color: "#0284c7" });
  // 非法配置安全回退默认推荐
  const fallback = iconNameForCategory("损坏", "", "支出");
  assert.deepEqual(fallback, defaultIconForCategory("损坏", "", "支出"));
  assert.ok(ICON_CATALOG.length >= 35);
  setCustomCategoryIcons({});
});

test("全局重命名分类/二级/成员/商家/项目精确作用域改写且自动备份", async () => {
  const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  settings.ledgerFolder = "ledger";
  const files = new Map();
  const mockApp = {
    vault: {
      adapter: {
        exists: async (p) => files.has(p),
        mkdir: async () => {},
        read: async (p) => files.get(p) ?? "",
        write: async (p, content) => { files.set(p, content); }
      },
      getAbstractFileByPath: (p) => {
        if (!files.has(p)) return null;
        const f = new TFile();
        f.path = p;
        return f;
      },
      createFolder: async () => {},
      cachedRead: async (f) => files.get(f.path) ?? "",
      read: async (f) => files.get(f.path) ?? "",
      readBinary: async (f) => {
        const buf = Buffer.from(files.get(f.path) ?? "", "utf-8");
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
      modify: async (f, content) => { files.set(f.path, content); },
      create: async (p, content) => {
        files.set(p, content);
        const f = new TFile();
        f.path = p;
        return f;
      }
    }
  };

  const store = new TransactionStore(mockApp, () => settings);
  await store.createMany([
    {
      date: "2026-12-01", time: "10:00", type: "支出", necessity: "必需",
      category: "食品酒水", subcategory: "营养品", member: "张三", store: "京东", project: "出差项目",
      account: "默认账户", targetAccount: "", title: "蛋白粉", amount: 100, expression: "",
      note: "", tags: [], attachments: [], customValues: {}
    },
    {
      date: "2026-12-02", time: "11:00", type: "收入", necessity: "必需",
      category: "食品酒水", subcategory: "营养品", member: "家人", store: "淘宝", project: "家庭预算",
      account: "默认账户", targetAccount: "", title: "同名收入测试", amount: 50, expression: "",
      note: "", tags: [], attachments: [], customValues: {}
    }
  ]);

  // 仅重命名支出作用域下的 "食品酒水" -> "日常饮食"，收入同名不受影响
  assert.equal(await store.renameCategoryGlobally("食品酒水", "日常饮食", "expense"), 1);
  assert.equal(await store.renameSubcategoryGlobally("expense", "日常饮食", "营养品", "营养保健"), 1);
  assert.equal(await store.renameMemberGlobally("张三", "本人"), 1);
  assert.equal(await store.renameStoreGlobally("京东", "JD.com"), 1);
  assert.equal(await store.renameProjectGlobally("出差项目", "工作项目"), 1);

  const all = await store.list();
  const exp = all.find((x) => x.type === "支出");
  const inc = all.find((x) => x.type === "收入");
  assert.equal(exp.category, "日常饮食");
  assert.equal(exp.subcategory, "营养保健");
  assert.equal(exp.member, "本人");
  assert.equal(exp.store, "JD.com");
  assert.equal(exp.project, "工作项目");

  assert.equal(inc.category, "食品酒水");
  assert.equal(inc.subcategory, "营养品");
  assert.equal(inc.member, "家人");
  assert.equal(Array.from(files.keys()).some((k) => k.includes("/.backups/records-")), true);
});
