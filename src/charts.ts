// charts.ts — 交互式现代 SVG 图表组件（自适应 Obsidian 明暗主题，支持悬停提示与点击下钻）
import { fmtMoney, fmtCompactCN } from "./ui-kit";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  parent?: SVGElement
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (parent) parent.appendChild(el);
  return el;
}

function attachTooltip(host: HTMLElement): {
  show: (xRatio: number, yRatio: number, title: string, lines: Array<{ label: string; value: string; color?: string }>) => void;
  hide: () => void;
} {
  host.style.position = "relative";
  const tip = host.createDiv({ cls: "suiji-chart-tooltip" });
  tip.style.display = "none";
  return {
    show(xRatio, yRatio, title, lines) {
      tip.empty();
      tip.createDiv({ cls: "suiji-chart-tooltip-title", text: title });
      for (const line of lines) {
        const row = tip.createDiv({ cls: "suiji-chart-tooltip-row" });
        if (line.color) {
          const dot = row.createSpan({ cls: "suiji-chart-tooltip-dot" });
          dot.style.background = line.color;
        }
        row.createSpan({ cls: "suiji-chart-tooltip-label", text: line.label });
        row.createSpan({ cls: "suiji-chart-tooltip-val", text: line.value });
      }
      tip.style.display = "block";
      const leftPct = Math.min(82, Math.max(8, xRatio * 100));
      const topPct = Math.min(72, Math.max(6, yRatio * 100));
      tip.style.left = `${leftPct}%`;
      tip.style.top = `${topPct}%`;
      tip.toggleClass("is-right-side", xRatio > 0.65);
    },
    hide() {
      tip.style.display = "none";
    }
  };
}

export interface LinePoint {
  label: string;
  value: number;
  subLabel?: string;
}

/** 平滑折线/面积图：智能缩放 Y 轴区间（不强行从 0 开始压扁净资产曲线），带悬停准星 */
export function buildAreaLineChart(
  container: HTMLElement,
  points: LinePoint[],
  options?: { color?: string; unitLabel?: string; height?: number; zeroBaseline?: boolean; masked?: boolean }
): void {
  container.empty();
  if (!points.length) {
    container.createDiv({ cls: "suiji-card-hint", text: "暂无趋势数据" });
    return;
  }

  const wrap = container.createDiv({ cls: "suiji-svg-wrap" });
  const tip = attachTooltip(wrap);
  const color = options?.color ?? "#3b82f6";
  const masked = Boolean(options?.masked);
  const W = 640;
  const H = options?.height ?? 210;
  const padL = 56;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = points.map((p) => p.value);
  let minVal = Math.min(...vals);
  let maxVal = Math.max(...vals);
  if (options?.zeroBaseline) minVal = Math.min(0, minVal);
  if (Math.abs(maxVal - minVal) < 1) {
    minVal = minVal - Math.max(100, Math.abs(minVal) * 0.05);
    maxVal = maxVal + Math.max(100, Math.abs(maxVal) * 0.05);
  } else {
    const span = maxVal - minVal;
    minVal = options?.zeroBaseline && minVal === 0 ? 0 : minVal - span * 0.12;
    maxVal = maxVal + span * 0.12;
  }

  const xAt = (i: number): number =>
    points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  const yAt = (v: number): number =>
    padT + plotH - ((v - minVal) / (maxVal - minVal || 1)) * plotH;

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "suiji-svg-chart", preserveAspectRatio: "none" });
  wrap.appendChild(svg);

  // 渐变定义
  const gradId = `suiji-area-${Math.random().toString(36).slice(2, 8)}`;
  const defs = svgEl("defs", {}, svg);
  const grad = svgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" }, defs);
  svgEl("stop", { offset: "0%", "stop-color": color, "stop-opacity": "0.24" }, grad);
  svgEl("stop", { offset: "100%", "stop-color": color, "stop-opacity": "0.01" }, grad);

  // Y 轴网格线（4 档）
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const ratio = i / ticks;
    const v = minVal + (maxVal - minVal) * ratio;
    const y = yAt(v);
    svgEl("line", {
      x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
      stroke: "var(--background-modifier-border)", "stroke-dasharray": i === 0 ? "none" : "3 3", "stroke-width": 1
    }, svg);
    const lbl = svgEl("text", {
      x: padL - 8, y: (y + 3.5).toFixed(1), "text-anchor": "end",
      fill: "var(--text-faint)", "font-size": 10
    }, svg);
    lbl.textContent = masked ? "****" : fmtCompactCN(v);
  }

  // 折线与面积路径
  const coords = points.map((p, i) => ({ x: xAt(i), y: yAt(p.value), p }));
  const lineD = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ");
  const areaD = `${lineD} L ${coords[coords.length - 1]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  svgEl("path", { d: areaD, fill: `url(#${gradId})` }, svg);
  svgEl("path", { d: lineD, fill: "none", stroke: color, "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);

  // X 轴标签（自动抽稀防止拥挤）
  const step = Math.max(1, Math.ceil(points.length / 10));
  coords.forEach((c, i) => {
    if (i % step === 0 || i === coords.length - 1) {
      const lbl = svgEl("text", {
        x: c.x.toFixed(1), y: H - 6, "text-anchor": "middle",
        fill: "var(--text-faint)", "font-size": 10
      }, svg);
      lbl.textContent = c.p.label;
    }
  });

  // 悬停准星与节点
  const guide = svgEl("line", {
    x1: 0, y1: padT, x2: 0, y2: padT + plotH,
    stroke: color, "stroke-width": 1, "stroke-dasharray": "3 3", visibility: "hidden"
  }, svg);
  const focusDot = svgEl("circle", {
    cx: 0, cy: 0, r: 4.5, fill: color, stroke: "var(--background-primary)", "stroke-width": 2, visibility: "hidden"
  }, svg);

  coords.forEach((c, i) => {
    // 数据点小圆点（点数不多时展示）
    if (points.length <= 24) {
      svgEl("circle", { cx: c.x.toFixed(1), cy: c.y.toFixed(1), r: 2.8, fill: color }, svg);
    }
    const bandW = points.length === 1 ? plotW : plotW / (points.length - 1);
    const hit = svgEl("rect", {
      x: Math.max(padL, c.x - bandW / 2).toFixed(1),
      y: padT,
      width: Math.max(8, bandW).toFixed(1),
      height: plotH,
      fill: "transparent",
      style: "cursor: crosshair"
    }, svg);
    hit.addEventListener("mouseenter", () => {
      guide.setAttribute("x1", c.x.toFixed(1));
      guide.setAttribute("x2", c.x.toFixed(1));
      guide.setAttribute("visibility", "visible");
      focusDot.setAttribute("cx", c.x.toFixed(1));
      focusDot.setAttribute("cy", c.y.toFixed(1));
      focusDot.setAttribute("visibility", "visible");
      tip.show(c.x / W, Math.max(0.05, (c.y - 24) / H), c.p.subLabel || c.p.label, [
        { label: options?.unitLabel ?? "净资产", value: masked ? "****" : fmtMoney(c.p.value), color }
      ]);
    });
    void i;
  });

  svg.addEventListener("mouseleave", () => {
    guide.setAttribute("visibility", "hidden");
    focusDot.setAttribute("visibility", "hidden");
    tip.hide();
  });
}

export interface GroupedBarItem {
  label: string;
  subLabel?: string;
  income: number;
  expense: number;
}

/** 分组双柱图（月收入 vs 月支出同坐标并排对比 + 悬停结余与储蓄率） */
export function buildGroupedBarChart(
  container: HTMLElement,
  items: GroupedBarItem[],
  options?: { incomeColor?: string; expenseColor?: string; height?: number; masked?: boolean }
): void {
  container.empty();
  if (!items.length) {
    container.createDiv({ cls: "suiji-card-hint", text: "暂无对比数据" });
    return;
  }

  const wrap = container.createDiv({ cls: "suiji-svg-wrap" });
  const tip = attachTooltip(wrap);
  const incColor = options?.incomeColor ?? "var(--suiji-income, #f97316)";
  const expColor = options?.expenseColor ?? "var(--suiji-expense, #10b981)";
  const masked = Boolean(options?.masked);

  const W = 640;
  const H = options?.height ?? 210;
  const padL = 52;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = Math.max(...items.flatMap((d) => [d.income, d.expense]), 1) * 1.1;
  const yAt = (v: number): number => padT + plotH - (v / maxVal) * plotH;

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "suiji-svg-chart", preserveAspectRatio: "none" });
  wrap.appendChild(svg);

  for (let i = 0; i <= 4; i++) {
    const v = (maxVal * i) / 4;
    const y = yAt(v);
    svgEl("line", {
      x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
      stroke: "var(--background-modifier-border)", "stroke-dasharray": i === 0 ? "none" : "3 3", "stroke-width": 1
    }, svg);
    const lbl = svgEl("text", { x: padL - 6, y: (y + 3.5).toFixed(1), "text-anchor": "end", fill: "var(--text-faint)", "font-size": 10 }, svg);
    lbl.textContent = masked ? "****" : fmtCompactCN(v);
  }

  const groupW = plotW / items.length;
  const barW = Math.min(16, Math.max(4, groupW * 0.3));
  const step = Math.max(1, Math.ceil(items.length / 12));

  items.forEach((d, idx) => {
    const cx = padL + groupW * idx + groupW / 2;
    const incH = d.income > 0 ? Math.max(2, (d.income / maxVal) * plotH) : 0;
    const expH = d.expense > 0 ? Math.max(2, (d.expense / maxVal) * plotH) : 0;

    const hoverBg = svgEl("rect", {
      x: (padL + groupW * idx).toFixed(1), y: padT,
      width: groupW.toFixed(1), height: plotH,
      rx: 4, fill: "transparent", style: "cursor: pointer"
    }, svg);

    if (incH > 0) {
      svgEl("rect", {
        x: (cx - barW - 1.5).toFixed(1), y: (padT + plotH - incH).toFixed(1),
        width: barW.toFixed(1), height: incH.toFixed(1), rx: 2.5, fill: incColor
      }, svg);
    }
    if (expH > 0) {
      svgEl("rect", {
        x: (cx + 1.5).toFixed(1), y: (padT + plotH - expH).toFixed(1),
        width: barW.toFixed(1), height: expH.toFixed(1), rx: 2.5, fill: expColor
      }, svg);
    }

    if (idx % step === 0 || idx === items.length - 1) {
      const lbl = svgEl("text", { x: cx.toFixed(1), y: H - 6, "text-anchor": "middle", fill: "var(--text-faint)", "font-size": 10 }, svg);
      lbl.textContent = d.label;
    }

    hoverBg.addEventListener("mouseenter", () => {
      hoverBg.setAttribute("fill", "var(--background-modifier-hover)");
      const net = d.income - d.expense;
      const rate = d.income > 0.01 ? `${(((d.income - d.expense) / d.income) * 100).toFixed(1)}%` : "—";
      tip.show(cx / W, 0.12, d.subLabel || d.label, [
        { label: "收入", value: masked ? "****" : fmtMoney(d.income), color: incColor },
        { label: "支出", value: masked ? "****" : fmtMoney(d.expense), color: expColor },
        { label: "结余", value: masked ? "****" : `${net >= 0 ? "+" : ""}${fmtMoney(net)}` },
        { label: "储蓄率", value: rate }
      ]);
    });
    hoverBg.addEventListener("mouseleave", () => {
      hoverBg.setAttribute("fill", "transparent");
    });
  });

  svg.addEventListener("mouseleave", () => tip.hide());
}

export interface DonutSlice {
  label: string;
  value: number;
  color: string;
}

/** 可点击交互式环形图：悬停高亮扇区并刷新中心数字，点击触发下钻 */
export function buildInteractiveDonut(
  container: HTMLElement,
  data: DonutSlice[],
  centerTitle: string,
  centerValue: string,
  options?: { onSelect?: (label: string) => void; masked?: boolean }
): void {
  container.empty();
  container.addClass("suiji-donut");
  const valid = data.filter((d) => d.value > 0.005);
  const total = valid.reduce((s, d) => s + Math.abs(d.value), 0);
  if (!valid.length || total <= 0) {
    container.createDiv({ cls: "suiji-card-hint", text: "暂无分布数据" });
    return;
  }

  const size = 148;
  const stroke = 20;
  const radius = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * radius;

  const ringWrap = container.createDiv({ cls: "suiji-donut-ring" });
  const svg = svgEl("svg", { viewBox: `0 0 ${size} ${size}`, width: size, height: size });
  ringWrap.appendChild(svg);

  const g = svgEl("g", { transform: `rotate(-90 ${cx} ${cy})` }, svg);
  svgEl("circle", {
    cx, cy, r: radius, fill: "none",
    stroke: "var(--background-modifier-border)", "stroke-width": stroke, opacity: 0.4
  }, g);

  const center = ringWrap.createDiv({ cls: "suiji-donut-center" });
  const cVal = center.createDiv({ cls: "suiji-donut-center-value", text: options?.masked ? "****" : centerValue });
  const cTitle = center.createDiv({ cls: "suiji-donut-center-title", text: centerTitle });

  const resetCenter = (): void => {
    cVal.setText(options?.masked ? "****" : centerValue);
    cTitle.setText(centerTitle);
  };

  let offset = 0;
  const slices: Array<{ slice: DonutSlice; circle: SVGCircleElement; pct: number }> = [];
  for (const item of valid) {
    const val = Math.abs(item.value);
    const pct = (val / total) * 100;
    const length = (val / total) * circumference;
    const gap = valid.length > 1 ? Math.min(2, length * 0.15) : 0;
    const circle = svgEl("circle", {
      cx, cy, r: radius, fill: "none",
      stroke: item.color, "stroke-width": stroke,
      "stroke-dasharray": `${Math.max(1, length - gap)} ${circumference - Math.max(1, length - gap)}`,
      "stroke-dashoffset": -offset,
      style: "transition: stroke-width 140ms ease, opacity 140ms ease; cursor: pointer;"
    }, g);
    offset += length;
    slices.push({ slice: item, circle, pct });

    const focus = (): void => {
      for (const s of slices) {
        s.circle.setAttribute("opacity", s.circle === circle ? "1" : "0.42");
      }
      circle.setAttribute("stroke-width", String(stroke + 4));
      cVal.setText(options?.masked ? "****" : fmtCompactCN(val));
      cTitle.setText(`${item.label} · ${pct.toFixed(1)}%`);
    };
    const blur = (): void => {
      for (const s of slices) s.circle.setAttribute("opacity", "1");
      circle.setAttribute("stroke-width", String(stroke));
      resetCenter();
    };
    circle.addEventListener("mouseenter", focus);
    circle.addEventListener("mouseleave", blur);
    if (options?.onSelect) circle.addEventListener("click", () => options.onSelect!(item.label));
  }

  const legend = container.createDiv({ cls: "suiji-donut-legend" });
  for (const { slice, circle, pct } of slices.slice(0, 8)) {
    const row = legend.createDiv({ cls: `suiji-donut-legend-row${options?.onSelect ? " is-clickable" : ""}` });
    const dot = row.createSpan({ cls: "suiji-legend-dot" });
    dot.style.background = slice.color;
    const name = row.createSpan({ cls: "suiji-legend-name", text: slice.label });
    name.setAttribute("title", slice.label);
    row.createSpan({ cls: "suiji-legend-value", text: options?.masked ? "****" : fmtMoney(slice.value) });
    row.createSpan({ cls: "suiji-legend-pct", text: `${pct.toFixed(1)}%` });

    row.addEventListener("mouseenter", () => {
      circle.dispatchEvent(new Event("mouseenter"));
      row.addClass("is-hovered");
    });
    row.addEventListener("mouseleave", () => {
      circle.dispatchEvent(new Event("mouseleave"));
      row.removeClass("is-hovered");
    });
    if (options?.onSelect) row.addEventListener("click", () => options.onSelect!(slice.label));
  }
}

/** 每日支出柱状图（带日均线、峰值高亮与悬停提示） */
export function buildDailyBars(
  container: HTMLElement,
  data: Array<{ label: string; value: number; color: string; title?: string }>,
  options?: { masked?: boolean; showAverage?: boolean }
): void {
  container.empty();
  if (!data.length) return;
  const wrap = container.createDiv({ cls: "suiji-svg-wrap" });
  const tip = attachTooltip(wrap);
  const masked = Boolean(options?.masked);

  const W = 520;
  const H = 165;
  const padL = 42;
  const padR = 10;
  const padT = 14;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const nonZero = data.filter((d) => d.value > 0);
  const avg = nonZero.length ? nonZero.reduce((s, d) => s + d.value, 0) / data.length : 0;
  const maxVal = Math.max(...data.map((d) => d.value), 1) * 1.15;
  const yAt = (v: number): number => padT + plotH - (v / maxVal) * plotH;

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "suiji-svg-chart", preserveAspectRatio: "none" });
  wrap.appendChild(svg);

  for (let i = 0; i <= 3; i++) {
    const v = (maxVal * i) / 3;
    const y = yAt(v);
    svgEl("line", {
      x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
      stroke: "var(--background-modifier-border)", "stroke-dasharray": i === 0 ? "none" : "3 3", "stroke-width": 1
    }, svg);
    const lbl = svgEl("text", { x: padL - 5, y: (y + 3).toFixed(1), "text-anchor": "end", fill: "var(--text-faint)", "font-size": 9 }, svg);
    lbl.textContent = masked ? "****" : fmtCompactCN(v);
  }

  const slotW = plotW / data.length;
  const barW = Math.max(3, Math.min(12, slotW * 0.65));

  data.forEach((d, idx) => {
    const cx = padL + slotW * idx + slotW / 2;
    const h = d.value > 0 ? Math.max(2, (d.value / maxVal) * plotH) : 1;
    const rect = svgEl("rect", {
      x: (cx - barW / 2).toFixed(1),
      y: (padT + plotH - h).toFixed(1),
      width: barW.toFixed(1),
      height: h.toFixed(1),
      rx: 2,
      fill: d.value > 0 ? d.color : "var(--background-modifier-border)",
      style: "cursor: pointer"
    }, svg);

    if (idx === 0 || (idx + 1) % 5 === 0 || idx === data.length - 1) {
      const lbl = svgEl("text", { x: cx.toFixed(1), y: H - 6, "text-anchor": "middle", fill: "var(--text-faint)", "font-size": 9 }, svg);
      lbl.textContent = d.label;
    }

    rect.addEventListener("mouseenter", () => {
      rect.setAttribute("opacity", "0.8");
      tip.show(cx / W, 0.14, d.title || `${d.label}日`, [
        { label: "当日支出", value: masked ? "****" : fmtMoney(d.value), color: d.color }
      ]);
    });
    rect.addEventListener("mouseleave", () => {
      rect.setAttribute("opacity", "1");
    });
  });

  if (options?.showAverage !== false && avg > 0) {
    const ay = yAt(avg);
    svgEl("line", {
      x1: padL, y1: ay.toFixed(1), x2: W - padR, y2: ay.toFixed(1),
      stroke: "var(--text-muted)", "stroke-dasharray": "4 3", "stroke-width": 1
    }, svg);
  }

  svg.addEventListener("mouseleave", () => tip.hide());
}

/** 现代横向排行条（支持平方根感知比例、副文本与点击下钻） */
export function buildRankedHBars(
  container: HTMLElement,
  data: Array<{ label: string; value: number; color: string; display: string; subDisplay?: string }>,
  options?: { onSelect?: (label: string) => void; masked?: boolean; perceptualScale?: boolean }
): void {
  container.empty();
  container.addClass("suiji-hbars");
  if (!data.length) {
    container.createDiv({ cls: "suiji-card-hint", text: "暂无排行数据" });
    return;
  }
  const max = Math.max(...data.map((item) => Math.abs(item.value)), 1);
  for (const item of data) {
    const row = container.createDiv({ cls: `suiji-hbar-row${options?.onSelect ? " is-clickable" : ""}` });
    const label = row.createDiv({ cls: "suiji-hbar-label", text: item.label });
    label.setAttribute("title", item.label);
    const track = row.createDiv({ cls: "suiji-hbar-track" });
    const fill = track.createDiv({ cls: "suiji-hbar-fill" });
    const ratio = Math.abs(item.value) / max;
    const scaledPct = options?.perceptualScale ? Math.sqrt(ratio) * 100 : ratio * 100;
    fill.style.width = `${Math.max(4, Math.round(scaledPct))}%`;
    fill.style.background = item.color;
    const valWrap = row.createDiv({ cls: "suiji-hbar-value" });
    valWrap.createDiv({ text: options?.masked ? "****" : item.display });
    if (item.subDisplay && !options?.masked) {
      valWrap.createDiv({ cls: "suiji-hbar-sub", text: item.subDisplay });
    }
    if (options?.onSelect) {
      row.addEventListener("click", () => options.onSelect!(item.label));
    }
  }
}
