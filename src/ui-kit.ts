// Suiji UI 组件库：现代极简金融风配色、格式化、交互组件
import { App, Modal, Notice, setIcon } from "obsidian";
import type { NumberGrouping } from "./types";

export interface ConfirmModalOptions {
  title?: string;
  detail?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onCancel?: () => void;
}

/** 确认对话框（支持变更对比与影响笔数提示） */
export class ConfirmModal extends Modal {
  private confirmed = false;

  constructor(
    app: App,
    private readonly message: string,
    private readonly onConfirm: () => void | Promise<void>,
    private readonly options: ConfirmModalOptions = {}
  ) {
    super(app);
  }

  onOpen(): void {
    this.confirmed = false;
    this.modalEl.addClass("bookkeeping-modal");
    const container = this.contentEl.createDiv({ cls: "suiji-confirm" });
    container.createDiv({ cls: "suiji-confirm-title", text: this.options.title ?? "请确认操作" });
    container.createDiv({ cls: "suiji-confirm-message", text: this.message });
    if (this.options.detail) {
      container.createDiv({ cls: "suiji-confirm-detail", text: this.options.detail });
    }
    const actions = container.createDiv({ cls: "suiji-confirm-actions" });
    actions.createEl("button", { text: this.options.cancelText ?? "取消" }).addEventListener("click", () => this.close());
    const confirmCls = this.options.danger === false ? "mod-cta" : "mod-warning";
    actions.createEl("button", { cls: confirmCls, text: this.options.confirmText ?? "确认" }).addEventListener("click", () => {
      this.confirmed = true;
      this.close();
      void Promise.resolve(this.onConfirm());
    });
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.confirmed) {
      this.options.onCancel?.();
    }
  }
}

export const SUIJI_PALETTE = [
  "#4f46e5", "#0d9488", "#d97706", "#0284c7", "#059669", "#ea580c",
  "#6366f1", "#0891b2", "#65a30d", "#e11d48", "#8b5cf6", "#64748b"
];

export function paletteColor(index: number): string {
  return SUIJI_PALETTE[((index % SUIJI_PALETTE.length) + SUIJI_PALETTE.length) % SUIJI_PALETTE.length] ?? "#64748b";
}

let activeNumberGrouping: NumberGrouping = "thousand";

/** 全局设置金额分组模式（千/万/不分组） */
export function setMoneyGrouping(grouping: NumberGrouping): void {
  activeNumberGrouping = grouping === "wan" || grouping === "none" ? grouping : "thousand";
}

/** 按全局数字分组配置格式化金额（两位小数） */
export function fmtMoney(value: number, grouping: NumberGrouping = activeNumberGrouping): string {
  const negative = value < 0;
  const text = Math.abs(value).toFixed(2);
  const [intPart = "0", decPart = "00"] = text.split(".");
  const size = grouping === "thousand" ? 3 : grouping === "wan" ? 4 : 0;
  const grouped = size ? intPart.replace(new RegExp(`\\B(?=(\\d{${size}})+(?!\\d))`, "g"), ",") : intPart;
  return `${negative ? "-" : ""}${grouped}.${decPart}`;
}

/** 支持隐私脱敏的金额格式化 */
export function fmtMoneyMasked(value: number, masked = false, prefix = ""): string {
  if (masked) return `${prefix}****`;
  return `${prefix}${fmtMoney(value)}`;
}

/** 紧凑中文金额刻度（图表坐标轴用） */
export function fmtCompactCN(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 100000000) return `${sign}${(abs / 100000000).toFixed(1)}亿`;
  if (abs >= 10000) return `${sign}${(abs / 10000).toFixed(abs >= 100000 ? 0 : 1)}万`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${abs.toFixed(0)}`;
}

/** 支持任意币种符号的金额展示 */
export function currencySymbol(code: string): string {
  const map: Record<string, string> = {
    CNY: "¥", USD: "$", EUR: "€", GBP: "£", JPY: "¥", HKD: "HK$",
    SAR: "SAR ", AED: "AED ", MMK: "MMK ", PKR: "PKR ", SGD: "S$", AUD: "A$", CAD: "C$", QAR: "QAR "
  };
  return map[code] ?? `${code} `;
}

export function weekdayZh(date: string): string {
  const day = new Date(`${date}T00:00:00`).getDay();
  return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][day] ?? "";
}

/** 类型徽标文字 */
export function typeBadge(type: string): { text: string; cls: string } {
  const map: Record<string, { text: string; cls: string }> = {
    "支出": { text: "支", cls: "badge-negative" },
    "代付": { text: "代", cls: "badge-negative" },
    "借出": { text: "借", cls: "badge-negative" },
    "还款": { text: "还", cls: "badge-negative" },
    "收入": { text: "收", cls: "badge-positive" },
    "借入": { text: "借", cls: "badge-positive" },
    "收债": { text: "收", cls: "badge-positive" },
    "转账": { text: "转", cls: "badge-neutral" },
    "余额变更": { text: "余", cls: "badge-neutral" },
    "债权变更": { text: "债", cls: "badge-neutral" }
  };
  return map[type] ?? { text: type.slice(0, 1), cls: "badge-neutral" };
}

/** 带撤销按钮的 Notice */
export function showUndoNotice(message: string, onUndo: () => Promise<void> | void, duration = 7000): void {
  const frag = document.createDocumentFragment();
  const wrap = document.createElement("div");
  wrap.className = "suiji-undo-notice";
  const text = document.createElement("span");
  text.textContent = message;
  const btn = document.createElement("button");
  btn.textContent = "撤销";
  btn.className = "suiji-undo-btn";
  wrap.appendChild(text);
  wrap.appendChild(btn);
  frag.appendChild(wrap);
  const notice = new Notice(frag, duration);
  btn.addEventListener("click", () => {
    notice.hide();
    void onUndo();
  });
}

/** 高亮关键字片段 */
export function appendHighlightedText(parent: HTMLElement, text: string, keyword: string): void {
  const q = keyword.trim();
  if (!q) {
    parent.appendText(text);
    return;
  }
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(qLower, pos);
    if (idx < 0) {
      parent.appendText(text.slice(pos));
      break;
    }
    if (idx > pos) parent.appendText(text.slice(pos, idx));
    const mark = document.createElement("mark");
    mark.className = "suiji-hl";
    mark.textContent = text.slice(idx, idx + q.length);
    parent.appendChild(mark);
    pos = idx + q.length;
  }
}

/** SVG 环形图（兼容导出） */
export function buildDonut(container: HTMLElement, data: Array<{ label: string; value: number; color: string }>, centerTitle: string, centerValue: string): void {
  container.empty();
  container.addClass("suiji-donut");
  const total = data.reduce((sum, item) => sum + Math.abs(item.value), 0);
  const size = 150;
  const stroke = 22;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const ringWrap = container.createDiv({ cls: "suiji-donut-ring" });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  ringWrap.appendChild(svg);
  const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
  group.setAttribute("transform", `rotate(-90 ${size / 2} ${size / 2})`);
  svg.appendChild(group);
  let offset = 0;
  for (const item of data) {
    if (item.value <= 0) continue;
    const length = total > 0 ? (Math.abs(item.value) / total) * circumference : 0;
    if (length > 0) {
      const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      c.setAttribute("cx", String(size / 2));
      c.setAttribute("cy", String(size / 2));
      c.setAttribute("r", String(radius));
      c.setAttribute("fill", "none");
      c.setAttribute("stroke", item.color);
      c.setAttribute("stroke-width", String(stroke));
      c.setAttribute("stroke-dasharray", `${length} ${circumference - length}`);
      c.setAttribute("stroke-dashoffset", String(-offset));
      group.appendChild(c);
      offset += length;
    }
  }
  const center = ringWrap.createDiv({ cls: "suiji-donut-center" });
  center.createDiv({ cls: "suiji-donut-center-value", text: centerValue });
  center.createDiv({ cls: "suiji-donut-center-title", text: centerTitle });
  const legend = container.createDiv({ cls: "suiji-donut-legend" });
  for (const item of data.slice(0, 10)) {
    const row = legend.createDiv({ cls: "suiji-donut-legend-row" });
    row.createSpan({ cls: "suiji-legend-dot", attr: { style: `background:${item.color}` } });
    const name = row.createSpan({ cls: "suiji-legend-name", text: item.label });
    name.setAttribute("title", item.label);
    row.createSpan({ cls: "suiji-legend-value", text: fmtMoney(Math.abs(item.value)) });
    row.createSpan({ cls: "suiji-legend-pct", text: total > 0 ? `${((Math.abs(item.value) / total) * 100).toFixed(1)}%` : "0%" });
  }
}

/** 竖向柱状图（兼容导出） */
export function buildBars(container: HTMLElement, data: Array<{ label: string; value: number; color: string; title?: string }>, options?: { height?: number; maxValue?: number }): void {
  container.empty();
  const height = options?.height ?? 130;
  const max = options?.maxValue ?? Math.max(...data.map((item) => item.value), 1);
  const chart = container.createDiv({ cls: "suiji-bars" });
  chart.style.height = `${height}px`;
  for (const item of data) {
    const col = chart.createDiv({ cls: "suiji-bar-col" });
    const barHeight = Math.max(item.value > 0 ? 2 : 0, Math.round((item.value / max) * (height - 34)));
    const bar = col.createDiv({ cls: "suiji-bar" });
    bar.style.height = `${barHeight}px`;
    bar.style.background = item.color;
    if (item.title) bar.setAttribute("aria-label", `${item.title} ${fmtMoney(item.value)}`);
    col.createDiv({ cls: "suiji-bar-label", text: item.label });
  }
}

/** 横向条形图（兼容导出） */
export function buildHBars(container: HTMLElement, data: Array<{ label: string; value: number; color: string; display: string }>): void {
  container.empty();
  container.addClass("suiji-hbars");
  const max = Math.max(...data.map((item) => Math.abs(item.value)), 1);
  for (const item of data) {
    const row = container.createDiv({ cls: "suiji-hbar-row" });
    const label = row.createDiv({ cls: "suiji-hbar-label", text: item.label });
    label.setAttribute("title", item.label);
    const track = row.createDiv({ cls: "suiji-hbar-track" });
    const fill = track.createDiv({ cls: "suiji-hbar-fill" });
    fill.style.width = `${Math.max(2, Math.round((Math.abs(item.value) / max) * 100))}%`;
    fill.style.background = item.color;
    row.createDiv({ cls: "suiji-hbar-value", text: item.display });
  }
}

let dropdownGlobalBound = false;
let docClickHandler: ((event: Event) => void) | null = null;
let docKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
let docScrollHandler: ((event: Event) => void) | null = null;
let winResizeHandler: (() => void) | null = null;

/** 关闭当前文档内所有已展开的下拉面板（含不同工具栏里的面板） */
export function closeAllDropdowns(fallbackScope?: HTMLElement): void {
  const clearPanel = (el: Element): void => {
    const html = el as HTMLElement & { removeClass?: (c: string) => void };
    if (typeof html.removeClass === "function") html.removeClass("is-open");
    else el.classList?.remove("is-open");
    if (html.style) {
      html.style.top = "";
      html.style.left = "";
      html.style.maxHeight = "";
      html.style.minWidth = "";
    }
  };
  if (typeof document !== "undefined") {
    document.querySelectorAll(".suiji-dropdown-panel.is-open").forEach(clearPanel);
  }
  if (fallbackScope) {
    fallbackScope.querySelectorAll(".suiji-dropdown-panel.is-open").forEach(clearPanel);
  }
}

function ensureDropdownGlobalListeners(): void {
  if (dropdownGlobalBound || typeof document === "undefined") return;
  dropdownGlobalBound = true;
  docClickHandler = (event: Event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(".suiji-dropdown-panel, .suiji-filter-btn")) return;
    closeAllDropdowns();
  };
  docKeydownHandler = (event: KeyboardEvent) => {
    if (event.key === "Escape") closeAllDropdowns();
  };
  docScrollHandler = (event: Event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(".suiji-dropdown-panel")) return;
    closeAllDropdowns();
  };
  winResizeHandler = () => closeAllDropdowns();

  document.addEventListener("click", docClickHandler, { capture: true });
  document.addEventListener("keydown", docKeydownHandler);
  document.addEventListener("scroll", docScrollHandler, { capture: true, passive: true });
  if (typeof window !== "undefined") {
    window.addEventListener("resize", winResizeHandler);
  }
}

/** 解绑下拉菜单的全局 document/window 监听器（插件卸载时调用） */
export function unbindDropdownGlobalListeners(): void {
  if (typeof document !== "undefined") {
    if (docClickHandler) document.removeEventListener("click", docClickHandler, { capture: true });
    if (docKeydownHandler) document.removeEventListener("keydown", docKeydownHandler);
    if (docScrollHandler) document.removeEventListener("scroll", docScrollHandler, { capture: true });
  }
  if (typeof window !== "undefined" && winResizeHandler) {
    window.removeEventListener("resize", winResizeHandler);
  }
  docClickHandler = null;
  docKeydownHandler = null;
  docScrollHandler = null;
  winResizeHandler = null;
  dropdownGlobalBound = false;
  closeAllDropdowns();
}

function positionFixedDropdown(button: HTMLElement, panel: HTMLElement): void {
  if (typeof window === "undefined" || typeof button.getBoundingClientRect !== "function") return;
  const rect = button.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return;

  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const margin = 10;
  const minW = Math.min(Math.max(215, Math.round(rect.width)), vw - margin * 2);
  panel.style.minWidth = `${minW}px`;

  const panelW = Math.min(Math.max(panel.offsetWidth || minW, minW), vw - margin * 2);
  const left = Math.max(margin, Math.min(rect.left, vw - panelW - margin));
  const spaceBelow = vh - rect.bottom - margin - 6;
  const spaceAbove = rect.top - margin - 6;
  const maxAllowedH = Math.max(140, Math.round(vh * 0.56));
  const estH = Math.min(panel.scrollHeight || 280, maxAllowedH);

  panel.style.left = `${Math.round(left)}px`;
  if (spaceBelow >= Math.min(estH, 160) || spaceBelow >= spaceAbove) {
    panel.style.top = `${Math.round(rect.bottom + 6)}px`;
    panel.style.maxHeight = `${Math.max(120, Math.min(maxAllowedH, Math.floor(spaceBelow)))}px`;
  } else {
    const h = Math.max(120, Math.min(estH, Math.floor(spaceAbove)));
    panel.style.maxHeight = `${h}px`;
    const actualH = Math.min(panel.scrollHeight || h, h);
    panel.style.top = `${Math.max(margin, Math.round(rect.top - actualH - 6))}px`;
  }
}

/** 下拉面板按钮（筛选器通用，自动去除末尾冗余 caret，视口防溢出 fixed 定位） */
export function createDropdown(container: HTMLElement, label: string, render: (panel: HTMLElement, close: () => void) => void, active = false): HTMLElement {
  ensureDropdownGlobalListeners();
  const cleanLabel = label.replace(/[▾▼]+$/g, "").trim();
  const wrapper = container.createDiv({ cls: "suiji-dropdown" });
  const button = wrapper.createEl("button", { cls: `suiji-filter-btn${active ? " is-active" : ""}` });
  button.createSpan({ cls: "suiji-filter-label", text: cleanLabel });
  button.createSpan({ cls: "suiji-filter-caret", text: "▾" });
  const panel = wrapper.createDiv({ cls: "suiji-dropdown-panel" });
  const close = (): void => {
    panel.removeClass("is-open");
    panel.style.top = "";
    panel.style.left = "";
    panel.style.maxHeight = "";
    panel.style.minWidth = "";
  };
  const toggle = (): void => {
    const willOpen = !panel.hasClass("is-open");
    closeAllDropdowns(container);
    if (willOpen) {
      panel.addClass("is-open");
      positionFixedDropdown(button, panel);
    }
  };
  button.addEventListener("click", (event) => { event.stopPropagation(); toggle(); });
  panel.addEventListener("click", (event) => event.stopPropagation());
  render(panel, close);
  return button;
}

/** 更新下拉按钮文字（只改 .suiji-filter-label，不动 caret） */
export function setDropdownLabel(button: HTMLElement | null, label: string, active?: boolean): void {
  if (!button) return;
  const cleanLabel = label.replace(/[▾▼]+$/g, "").trim();
  const lbl = button.querySelector(".suiji-filter-label");
  if (lbl) lbl.textContent = cleanLabel;
  if (typeof active === "boolean") button.toggleClass("is-active", active);
}

/** 全局点击关闭下拉（面板内部点击除外，保证多选体验） */
export function bindDropdownGlobalClose(scope: HTMLElement): void {
  ensureDropdownGlobalListeners();
  scope.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(".suiji-dropdown-panel")) return;
    closeAllDropdowns(scope);
  }, { capture: true });
}

/** 确认按钮组 */
export function actionButtons(container: HTMLElement, actions: Array<{ text: string; cls: string; icon?: string; onClick: () => void }>): void {
  const row = container.createDiv({ cls: "suiji-actions" });
  for (const action of actions) {
    const button = row.createEl("button", { cls: action.cls, text: action.text });
    if (action.icon) setIcon(button.createSpan({ cls: "suiji-btn-icon" }), action.icon);
    button.addEventListener("click", action.onClick);
  }
}

/** 空状态 */
export function emptyState(container: HTMLElement, text: string): void {
  container.empty();
  const box = container.createDiv({ cls: "suiji-empty" });
  const icon = box.createDiv({ cls: "suiji-empty-icon" });
  setIcon(icon, "inbox");
  box.createDiv({ cls: "suiji-empty-text", text });
}
