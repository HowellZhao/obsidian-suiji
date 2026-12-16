// mock-obsidian.mjs — 全量 Obsidian API stub（供冒烟测试）
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";

export const VAULT_ROOT = process.env.SUIJI_VAULT || "";
export const DATA_JSON = path.join(VAULT_ROOT, ".obsidian", "plugins", "suiji", "data.json");
export const DATA_COPY = path.join(process.env.TEMP || "/tmp", "suiji-smoke-data.json");

function vaultPath(p) { return path.join(VAULT_ROOT, ...String(p).split("/")); }

export const vault = {
  adapter: {
    async exists(p) { return existsSync(vaultPath(p)); },
    async read(p) { return readFileSync(vaultPath(p), "utf-8"); },
    async write(p, content) {
      const full = vaultPath(p);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content, "utf-8");
    },
    async mkdir(p) {
      const full = vaultPath(p);
      if (!existsSync(full)) mkdirSync(full, { recursive: true });
    },
    async list(p) {
      const full = vaultPath(p);
      if (!existsSync(full)) return { files: [], folders: [] };
      const files = [];
      const folders = [];
      for (const name of readdirSync(full)) {
        const sub = path.join(full, name);
        const rel = `${String(p).replace(/\/$/, "")}/${name}`;
        if (statSync(sub).isDirectory()) folders.push(rel);
        else files.push(rel);
      }
      return { files, folders };
    },
    async remove(p) {
      const full = vaultPath(p);
      if (existsSync(full)) unlinkSync(full);
    }
  },
  async adapterRead(p) { return readFileSync(vaultPath(p), "utf-8"); },
  getAbstractFileByPath(p) {
    const full = vaultPath(p);
    if (existsSync(full) && statSync(full).isFile()) {
      const f = new TFile();
      f.path = String(p);
      f.name = path.basename(String(p));
      f.basename = path.basename(String(p)).replace(/\.[^.]+$/, "");
      f.extension = path.extname(String(p)).slice(1);
      f.parent = null;
      f.stat = { mtime: 0 };
      return f;
    }
    return null;
  },
  async cachedRead(file) { return readFileSync(vaultPath(file.path), "utf-8"); },
  async read(file) { return readFileSync(vaultPath(file.path), "utf-8"); },
  async readBinary(file) {
    const buf = readFileSync(vaultPath(file.path));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  },
  async createFolder(p) { const full = vaultPath(p); if (!existsSync(full)) mkdirSync(full, { recursive: true }); },
  async create(p, content) { const full = vaultPath(p); mkdirSync(path.dirname(full), { recursive: true }); writeFileSync(full, content, "utf-8"); },
  async modify(file, content) { writeFileSync(vaultPath(file.path), content, "utf-8"); },
  async append(file, content) { writeFileSync(vaultPath(file.path), content, "utf-8"); },
  getResourcePath(file) { return `app://obsidian/${file.path}`; },
  getMarkdownFiles: async () => [],
  on() {},
  off() {}
};

export const app = {
  vault,
  workspace: {
    getLeavesOfType: () => [],
    revealLeaf: () => null,
    getLeaf: () => ({ openFile: async () => {} }),
    onLayoutReady: (cb) => cb(),
    on() {}
  },
  fileManager: { processFrontMatter: () => {} },
  metadataCache: { on() {}, getFileCache: () => null }
};

export class Notice {
  constructor(message, timeout) {
    this.messageEl = document.createElement("div");
    console.log("[Notice]", String(message).slice(0, 160));
  }
  setMessage() {}
  hide() {}
}
export class TFile { constructor() { this.path = ""; this.name = ""; this.basename = ""; this.extension = ""; this.parent = null; this.stat = { mtime: 0 }; } }
export class TFolder { constructor() { this.path = ""; this.name = ""; } }
export class TAbstractFile {}
export class ItemView {
  constructor(leaf) {
    this.leaf = leaf; this.app = leaf?.app ?? app;
    this.containerEl = document.createElement("div");
    this.contentEl = document.createElement("div");
    this.containerEl.appendChild(this.contentEl);
  }
  getViewType() { return ""; }
  getDisplayText() { return ""; }
  getIcon() { return ""; }
  async onOpen() {}
  async onClose() {}
  registerEvent() {}
}
export const openedModals = [];
export function clearOpenedModals() { openedModals.length = 0; }
export class Modal {
  constructor(app2) {
    this.app = app2;
    this.modalEl = document.createElement("div");
    this.contentEl = document.createElement("div");
    this.titleEl = document.createElement("div");
  }
  setTitle(t) { this.titleEl.textContent = String(t ?? ""); }
  open() { openedModals.push(this); this.onOpen?.(); }
  close() { this.onClose?.(); }
  onOpen() {}
  onClose() {}
}
export const registeredViews = new Map();
export const commands = [];
export class Plugin {
  constructor(app2, manifest) { this.app = app2; this.manifest = manifest; this._data = null; }
  registerView(type, factory) { registeredViews.set(type, factory); }
  addCommand(cmd) { commands.push(cmd); }
  addRibbonIcon() { return document.createElement("div"); }
  addSettingTab() {}
  addStatusBarItem() { return document.createElement("div"); }
  registerEvent() {}
  registerInterval() { return 0; }
  registerDomEvent() {}
  registerMarkdownCodeBlockProcessor() {}
  registerMarkdownPostProcessor() {}
  registerHoverLinkSource() {}
  registerEditorExtension() {}
  registerEditorSuggest() {}
  registerObsidianProtocolHandler() {}
  addChild() {}
  removeChild() {}
  async loadData() {
    if (this._data !== null) return this._data;
    try { this._data = JSON.parse(readFileSync(DATA_COPY, "utf-8")); } catch { this._data = null; }
    return this._data;
  }
  async saveData(data) { writeFileSync(DATA_COPY, JSON.stringify(data, null, 2), "utf-8"); }
}
export class Setting {
  constructor(container) { this.container = container; }
  setName() { return this; }
  setDesc() { return this; }
  setHeading() { return this; }
  addText() { return new TextComponentMock(); }
  addTextArea() { return new TextComponentMock(); }
  addToggle() { return new ToggleComponentMock(); }
  addDropdown() { return new DropdownComponentMock(); }
  addButton() { return new ButtonComponentMock(); }
  addSlider() { return new SliderComponentMock(); }
  addExtraButton() { return new ExtraButtonMock(); }
  then() {}
}
class TextComponentMock { setPlaceholder() { return this; } setValue() { return this; } onChange() { return this; } inputEl = document.createElement("input"); }
class ToggleComponentMock { setValue() { return this; } onChange() { return this; } }
class DropdownComponentMock { addOption() { return this; } setValue() { return this; } onChange() { return this; } }
class ButtonComponentMock { setButtonText() { return this; } setCta() { return this; } onClick() { return this; } }
class SliderComponentMock { setLimits() { return this; } setValue() { return this; } setDynamicTooltip() { return this; } onChange() { return this; } }
class ExtraButtonMock { setIcon() { return this; } setTooltip() { return this; } onClick() { return this; } }
export const Platform = { isMobile: false, isDesktop: true, isMacOS: false, isWin: true, isLinux: false, isAndroidApp: false, isIosApp: false };
export function normalizePath(p) { return String(p); }
export function requestUrl() { return { json: async () => ({}), text: async () => "", status: 200 }; }
export function moment() { return { format: () => "", toISOString: () => "", add: () => ({}) }; }
export function getIcon() { return null; }
export function setIcon() {}
export function getAllTags() { return null; }
export const MarkdownView = class {};
export const MarkdownRenderChild = class { constructor(container) { this.containerEl = container; } };
export const PluginSettingTab = class { constructor(app2, plugin) { this.app = app2; this.plugin = plugin; } display() {} hide() {} };
export const debounce = (fn, ms) => { let t; const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); }; wrapped.cancel = () => clearTimeout(t); return wrapped; };
export function loadPdfJs() {}
export const Component = class { register() {} };
export class WorkspaceLeaf {
  constructor() { this.app = app; this.view = null; }
  getViewState() { return {}; }
  setViewState() {}
  open() {}
}
export class Menu {
  addItem(cb) { cb?.({ setTitle() { return this; }, setIcon() { return this; }, onClick() { return this; } }); return this; }
  addSeparator() { return this; }
  showAtPosition() {}
  showAtMouseEvent() {}
}
export class TextComponent extends TextComponentMock {}
export class DropdownComponent extends DropdownComponentMock {}
export class ToggleComponent extends ToggleComponentMock {}
export class ButtonComponent extends ButtonComponentMock {}
export class SliderComponent extends SliderComponentMock {}
export class TextAreaComponent extends TextComponentMock {}
export class ExtraButtonComponent extends ExtraButtonMock {}
export const KEYMAP = {};
export const MarkdownRenderer = { render: async () => {} };
export const htmlToMarkdown = (x) => x;
export const prepareFuzzySearch = () => ({ suggest: () => {} });
export const stripHeadingForLink = (x) => x;
export function resolveSubpath() { return null; }
export function getAllFoldersInVault() { return []; }
export function getBlobArrayBuffer() { return new ArrayBuffer(0); }
export function arrayBufferToBase64() { return ""; }
export function base64ToArrayBuffer() { return new ArrayBuffer(0); }
export default {};
