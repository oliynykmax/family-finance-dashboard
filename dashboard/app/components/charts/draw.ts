// The DOM helpers the charts share: SVG elements, theme colours read from the page's CSS, and the tooltip.

const NS = "http://www.w3.org/2000/svg";

type Attrs = Readonly<Record<string, string | number>>;

export const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function svgEl(tag: string, attrs: Attrs = {}, parent?: Element): SVGElement {
  const element = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) element.setAttribute(k, String(v));
  if (parent) parent.append(element);
  return element;
}

export function svgText(parent: Element, x: number, y: number, text: string, attrs: Attrs = {}) {
  const element = svgEl("text", { x, y, ...attrs }, parent);
  element.textContent = text;
  return element;
}

// Both readings of an amount's label at the same place: the real one and private mode's, each hidden by the page's
// private-mode CSS rule (`.am-r` / `.am-m`), so charts never redraw for a private-mode change.
export function svgAmount(parent: Element, x: number, y: number, real: string, masked: string, attrs: Attrs = {}) {
  const cls = attrs.class ? attrs.class + " " : "";
  const element = svgText(parent, x, y, real, { ...attrs, class: cls + "am-r" });
  svgText(parent, x, y, masked, { ...attrs, class: cls + "am-m" });
  return element;
}

// Whether the page is in private mode right now, for texts a chart draws on an event, like tooltips.
export const privateMode = () => document.documentElement.dataset.privateMode === "true";

export function el(tag: string, cls?: string | null, text?: string) {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text != null) element.textContent = text;
  return element;
}

export interface TipRow {
  readonly label: string;
  readonly value: string;
  readonly color?: string;
}

// The tooltip is the page's #tip element. Charts fill it while the pointer is over them.
export function showTip(at: { readonly clientX: number; readonly clientY: number }, title: string, rows: ReadonlyArray<TipRow>) {
  const tip = document.getElementById("tip");
  if (!tip) return;
  tip.replaceChildren();
  if (title) tip.append(el("div", "t", title));
  for (const r of rows) {
    const row = el("div", "row");
    const label = el("span");
    if (r.color) {
      const swatch = el("i", "sw");
      swatch.style.background = r.color;
      swatch.style.marginRight = "6px";
      label.append(swatch);
    }
    label.append(r.label);
    row.append(label, el("b", null, r.value));
    tip.append(row);
  }
  tip.style.display = "block";
  const x = Math.min(at.clientX + 14, innerWidth - tip.offsetWidth - 8),
    y = Math.min(at.clientY + 14, innerHeight - tip.offsetHeight - 8);
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}

export function hideTip() {
  const tip = document.getElementById("tip");
  if (tip) tip.style.display = "none";
}

// Shows the tooltip while the pointer is over `target`. The title, as the rows, may be a function so amounts read
// the private mode as it is when the tooltip opens.
export function hover(target: Element, title: string | (() => string), rows: () => ReadonlyArray<TipRow>) {
  const text = typeof title === "function" ? title : () => title;
  target.addEventListener("pointermove", (ev) => showTip(ev as PointerEvent, text(), rows()));
  target.addEventListener("pointerleave", hideTip);
}
