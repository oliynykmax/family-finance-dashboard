import { analyticsTransactions } from "../../domain/Analytics.ts";
import { PRIMARY_ID, SECONDARY_ID, MEMBER_IDS, isOwner, ownerColor, ownerInk, labelFor } from "../../domain/Identity.ts";
import { memberLabels } from "#domain/MemberLabels.ts";
// The d3 charts of Yearly stats and the month and category pages, drawn into their host element as app.html drew them.
// Each takes the page's selection and `go`, which opens another page.
import { categoryColor } from "#domain/categories.ts";
import type { Owner } from "#domain/contracts.ts";
import { spendingChartFor } from "#domain/Forecast.ts";
import { dateFormat, emojis, formatAmounts } from "#domain/format.ts";
import type { NetWorthDay } from "#domain/NetWorth.ts";
import { categoryHref, monthHref } from "../../routes.ts";
import {
  groupOf,
  type Group,
  income,
  MEMBERS,
  months,
  monthShort,
  payer,
  groupsBy,
  scoped,
  type Selection,
  spend,
  STAT_GROUPS,
  WHO,
  sum,
} from "../stats/data.ts";
import { css, el, hideTip, hover, privateMode, showTip, svgAmount, svgEl, svgText, type TipRow } from "./draw.ts";
import { d3 } from "./libs.ts";

export interface ChartInput extends Selection {
  readonly category: string;
  readonly place: string;
}
export type Go = (href: string) => void;

const gcol = (g: Group) => css("--g" + g.slot);
const mcol = (m: string) => {
  const color = ownerColor(m);
  return color.startsWith("var(") ? css(color.slice(4, -1)) : color;
};
const click = (target: Element, open: () => void) => target.addEventListener("click", open);

// Rows are worked out again for every render and every chart draw, so each is kept until the data loads again.
const kept = new WeakMap<object, Map<string, unknown>>();
function memo<A>(key: string, data: object, make: () => A): A {
  let byKey = kept.get(data);
  if (!byKey) {
    byKey = new Map();
    kept.set(data, byKey);
  }
  let value = byKey.get(key);
  if (value === undefined) {
    value = make();
    byKey.set(key, value);
  }
  return value as A;
}

// A tooltip reads the amounts with the page's private mode as it is when the tooltip opens, since the chart no
// longer redraws when that changes.
const tipAmounts = () => formatAmounts(privateMode());

const TIERS = [
  { name: "Essentials", after: "After essentials", groups: ["home", "health"], cats: ["Groceries", "Transport", "Fees & charges"] },
  { name: "Lifestyle", after: "After lifestyle", groups: ["food", "travel", "shop", "fun", "give", "other"], cats: [] },
  { name: "Wedding", after: null, groups: ["wedding"], cats: [] },
] as const;

/* ---------- vertical money flow ---------- */
export function flowChart(box: HTMLElement, input: ChartInput) {
  const { eur, short } = formatAmounts(false);
  const xs = scoped(input),
    ccol = (c: string) => categoryColor(c, input.theme);
  const W = Math.max(320, box.clientWidth),
    narrow = W < 620;
  const inc = income(xs),
    sp = spend(xs);
  const sources = d3
    .rollups(
      xs.filter((t) => t.flow === "income"),
      (v) => sum(v),
      payer,
    )
    .filter((d) => d[1] > 0.5)
    .sort((a, b) => b[1] - a[1]);
  if (sp > inc) sources.push(["From savings", sp - inc]);
  const total = d3.sum(sources, (d) => d[1]);
  if (total < 1) {
    box.replaceChildren(el("p", "note", "No income or spending in this selection."));
    return;
  }

  const byCat = new Map(
    d3
      .rollups(
        xs.filter((t) => t.flow === "expense"),
        (v) => -sum(v),
        (t) => t.category,
      )
      .filter((d) => d[1] > 0.5),
  );
  const tierOf = (c: string) =>
    TIERS.find((t) => (t.cats as ReadonlyArray<string>).includes(c)) ??
    TIERS.find((t) => (t.groups as ReadonlyArray<string>).includes(groupOf(c).id));
  const tiers = TIERS.map((tier) => {
    const cats = [...byCat].filter(([c]) => tierOf(c) === tier).sort((a, b) => b[1] - a[1]);
    const small = cats.filter(([, v]) => v < total * 0.012);
    const big: Array<{ c: string; v: number; parts?: Array<string> }> = cats
      .filter(([, v]) => v >= total * 0.012)
      .map(([c, v]) => ({ c, v }));
    if (small.length > 1)
      big.push({ c: `${small.length} smaller categories`, v: d3.sum(small, (d) => d[1]), parts: small.map((d) => d[0]) });
    else big.push(...small.map(([c, v]) => ({ c, v })));
    return { ...tier, costs: big };
  }).filter((t) => t.costs.length);

  const labelW = narrow ? 118 : Math.min(250, W * 0.3);
  const trunkW = narrow ? Math.min(150, W - labelW - 50) : Math.min(440, W - labelW - 180);
  const k = trunkW / total;
  const xR = Math.min(W - 8, labelW + 70 + trunkW + (narrow ? 0 : W * 0.08));
  const xL0 = xR - trunkW;
  const topLab = narrow ? 120 : 150,
    drop = 110;
  const svg = svgEl("svg", { role: "img", "aria-label": "Income flowing into spending categories and savings" });
  const gL = svgEl("g", {}, svg),
    gN = svgEl("g", {}, svg),
    gT = svgEl("g", {}, svg);

  // sources fan into the trunk from the top
  const gap = narrow ? 8 : 16;
  const slot = (v: number) => Math.max(v * k + gap, 34);
  const span = sources.reduce((a, [, v]) => a + slot(v), 0) - gap;
  let sx = Math.max(4, Math.min(Math.max(xL0 - (span - trunkW) * 0.6, labelW), W - 8 - span)),
    tx = xL0;
  const yTop = topLab,
    yIn = topLab + drop;
  for (const [name, v] of sources) {
    const w = v * k,
      mid = (yTop + 24 + yIn) / 2;
    const p = svgEl(
      "path",
      {
        d: `M${sx},${yTop}H${sx + w}V${yTop + 24}C${sx + w},${mid} ${tx + w},${mid} ${tx + w},${yIn}H${tx}C${tx},${mid} ${sx},${mid} ${sx},${yTop + 24}Z`,
        fill: name === "From savings" ? css("--g0") : css("--flow"),
        class: "hit",
      },
      gL,
    );
    hover(p, name, () => [{ label: "into the family budget", value: formatAmounts(privateMode()).eur(v) }]);
    const lx = sx + w / 2;
    const t1 = svgText(gT, 0, 0, name.length > 22 && narrow ? name.slice(0, 20) + "…" : name, {
      transform: `translate(${lx - 4},${yTop - 8}) rotate(-90)`,
    });
    svgAmount(gT, 0, 0, short(v), emojis(v), { class: "mono", transform: `translate(${lx + 10},${yTop - 8}) rotate(-90)` });
    t1.classList.add("ink");
    sx += slot(v);
    tx += w;
  }

  // node boxes and peeling costs; `fill` is the token whose colour fills the box, its -ink variant labels it
  const nodeLabel = (x0: number, x1: number, y0: number, y1: number, title: string, value: number, fill: "--flow" | "--saved") => {
    svgEl("rect", { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0), fill: css(fill) }, gN);
    const cx = (x0 + x1) / 2,
      cy = (y0 + y1) / 2,
      wide = x1 - x0 > 120;
    const attrs = wide ? { "text-anchor": "middle" } : { "text-anchor": "middle", transform: `rotate(-90 ${cx} ${cy})` };
    if (x1 - x0 < 16) return;
    const a = svgText(gT, cx, cy - 4, title, {
      ...attrs,
      style: `fill:var(${fill}-ink);font-size:${wide ? 15 : 13}px;font-weight:600`,
    });
    const b = svgAmount(gT, cx, cy + 15, eur(value), emojis(value), {
      ...attrs,
      class: "mono",
      style: `fill:var(${fill}-ink);font-size:${wide ? 15 : 12}px`,
    });
    if (!wide) {
      a.setAttribute("x", String(cx));
      b.setAttribute("x", String(cx));
      a.setAttribute("y", String(cy - 6));
      b.setAttribute("y", String(cy + 12));
    }
  };
  const y0 = yIn;
  let xl = xL0,
    remaining = total;
  const boxH = 84;
  nodeLabel(xl, xR, y0, y0 + boxH, sp > inc ? "Income + savings" : "Income", total, "--flow");
  let yb = y0 + boxH;
  for (const tier of tiers) {
    const tierCost = d3.sum(tier.costs, (c) => c.v);
    let a = xl,
      ye = yb + 26;
    const xe = labelW;
    for (const c of tier.costs) {
      const w = Math.max(1, c.v * k),
        b = a + w;
      const cxE = Math.max(xe + 20, xl - 36);
      const p = svgEl(
        "path",
        {
          d: `M${a},${yb}H${b}C${b},${yb + (ye + w - yb) * 0.6} ${b - (b - cxE) * 0.45},${ye + w} ${cxE},${ye + w}H${xe}V${ye}H${cxE}C${a - (a - cxE) * 0.45},${ye} ${a},${yb + (ye - yb) * 0.6} ${a},${yb}Z`,
          fill: c.parts ? css("--g0") : ccol(c.c),
          class: "hit",
        },
        gL,
      );
      const rows = () =>
        c.parts
          ? c.parts.map((n) => ({ label: n, value: tipAmounts().eur(byCat.get(n)!), color: ccol(n) }))
          : [{ label: `${Math.round((c.v / (sp || 1)) * 100)}% of spending`, value: tipAmounts().eur(c.v) }];
      hover(p, c.c, rows);
      const ly = ye + w / 2;
      const name = narrow && c.c.length > 17 ? c.c.slice(0, 16) + "…" : c.c;
      svgText(gT, xe - 8, ly - 3, name, { "text-anchor": "end", class: "ink" });
      svgAmount(gT, xe - 8, ly + 12, "−" + eur(c.v), "−" + emojis(c.v), { "text-anchor": "end", class: "mono" });
      ye += Math.max(w + 8, 36);
      a = b;
    }
    remaining -= tierCost;
    xl = a;
    const isLast = tier === tiers.at(-1);
    const y1 = Math.max(yb + 90, ye + 6);
    const title = isLast || !tier.after ? (remaining >= 0 ? "Saved" : "Overspent") : tier.after;
    nodeLabel(xl, xR, yb, y1, title, remaining, isLast ? "--saved" : "--flow");
    yb = y1;
  }
  svg.setAttribute("viewBox", `0 0 ${W} ${yb + 6}`);
  box.replaceChildren(svg);
}

/* ---------- Member A and Member B ---------- */
interface Edge {
  readonly from: string;
  readonly to: string;
  v: number;
  n: number;
  joint?: number;
  direct?: number;
}

// Money between Member A and Member B. A transfer is counted once, from the sender's statement, so read everyone's rows.
// The joint account belongs to both equally: whoever put in more has given the other half the difference.
export const pairFlows = (input: Selection) => memo(`pair|${input.period}`, input.data, () => pairFlowsOf(input));
function pairFlowsOf(input: Selection) {
  const edges = new Map<string, Edge>();
  const intoJoint: Record<string, number> = Object.fromEntries(MEMBER_IDS.map((id) => [id, 0]));
  const xs = analyticsTransactions(input.data.model.txns).filter((t) => input.period === "all" || t.date.startsWith(input.period));
  for (const t of xs) {
    if (t.flow !== "transfer" || t.amount >= 0 || !t.peer || t.peer === "self" || t.account === "cash") continue; // wedding cash is not between the two of you
    const from = t.owner,
      to = t.peer;
    if (to === "joint" && from !== "joint" && isOwner(from)) {
      intoJoint[from] -= t.amount;
      continue;
    }
    if (from === "joint" && (to === PRIMARY_ID || to === SECONDARY_ID)) {
      intoJoint[to] += t.amount;
      continue;
    }
    if (!((from === PRIMARY_ID && to === SECONDARY_ID) || (from === SECONDARY_ID && to === PRIMARY_ID))) continue;
    const key = from + ">" + to,
      e = edges.get(key) ?? { from, to, v: 0, n: 0 };
    e.v -= t.amount;
    e.n += 1;
    edges.set(key, e);
  }
  const via = MEMBER_IDS.length === 2 ? (intoJoint[PRIMARY_ID] - intoJoint[SECONDARY_ID]) / 2 : 0;
  if (Math.abs(via) > 0.5) {
    const from = via > 0 ? PRIMARY_ID : SECONDARY_ID,
      to = via > 0 ? SECONDARY_ID : PRIMARY_ID,
      key = from + ">" + to;
    const e = edges.get(key) ?? { from, to, v: 0, n: 0 };
    e.joint = Math.abs(via);
    e.v += e.joint;
    edges.set(key, e);
  }
  for (const e of edges.values()) e.direct = e.v - (e.joint || 0);
  return { edges, intoJoint, via };
}

export function householdTransfers(input: Selection) {
  const edges = new Map<string, { from: string; to: string; v: number; n: number }>();
  for (const t of analyticsTransactions(input.data.model.txns)) {
    if (
      t.flow !== "transfer" ||
      t.amount >= 0 ||
      !isOwner(t.owner) ||
      !isOwner(t.peer) ||
      t.owner === t.peer ||
      t.account === "cash" ||
      (input.period !== "all" && !t.date.startsWith(input.period))
    )
      continue;
    const key = `${t.owner}>${t.peer}`;
    const edge = edges.get(key) ?? { from: t.owner, to: t.peer, v: 0, n: 0 };
    edge.v += -Math.round(t.amount * 100);
    edge.n++;
    edges.set(key, edge);
  }
  return [...edges.values()].map((e) => ({ ...e, v: e.v / 100 })).sort((a, b) => b.v - a.v);
}
function householdTransferChart(box: HTMLElement, input: ChartInput) {
  const rows = householdTransfers(input);
  if (!rows.length) {
    box.replaceChildren(el("p", "note", "No transfers between household accounts."));
    return;
  }
  const W = Math.max(320, box.clientWidth),
    rowH = 38;
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${rows.length * rowH}`,
    role: "img",
    "aria-label": "Actual transfers between household accounts",
  });
  const { eur } = formatAmounts(false);
  for (const [i, row] of rows.entries()) {
    const y = i * rowH + 22;
    svgEl("circle", { cx: 8, cy: y - 4, r: 5, fill: mcol(row.from) }, svg);
    svgText(svg, 20, y, `${labelFor(row.from)} → ${labelFor(row.to)}`, {
      class: "ink",
    });
    svgAmount(svg, W - 8, y, eur(row.v), emojis(row.v), {
      class: "mono",
      "text-anchor": "end",
    });
    svgEl("line", { x1: 0, x2: W, y1: y + 12, y2: y + 12, stroke: css("--border") }, svg);
  }
  box.replaceChildren(svg);
}
export function pairChart(box: HTMLElement, input: ChartInput) {
  if (MEMBER_IDS.length !== 2) {
    householdTransferChart(box, input);
    return;
  }
  const { eur } = formatAmounts(false);
  const { edges } = pairFlows(input);
  const g = (a: string, b: string) => edges.get(a + ">" + b);
  const W = Math.max(320, box.clientWidth),
    H = 240;
  const P: Record<string, readonly [number, number]> = {
    [PRIMARY_ID]: [W * 0.13, 110],
    [SECONDARY_ID]: [W * 0.87, 110],
  };
  const NAMES: Record<string, string> = {
    [PRIMARY_ID]: memberLabels.member1,
    [SECONDARY_ID]: memberLabels.member2,
  };
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": `Money sent between ${memberLabels.member1} and ${memberLabels.member2}`,
  });
  const defs = svgEl("defs", {}, svg);
  const list = [...edges.values()];
  const maxV = d3.max(list, (e) => e.v) || 1;
  const labels: Array<[number, number, Edge]> = [];
  const width = (e: Edge) => 2 + 16 * Math.sqrt(e.v / maxV);
  for (const e of list) {
    const [x1, y1] = P[e.from],
      [x2, y2] = P[e.to];
    const mx = (x1 + x2) / 2,
      my = (y1 + y2) / 2,
      dx = x2 - x1,
      dy = y2 - y1,
      len = Math.hypot(dx, dy);
    const bend = g(e.to, e.from) ? 0.2 : 0.1,
      nx = -dy / len,
      ny = dx / len;
    const cx = mx + nx * len * bend,
      cy = my + ny * len * bend;
    const ms = 9 + width(e) * 0.7;
    const r = 30,
      tA = r / len,
      tB = 1 - (r + 4 + ms * 0.8) / len;
    const q = (t: number) => [(1 - t) ** 2 * x1 + 2 * (1 - t) * t * cx + t * t * x2, (1 - t) ** 2 * y1 + 2 * (1 - t) * t * cy + t * t * y2];
    const [ax, ay] = q(tA),
      [bx, by] = q(tB),
      [lx, ly] = q(0.5);
    const color = mcol(e.from);
    const id = "ar-" + e.from + e.to;
    const mk = svgEl(
      "marker",
      { id, viewBox: "0 0 10 10", refX: 2, refY: 5, markerWidth: ms, markerHeight: ms, orient: "auto", markerUnits: "userSpaceOnUse" },
      defs,
    );
    svgEl("path", { d: "M0,0L10,5L0,10z", fill: color }, mk);
    const p = svgEl(
      "path",
      {
        d: `M${ax},${ay}Q${cx},${cy} ${bx},${by}`,
        fill: "none",
        stroke: color,
        "stroke-width": width(e),
        "stroke-linecap": "round",
        "marker-end": `url(#${id})`,
        opacity: 0.85,
        class: "hit",
      },
      svg,
    );
    hover(p, `${NAMES[e.from]} → ${NAMES[e.to]}`, () => [
      ...(e.n ? [{ label: `${e.n} payment${e.n > 1 ? "s" : ""}`, value: tipAmounts().eur(e.direct!, 2) }] : []),
      ...(e.joint ? [{ label: "share of joint account", value: tipAmounts().eur(e.joint, 2) }] : []),
    ]);
    labels.push([lx + nx * 14, ly + ny * 14, e]);
  }
  for (const [tx, ty, e] of labels) {
    const halo = `paint-order:stroke;stroke:${css("--bg")};stroke-width:4px;stroke-linejoin:round`;
    svgAmount(svg, tx, ty, eur(e.v), emojis(e.v), { "text-anchor": "middle", class: "mono ink", style: "font-weight:600;" + halo });
    svgText(svg, tx, ty + 14, [e.n && `${e.n} payment${e.n > 1 ? "s" : ""}`, e.joint && "joint share"].filter(Boolean).join(" + "), {
      "text-anchor": "middle",
      style: "font-size:11px;" + halo,
    });
  }
  for (const [key, [x, y]] of Object.entries(P)) {
    svgEl(
      "circle",
      {
        cx: x,
        cy: y,
        r: 26,
        fill: mcol(key),
        stroke: css("--bg"),
        "stroke-width": 3,
      },
      svg,
    );
    const name = NAMES[key];
    svgText(svg, x, y + 5, name[0], {
      "text-anchor": "middle",
      style: `fill:${ownerInk(key)};font-weight:700;font-size:15px`,
    });
    svgText(svg, x, y + 44, name, {
      "text-anchor": "middle",
      class: "ink",
      style: "font-weight:600",
    });
  }
  box.replaceChildren(svg);
}

export function householdCategoryRows(input: Selection) {
  return groupsBy(
    scoped(input).filter((t) => t.flow === "expense"),
    (t) => t.category,
  )
    .map(([category, rows]) => ({
      category,
      total: -sum(rows),
      parts: WHO.map((owner) => ({
        owner,
        value: -sum(rows.filter((t) => t.owner === owner)),
      })),
    }))
    .filter((row) => row.total > 0.01)
    .sort((a, b) => b.total - a.total);
}
function householdCategoryChart(box: HTMLElement, input: ChartInput) {
  const rows = householdCategoryRows(input);
  if (!rows.length) {
    box.replaceChildren(el("p", "note", "No spending here."));
    return;
  }
  const W = Math.max(320, box.clientWidth),
    rowH = 48,
    available = W - 12;
  const max = Math.max(1, ...rows.map((r) => r.parts.reduce((n, p) => n + Math.max(0, p.value), 0)));
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${rows.length * rowH}`,
    role: "img",
    "aria-label": "Spending per category by household member",
  });
  const { eur } = formatAmounts(false);
  for (const [i, row] of rows.entries()) {
    const y = i * rowH;
    svgText(svg, 4, y + 15, row.category, { class: "ink" });
    svgAmount(svg, W - 4, y + 15, eur(row.total), emojis(row.total), {
      class: "mono",
      "text-anchor": "end",
    });
    let x = 4;
    for (const p of row.parts) {
      const w = (Math.max(0, p.value) / max) * available;
      if (w > 0) svgEl("rect", { x, y: y + 23, width: w, height: 13, rx: 2, fill: mcol(p.owner) }, svg);
      x += w;
    }
    const hit = svgEl("rect", { x: 0, y, width: W, height: rowH, fill: "transparent", class: "hit" }, svg);
    hover(hit, row.category, () =>
      row.parts
        .filter((p) => Math.abs(p.value) > 0.01)
        .map((p) => ({
          label: labelFor(p.owner),
          value: tipAmounts().eur(p.value, 2),
          color: mcol(p.owner),
        })),
    );
  }
  box.replaceChildren(svg);
}
export function butterfly(box: HTMLElement, input: ChartInput) {
  if (MEMBER_IDS.length !== 2) {
    householdCategoryChart(box, input);
    return;
  }
  const { eur } = formatAmounts(false);
  const ex = scoped(input).filter((t) => t.flow === "expense");
  const owned = (v: ReadonlyArray<(typeof ex)[number]>, o: Owner) => -sum(v.filter((t) => t.owner === o));
  const rows = d3
    .rollups(
      ex,
      (v) => ({ member1: owned(v, PRIMARY_ID), member2: owned(v, SECONDARY_ID), joint: owned(v, "joint") }),
      (t) => t.category,
    )
    .map(([c, v]) => ({ c, ...v, t: v.member1 + v.member2 + v.joint }))
    .filter((d) => d.t > 1)
    .sort((a, b) => b.t - a.t)
    .slice(0, 12);
  if (!rows.length) {
    box.replaceChildren(el("p", "note", "No spending here."));
    return;
  }
  const W = Math.max(320, box.clientWidth),
    rowH = 26,
    mid = W / 2,
    nb = W < 420,
    labW = nb ? 124 : Math.min(150, W * 0.36),
    half = (W - labW) / 2 - 52,
    cut = nb ? 17 : 23;
  const x = d3
    .scaleLinear()
    .domain([0, d3.max(rows, (d) => Math.max(d.member1, d.member2 + d.joint)) || 1])
    .range([0, half]);
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${rows.length * rowH}`,
    role: "img",
    "aria-label": `Spending per category, ${memberLabels.member1} on the left, ${memberLabels.member2} on the right`,
  });
  rows.forEach((d, i) => {
    const y = i * rowH,
      by = y + 6,
      bh = 14;
    const lEdge = mid - labW / 2,
      rEdge = mid + labW / 2;
    svgText(svg, mid, y + 17, d.c.length > cut ? d.c.slice(0, cut - 2) + "…" : d.c, { "text-anchor": "middle", class: "ink" });
    const wM = x(d.member1);
    if (wM > 0.5)
      svgEl("path", { d: `M${lEdge},${by}H${lEdge - wM + 4}q-4,0 -4,4v${bh - 8}q0,4 4,4H${lEdge}Z`, fill: mcol(PRIMARY_ID) }, svg);
    if (d.member1 > 0.5) svgAmount(svg, lEdge - wM - 6, y + 17, eur(d.member1), emojis(d.member1), { "text-anchor": "end", class: "mono" });
    const wO = x(d.member2),
      wJ = x(d.joint);
    if (wO > 0.5)
      svgEl(
        "path",
        {
          d: wJ > 0.5 ? `M${rEdge},${by}h${wO}v${bh}h-${wO}Z` : `M${rEdge},${by}H${rEdge + wO - 4}q4,0 4,4v${bh - 8}q0,4 -4,4H${rEdge}Z`,
          fill: mcol(SECONDARY_ID),
        },
        svg,
      );
    if (wJ > 0.5)
      svgEl(
        "path",
        {
          d: `M${rEdge + wO + (wO > 0.5 ? 2 : 0)},${by}h${Math.max(1, wJ - 4)}q4,0 4,4v${bh - 8}q0,4 -4,4h-${Math.max(1, wJ - 4)}Z`,
          fill: mcol("joint"),
        },
        svg,
      );
    if (d.member2 + d.joint > 0.5)
      svgAmount(svg, rEdge + wO + wJ + 6, y + 17, eur(d.member2 + d.joint), emojis(d.member2 + d.joint), { class: "mono" });
    const hit = svgEl("rect", { x: 0, y, width: W, height: rowH, fill: "transparent", class: "hit" }, svg);
    hover(hit, d.c, () => [
      { label: memberLabels.member1, value: tipAmounts().eur(d.member1, 2), color: mcol(PRIMARY_ID) },
      { label: memberLabels.member2, value: tipAmounts().eur(d.member2, 2), color: mcol(SECONDARY_ID) },
      ...(d.joint > 0.5 ? [{ label: "Joint", value: tipAmounts().eur(d.joint, 2), color: mcol("joint") }] : []),
    ]);
  });
  box.replaceChildren(svg);
}

/* Spending per month for each of you, side by side; the wedding share of each bar is drawn faint. */
// whoRows, monthRows and pairFlows also fill the page's tables, before d3 has loaded, so they use no d3.
export const whoRows = (input: Selection) => memo("who", input.data, () => whoRowsOf(input));
function whoRowsOf(input: Selection) {
  const ex = analyticsTransactions(input.data.model.txns).filter((t) => t.flow === "expense");
  return months(input)
    .map((m) => {
      const mx = ex.filter((t) => t.date.startsWith(m));
      return {
        m,
        v: WHO.map((o) => {
          const xs = mx.filter((t) => t.owner === o);
          return { o, total: Math.max(0, -sum(xs)), wed: Math.max(0, -sum(xs.filter((t) => t.category === "Wedding"))) };
        }),
      };
    })
    .filter((r) => r.v.reduce((a, d) => a + d.total, 0) > 0.5);
}

export function whoMonthly(box: HTMLElement, input: ChartInput, go: Go) {
  const { short, tick } = formatAmounts(false);
  const rows = whoRows(input);
  const W = Math.max(320, box.clientWidth),
    H = 260,
    M = { t: 18, r: 4, b: 24, l: 48 };
  const x = d3
    .scaleBand()
    .domain(rows.map((r) => r.m))
    .range([M.l, W - M.r])
    .paddingInner(0.25)
    .paddingOuter(0.1);
  const xi = d3.scaleBand().domain(WHO).range([0, x.bandwidth()]).padding(0.12);
  const stacked = WHO.length > 4;
  const y = d3
    .scaleLinear()
    .domain([0, d3.max(rows, (r) => (stacked ? r.v.reduce((n, d) => n + d.total, 0) : (d3.max(r.v, (d) => d.total) ?? 0))) || 1])
    .nice()
    .range([H - M.b, M.t]);
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": "Monthly spending by household member",
  });
  for (const tk of y.ticks(5)) {
    svgEl("line", { x1: M.l, x2: W - M.r, y1: y(tk), y2: y(tk), stroke: css("--border") }, svg);
    svgAmount(svg, M.l - 8, y(tk) + 4, tick(tk), emojis(tk), { "text-anchor": "end", class: "mono", style: "font-size:11px" });
  }
  const bar = (x0: number, w: number, y0: number, y1: number, fill: string, op: number, top: boolean) => {
    const hgt = y0 - y1;
    if (hgt < 0.5) return;
    const r = top ? Math.min(3, hgt, w / 2) : 0;
    svgEl("path", { d: `M${x0},${y0}V${y1 + r}q0,-${r} ${r},-${r}H${x0 + w - r}q${r},0 ${r},${r}V${y0}Z`, fill, opacity: op }, svg);
  };
  for (const r of rows) {
    const on = input.period === "all" || input.period === r.m ? 1 : 0.3;
    let base = 0;
    for (const d of r.v) {
      const offset = stacked ? base : 0;
      const x0 = stacked ? x(r.m) : x(r.m) + xi(d.o),
        w = stacked ? x.bandwidth() : xi.bandwidth(),
        own = d.total - d.wed;
      bar(x0, w, y(offset), y(offset + own), mcol(d.o), on, !stacked && d.wed < 0.5);
      bar(x0, w, y(offset + own) - (own > 0.5 ? 1 : 0), y(offset + d.total), mcol(d.o), on * 0.35, !stacked);
      base += d.total;
      if (!stacked && w >= 22 && d.total > 0.5 && W >= 640)
        svgAmount(svg, x0 + w / 2, y(d.total) - 4, short(d.total).replace("€", ""), emojis(d.total), {
          "text-anchor": "middle",
          class: "mono",
          style: "font-size:9px",
          opacity: on,
        });
    }
    svgText(svg, x(r.m) + x.bandwidth() / 2, H - 6, monthShort(r.m), { "text-anchor": "middle", class: input.period === r.m ? "ink" : "" });
    const hit = svgEl(
      "rect",
      { x: x(r.m) - 2, y: M.t, width: x.bandwidth() + 4, height: H - M.t - M.b, fill: "transparent", class: "hit", tabindex: 0 },
      svg,
    );
    hover(
      hit,
      () => `${monthShort(r.m, "long")} · ${tipAmounts().eur(d3.sum(r.v, (d) => d.total))}`,
      () =>
        r.v
          .filter((d) => d.total > 0.5)
          .map((d) => ({
            label: MEMBERS[d.o] + (d.wed > 0.5 ? ` (wedding ${tipAmounts().eur(d.wed)})` : ""),
            value: tipAmounts().eur(d.total),
            color: mcol(d.o),
          })),
    );
    click(hit, () => go(monthHref(r.m)));
  }
  box.replaceChildren(svg);
}

/* ---------- months ---------- */
export const monthRows = (input: Selection) => memo(`month|${input.member}`, input.data, () => monthRowsOf(input));
function monthRowsOf(input: Selection) {
  const ex = scoped(input, true).filter((t) => t.flow === "expense");
  return months(input).map((m) => {
    const mx = ex.filter((t) => t.date.startsWith(m));
    return {
      m,
      total: -sum(mx),
      groups: STAT_GROUPS.map((g) => ({ g, v: Math.max(0, -sum(mx.filter((t) => groupOf(t.category) === g))) })),
      cats: groupsBy(mx, (t) => t.category)
        .map(([category, v]): [string, number] => [category, -sum(v)])
        .sort((a, b) => b[1] - a[1]),
    };
  });
}

export function monthly(box: HTMLElement, input: ChartInput, go: Go) {
  const { tick } = formatAmounts(false);
  const rows = monthRows(input),
    MONTHS = months(input);
  const W = Math.max(300, box.clientWidth),
    H = W < 500 ? 184 : 224,
    M = { t: 10, r: 4, b: 24, l: 48 };
  const x = d3
    .scaleBand()
    .domain(MONTHS)
    .range([M.l, W - M.r])
    .padding(0.28);
  const y = d3
    .scaleLinear()
    .domain([0, d3.max(rows, (r) => d3.sum(r.groups, (d) => d.v)) || 1])
    .nice()
    .range([H - M.b, M.t]);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": "Monthly spending by category group" });
  for (const tk of y.ticks(4)) {
    svgEl("line", { x1: M.l, x2: W - M.r, y1: y(tk), y2: y(tk), stroke: css("--border") }, svg);
    svgAmount(svg, M.l - 8, y(tk) + 4, tick(tk), emojis(tk), { "text-anchor": "end", class: "mono", style: "font-size:11px" });
  }
  const bw = Math.min(28, x.bandwidth());
  const interval = Math.ceil(23 / x.step());
  for (const [index, r] of rows.entries()) {
    const x0 = x(r.m) + (x.bandwidth() - bw) / 2;
    const parts = r.groups.filter((d) => d.v > 0.5);
    let base = 0;
    parts.forEach((d, i) => {
      const yTop = y(base + d.v),
        yBot = y(base) - (i ? 2 : 0),
        hgt = Math.max(0.5, yBot - yTop);
      const rad = i === parts.length - 1 ? Math.min(4, hgt) : 0;
      svgEl(
        "path",
        {
          d: `M${x0},${yBot}V${yTop + rad}q0,-${rad} ${rad},-${rad}H${x0 + bw - rad}q${rad},0 ${rad},${rad}V${yBot}Z`,
          fill: gcol(d.g),
          opacity: input.period === "all" || input.period === r.m ? 1 : 0.3,
        },
        svg,
      );
      base += d.v;
    });
    const center = x(r.m) + x.bandwidth() / 2;
    if (index % interval === 0)
      svgText(svg, center, H - 6, monthShort(r.m).slice(0, 3), { "text-anchor": "middle", style: "font-size:11px" });
    const hit = svgEl(
      "rect",
      {
        x: center - x.step() / 2,
        y: M.t,
        width: x.step(),
        height: H - M.t,
        fill: "transparent",
        class: "hit",
        tabindex: 0,
        role: "link",
        "aria-label": monthShort(r.m, "long") + " report",
      },
      svg,
    );
    hover(
      hit,
      () => `${monthShort(r.m, "long")} · ${tipAmounts().eur(r.total)}`,
      () =>
        parts
          .slice()
          .reverse()
          .map((d) => ({ label: d.g.name, value: tipAmounts().eur(d.v), color: gcol(d.g) })),
    );
    const open = () => {
      hideTip();
      go(monthHref(r.m));
    };
    click(hit, open);
    hit.addEventListener("keydown", (event) => {
      if (event.key === "Enter") open();
    });
  }
  box.replaceChildren(svg);
}

/* ---------- income ---------- */
export function incomeMonthly(box: HTMLElement, input: ChartInput, go: Go) {
  const { short, tick } = formatAmounts(false);
  const inc = scoped(input, true).filter((t) => t.flow === "income"),
    MONTHS = months(input);
  const rows = MONTHS.map((m) => {
    const mx = inc.filter((t) => t.date.startsWith(m)),
      regular = mx.filter((t) => t.category !== "Wedding gifts");
    return {
      m,
      parts: WHO.map((o) => [o, Math.max(0, sum(regular.filter((t) => t.owner === o)))] as const),
      gifts: Math.max(0, sum(mx.filter((t) => t.category === "Wedding gifts"))),
    };
  });
  // Scale to ordinary income; wedding gifts are drawn to the top and labelled instead of flattening every other month.
  const top = d3.max(rows, (r) => d3.sum(r.parts, (p) => p[1])) || 1;
  const W = Math.max(320, box.clientWidth),
    H = 240,
    M = { t: 22, r: 4, b: 24, l: 48 };
  const x = d3
    .scaleBand()
    .domain(MONTHS)
    .range([M.l, W - M.r])
    .padding(0.28);
  const y = d3
    .scaleLinear()
    .domain([0, top * 1.15])
    .nice()
    .range([H - M.b, M.t]);
  const ymax = y.domain()[1];
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Income by month" });
  for (const tk of y.ticks(4)) {
    svgEl("line", { x1: M.l, x2: W - M.r, y1: y(tk), y2: y(tk), stroke: css("--border") }, svg);
    svgAmount(svg, M.l - 8, y(tk) + 4, tick(tk), emojis(tk), { "text-anchor": "end", class: "mono", style: "font-size:11px" });
  }
  const bw = Math.min(28, x.bandwidth());
  for (const r of rows) {
    const x0 = x(r.m) + (x.bandwidth() - bw) / 2,
      regular = d3.sum(r.parts, (p) => p[1]);
    const segs = [
      ...r.parts.filter((p) => p[1] > 0.5).map(([o, v]) => ({ v, fill: mcol(o), op: 1 })),
      ...(r.gifts > 0.5 ? [{ v: r.gifts, fill: css("--g8"), op: 0.35 }] : []),
    ];
    let b = 0;
    segs.forEach((sg, i) => {
      const lo = Math.min(b, ymax),
        hi = Math.min(b + sg.v, ymax);
      if (hi <= lo) return;
      const yTop = y(hi),
        yBot = y(lo) - (i ? 2 : 0),
        hgt = Math.max(0.5, yBot - yTop),
        rad = i === segs.length - 1 ? Math.min(4, hgt) : 0;
      svgEl(
        "path",
        {
          d: `M${x0},${yBot}V${yTop + rad}q0,-${rad} ${rad},-${rad}H${x0 + bw - rad}q${rad},0 ${rad},${rad}V${yBot}Z`,
          fill: sg.fill,
          opacity: sg.op,
        },
        svg,
      );
      b += sg.v;
    });
    const total = regular + r.gifts;
    if (total > 0.5 && x.bandwidth() > 34)
      svgAmount(
        svg,
        x(r.m) + x.bandwidth() / 2,
        Math.max(M.t - 8, y(Math.min(total, ymax)) - 5),
        r.gifts > top ? "+" + short(r.gifts) + " gifts" : short(total),
        r.gifts > top ? "+" + emojis(r.gifts) + " gifts" : emojis(total),
        { "text-anchor": "middle", class: "mono ink", style: "font-size:10px" },
      );
    svgText(svg, x(r.m) + x.bandwidth() / 2, H - 6, monthShort(r.m), { "text-anchor": "middle" });
    const hit = svgEl(
      "rect",
      { x: x(r.m) - 2, y: M.t, width: x.bandwidth() + 4, height: H - M.t - M.b, fill: "transparent", class: "hit", tabindex: 0 },
      svg,
    );
    hover(
      hit,
      () => `${monthShort(r.m, "long")} · ${tipAmounts().eur(total)}`,
      () => [
        ...r.parts.filter((p) => p[1] > 0.5).map(([o, v]) => ({ label: MEMBERS[o], value: tipAmounts().eur(v, 2), color: mcol(o) })),
        ...(r.gifts > 0.5 ? [{ label: "Wedding gifts", value: tipAmounts().eur(r.gifts, 2), color: css("--g8") }] : []),
      ],
    );
    click(hit, () => {
      hideTip();
      go(monthHref(r.m));
    });
  }
  box.replaceChildren(svg);
}

export function incomeChart(box: HTMLElement, input: ChartInput) {
  const { eur } = formatAmounts(false);
  const rows = d3
    .rollups(
      scoped(input).filter((t) => t.flow === "income"),
      (v) => ({
        t: sum(v),
        owners: d3.rollups(
          v,
          (w) => sum(w),
          (t) => t.owner,
        ),
      }),
      payer,
    )
    .map(([p, v]) => ({ p, ...v }))
    .filter((d) => d.t > 0.5)
    .sort((a, b) => b.t - a.t);
  if (!rows.length) {
    box.replaceChildren(el("p", "note", "No income in this selection."));
    return;
  }
  const W = Math.max(320, box.clientWidth),
    rowH = 34,
    labW = Math.min(220, W * 0.38);
  const x = d3
    .scaleLinear()
    .domain([0, rows[0].t])
    .range([0, W - labW - 90]);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${rows.length * rowH}`, role: "img", "aria-label": "Income by payer" });
  rows.forEach((d, i) => {
    const y = i * rowH;
    svgText(svg, labW - 10, y + 21, d.p, { "text-anchor": "end", class: "ink" });
    let x0 = labW;
    const parts = d.owners.filter(([, v]) => v > 0.5).sort((a, b) => WHO.indexOf(a[0]) - WHO.indexOf(b[0]));
    parts.forEach(([o, v], j) => {
      const w = Math.max(1, x(v) - (j ? 2 : 0)),
        last = j === parts.length - 1,
        r = last ? Math.min(4, w) : 0;
      svgEl("path", { d: `M${x0},${y + 8}H${x0 + w - r}q${r},0 ${r},${r}V${y + 26 - r}q0,${r} -${r},${r}H${x0}Z`, fill: mcol(o) }, svg);
      x0 += w + 2;
    });
    svgAmount(svg, x0 + 6, y + 21, eur(d.t), emojis(d.t), { class: "mono ink" });
    const hit = svgEl("rect", { x: 0, y, width: W, height: rowH, fill: "transparent" }, svg);
    hover(hit, d.p, () => parts.map(([o, v]) => ({ label: MEMBERS[o], value: tipAmounts().eur(v, 2), color: mcol(o) })));
  });
  box.replaceChildren(svg);
}

/* ---------- category page ---------- */
// Monthly bars of one category, stacked by who paid.
export function categoryTrend(box: HTMLElement, input: ChartInput, go: Go) {
  const { eur, short } = formatAmounts(false);
  const cat = input.category,
    MONTHS = months(input);
  const all = scoped(input, true).filter((t) => t.flow === "expense" && t.category === cat);
  const rows = MONTHS.map((m) => ({
    m,
    parts: WHO.map((o) => [o, Math.max(0, -sum(all.filter((t) => t.owner === o && t.date.startsWith(m))))] as const),
  }));
  const W = Math.max(320, box.clientWidth),
    H = W < 500 ? 176 : 220,
    M = { t: 18, r: 4, b: 24, l: 48 };
  const x = d3
    .scaleBand()
    .domain(MONTHS)
    .range([M.l, W - M.r])
    .padding(0.28);
  const y = d3
    .scaleLinear()
    .domain([0, d3.max(rows, (r) => d3.sum(r.parts, (p) => p[1])) || 1])
    .nice()
    .range([H - M.b, M.t]);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": `${cat} by month` });
  for (const tk of y.ticks(4)) {
    svgEl("line", { x1: M.l, x2: W - M.r, y1: y(tk), y2: y(tk), stroke: css("--border") }, svg);
    svgAmount(svg, M.l - 8, y(tk) + 4, eur(tk), emojis(tk), { "text-anchor": "end", class: "mono", style: "font-size:11px" });
  }
  const bw = Math.min(28, x.bandwidth());
  // Keep the selected month labelled even when the axis only fits every other name.
  const step = x.step();
  const interval = Math.ceil(23 / step);
  const selected = MONTHS.indexOf(input.period);
  for (const [index, r] of rows.entries()) {
    const x0 = x(r.m) + (x.bandwidth() - bw) / 2,
      on = input.period === "all" || input.period === r.m;
    const parts = r.parts.filter((p) => p[1] > 0.5);
    let b = 0;
    parts.forEach(([o, v], i) => {
      const yTop = y(b + v),
        yBot = y(b) - (i ? 2 : 0),
        hgt = Math.max(0.5, yBot - yTop),
        rad = i === parts.length - 1 ? Math.min(4, hgt) : 0;
      svgEl(
        "path",
        {
          d: `M${x0},${yBot}V${yTop + rad}q0,-${rad} ${rad},-${rad}H${x0 + bw - rad}q${rad},0 ${rad},${rad}V${yBot}Z`,
          fill: mcol(o),
          opacity: on ? 1 : 0.3,
        },
        svg,
      );
      b += v;
    });
    if (b > 0.5 && x.bandwidth() > 34)
      svgAmount(svg, x(r.m) + x.bandwidth() / 2, y(b) - 5, short(b), emojis(b), {
        "text-anchor": "middle",
        class: "mono" + (on ? " ink" : ""),
        style: "font-size:10px",
      });
    const center = x(r.m) + x.bandwidth() / 2;
    if ((index - Math.max(0, selected)) % interval === 0)
      svgText(svg, center, H - 6, monthShort(r.m).slice(0, 3), {
        "text-anchor": "middle",
        class: selected === index ? "ink" : "",
        style: selected === index ? "font-size:11px;font-weight:700" : "font-size:11px",
      });
    const hit = svgEl(
      "rect",
      {
        x: center - step / 2,
        y: M.t,
        width: step,
        height: H - M.t,
        fill: "transparent",
        class: "hit",
        tabindex: 0,
        role: "button",
        "aria-pressed": String(input.period === r.m),
        "aria-label": monthShort(r.m, "long"),
      },
      svg,
    );
    hover(
      hit,
      () => `${monthShort(r.m, "long")} · ${tipAmounts().eur(b, 2)}`,
      () => parts.map(([o, v]) => ({ label: MEMBERS[o], value: tipAmounts().eur(v, 2), color: mcol(o) })),
    );
    const open = () => {
      hideTip();
      go(categoryHref(cat, input.period === r.m ? "all" : r.m, input.place));
    };
    click(hit, open);
    hit.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open();
    });
  }
  box.replaceChildren(svg);
}

// A category card's bar per month, against the monthly average.
export function spark(box: HTMLElement, input: ChartInput, go: Go) {
  const cat = input.category,
    color = categoryColor(cat, input.theme),
    MONTHS = months(input);
  const per = new Map(
    d3.rollups(
      scoped(input, true).filter((t) => t.flow === "expense" && t.category === cat),
      (v) => -sum(v),
      (t) => t.date.slice(0, 7),
    ),
  );
  const avg = d3.sum(MONTHS, (m) => per.get(m) || 0) / MONTHS.length;
  const pmax = d3.max(MONTHS, (m) => per.get(m) || 0) || 1;
  box.style.setProperty("--avg", Math.min(100, (avg / pmax) * 100) + "%");
  box.replaceChildren(
    ...MONTHS.map((m) => {
      const i = el("i", input.period !== "all" && input.period !== m ? "off" : "");
      i.style.height = Math.max(2, ((per.get(m) || 0) / pmax) * 100) + "%";
      i.style.background = (per.get(m) || 0) > 0 ? color : css("--border");
      i.addEventListener("pointermove", (ev) =>
        showTip(ev, `${cat} · ${monthShort(m, "long")}`, [{ label: "spent", value: tipAmounts().eur(per.get(m) || 0, 2) }]),
      );
      i.addEventListener("pointerleave", hideTip);
      const open = () => {
        hideTip();
        go(categoryHref(cat, input.period === m ? "all" : m));
      };
      i.tabIndex = 0;
      i.setAttribute("role", "link");
      i.setAttribute("aria-label", `${cat} in ${monthShort(m, "long")}`);
      i.addEventListener("click", open);
      i.addEventListener("keydown", (e) => {
        if (e.key === "Enter") open();
      });
      return i;
    }),
  );
}

/* ---------- net worth ---------- */
const dayShort = dateFormat({ day: "numeric", month: "short", timeZone: "UTC" });
const dayLong = dateFormat({ weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// The family total by day, a line over the days the balances were read. Needs two days or more.
export function netWorthChart(box: HTMLElement, history: ReadonlyArray<NetWorthDay>) {
  const { short } = formatAmounts(false);
  const days = [...history].sort((a, b) => a.day.localeCompare(b.day)).map((d) => ({ ...d, at: Date.parse(d.day + "T00:00:00Z") }));
  const first = days[0],
    last = days.at(-1);
  if (!first || !last || first.at === last.at) return;
  const W = Math.max(320, box.clientWidth),
    H = 240,
    M = { t: 14, r: 14, b: 26, l: 60 };
  const low = Math.min(...days.map((d) => d.eur)),
    high = Math.max(...days.map((d) => d.eur)),
    pad = Math.max(1, (high - low) * 0.1);
  const x = d3
    .scaleLinear()
    .domain([first.at, last.at])
    .range([M.l, W - M.r]);
  const y = d3
    .scaleLinear()
    .domain([low - pad, high + pad])
    .nice()
    .range([H - M.b, M.t]);
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": `Net worth from ${dayShort(new Date(first.at))} to ${dayShort(new Date(last.at))}`,
  });
  for (const tk of y.ticks(4)) {
    svgEl("line", { x1: M.l, x2: W - M.r, y1: y(tk), y2: y(tk), stroke: css(tk === 0 ? "--muted-fg" : "--border") }, svg);
    svgAmount(svg, M.l - 8, y(tk) + 4, short(tk), emojis(tk), { "text-anchor": "end", class: "mono", style: "font-size:11px" });
  }
  const labels = Math.max(2, Math.min(days.length, Math.floor((W - M.l - M.r) / 90)));
  const shown = new Set(Array.from({ length: labels }, (_, i) => Math.round((i * (days.length - 1)) / (labels - 1))));
  for (const i of shown) {
    const anchor = i === 0 ? "start" : i === days.length - 1 ? "end" : "middle";
    svgText(svg, x(days[i].at), H - 6, dayShort(new Date(days[i].at)), { "text-anchor": anchor });
  }
  const line = days.map((d, i) => `${i ? "L" : "M"}${x(d.at)},${y(d.eur)}`).join("");
  svgEl("path", { d: line, fill: "none", stroke: css("--flow"), "stroke-width": 2, "stroke-linejoin": "round" }, svg);
  svgEl("circle", { cx: x(last.at), cy: y(last.eur), r: 3.5, fill: css("--flow") }, svg);
  const guide = svgEl("line", { y1: M.t, y2: H - M.b, stroke: css("--muted-fg"), "stroke-dasharray": "3 3", visibility: "hidden" }, svg);
  const dot = svgEl("circle", { r: 4.5, fill: css("--bg"), stroke: css("--flow"), "stroke-width": 2, visibility: "hidden" }, svg);
  const hit = svgEl("rect", { x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b, fill: "transparent" }, svg);
  hit.addEventListener("pointermove", (ev) => {
    const at = svg.getBoundingClientRect(),
      px = (ev.clientX - at.left) * (W / at.width);
    const near = days.reduce((best, d) => (Math.abs(x(d.at) - px) < Math.abs(x(best.at) - px) ? d : best));
    guide.setAttribute("x1", String(x(near.at)));
    guide.setAttribute("x2", String(x(near.at)));
    dot.setAttribute("cx", String(x(near.at)));
    dot.setAttribute("cy", String(y(near.eur)));
    guide.setAttribute("visibility", "visible");
    dot.setAttribute("visibility", "visible");
    showTip(ev, dayLong(new Date(near.at)), [{ label: "net worth", value: tipAmounts().eur(near.eur, 2) }]);
  });
  hit.addEventListener("pointerleave", () => {
    guide.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
    hideTip();
  });
  box.replaceChildren(svg);
}

/* ---------- this month's forecast ---------- */
const monthDay = dateFormat({ weekday: "short", day: "numeric", month: "long", timeZone: "UTC" });

// This month's spending day by day, and where it is heading: the recorded line so far, then the median of the
// simulated months through a band of the likely ones, with last month aligned by calendar day.
export function forecastChart(box: HTMLElement, input: ChartInput, go: Go) {
  const { short, tick } = formatAmounts(false);
  const f = spendingChartFor(input.data, input.member, input.period);
  const end = f.cone.at(-1);
  const lastDay = Math.max(f.days, f.previousActual.length);
  const low = Math.min(0, ...f.actual, ...f.previousActual, ...f.cone.map((p) => p.lo));
  const high = Math.max(0, ...f.actual, ...f.previousActual, ...f.cone.map((p) => p.hi));
  if (high - low < 0.005) {
    box.replaceChildren(el("p", "note", "No spending recorded."));
    return;
  }
  const W = Math.max(1, box.clientWidth),
    H = 280,
    M = { t: 18, r: 12, b: 24, l: 48 };
  const x = d3
    .scaleLinear()
    .domain([0, lastDay])
    .range([M.l, W - M.r]);
  const y = d3
    .scaleLinear()
    .domain([low * 1.06, high * 1.06])
    .nice()
    .range([H - M.b, M.t]);
  const comparison = f.previousActual.length ? monthShort(f.previousMonth, "long") : "";
  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-label": `Spending in ${monthShort(f.month, "long")}, day by day, ${end && end.day > f.recordedDay ? "with the month-end forecast" : "as recorded"}${comparison ? ` and recorded spending for ${comparison}` : ""}`,
  });
  for (const tk of y.ticks(4)) {
    svgEl("line", { x1: M.l, x2: W - M.r, y1: y(tk), y2: y(tk), stroke: css("--border") }, svg);
    svgAmount(svg, M.l - 8, y(tk) + 4, tick(tk), emojis(tk), { "text-anchor": "end", class: "mono", style: "font-size:11px" });
  }
  const step = (W - M.l - M.r) / lastDay;
  for (let d = 1; d <= lastDay; d++)
    if (d === 1 || d % 5 === 0) svgText(svg, x(d), H - 6, String(d), { "text-anchor": "middle", style: "font-size:11px" });
  if (comparison) {
    const line = f.previousActual.map((total, i) => `L${x(i + 1)},${y(total)}`).join("");
    svgEl(
      "path",
      {
        d: `M${x(0)},${y(0)}${line}`,
        fill: "none",
        stroke: css("--muted-fg"),
        "stroke-width": 1.5,
        "stroke-dasharray": "1 4",
        "stroke-linecap": "round",
      },
      svg,
    );
  }
  // The cone: the median of the simulated months dashed through the band of the likely ones.
  if (end && end.day > f.recordedDay) {
    const up = f.cone.map((p, i) => `${i ? "L" : "M"}${x(p.day)},${y(p.hi)}`).join("");
    const down = [...f.cone]
      .reverse()
      .map((p) => `L${x(p.day)},${y(p.lo)}`)
      .join("");
    svgEl("path", { d: `${up}${down}Z`, fill: css("--flow"), opacity: 0.13 }, svg);
    const mid = f.cone.map((p, i) => `${i ? "L" : "M"}${x(p.day)},${y(p.mid)}`).join("");
    svgEl("path", { d: mid, fill: "none", stroke: css("--flow"), "stroke-width": 1.5, "stroke-dasharray": "5 4", opacity: 0.9 }, svg);
    svgEl("circle", { cx: x(end.day), cy: y(end.mid), r: 3, fill: css("--flow") }, svg);
    const above = y(end.mid) - 12 >= M.t + 12,
      ly = above ? y(end.mid) - 12 : y(end.mid) + 18;
    svgAmount(svg, x(end.day) - 2, ly, short(end.mid), emojis(end.mid), {
      "text-anchor": "end",
      class: "mono ink",
      style: `font-weight:600;paint-order:stroke;stroke:${css("--bg")};stroke-width:4px;stroke-linejoin:round`,
    });
  }
  // The recorded line, with the area under it, ending where the bank feeds ended.
  if (f.actual.length > 0) {
    const line = f.actual.map((v, i) => `${i ? "L" : "M"}${x(i + 1)},${y(v)}`).join("");
    svgEl(
      "path",
      {
        d: `${line}L${x(f.actual.length)},${y(0)}L${x(0)},${y(0)}Z`,
        fill: css("--flow"),
        opacity: 0.08,
      },
      svg,
    );
    svgEl(
      "path",
      {
        d: line,
        fill: "none",
        stroke: css("--flow"),
        "stroke-width": 2,
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      },
      svg,
    );
    svgEl(
      "circle",
      {
        cx: x(f.actual.length),
        cy: y(f.actual[f.actual.length - 1]),
        r: 3.5,
        fill: css("--flow"),
      },
      svg,
    );
  }
  // Where today sits, when the feeds have not caught up with it.
  if (f.todayDay > f.recordedDay && f.todayDay < f.days) {
    svgEl(
      "line",
      { x1: x(f.todayDay), x2: x(f.todayDay), y1: M.t, y2: H - M.b, stroke: css("--muted-fg"), "stroke-dasharray": "3 3" },
      svg,
    );
    svgText(svg, x(f.todayDay) + 4, M.t + 10, "Today", { style: `fill:${css("--muted-fg")};font-size:11px` });
  }
  // Hovering reads one day; clicking opens the month's own page.
  const guide = svgEl("line", { y1: M.t, y2: H - M.b, stroke: css("--muted-fg"), "stroke-dasharray": "3 3", visibility: "hidden" }, svg);
  const dot = svgEl("circle", { r: 4.5, fill: css("--bg"), stroke: css("--flow"), "stroke-width": 2, visibility: "hidden" }, svg);
  const hit = svgEl("rect", { x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b, fill: "transparent", class: "hit" }, svg);
  hit.addEventListener("pointermove", (ev) => {
    const at = svg.getBoundingClientRect(),
      px = (ev.clientX - at.left) * (W / at.width);
    const day = Math.max(1, Math.min(lastDay, Math.round((px - M.l) / step)));
    const rows: Array<TipRow> = [];
    if (day <= f.actual.length) {
      const total = f.actual[day - 1];
      rows.push(
        { label: "spent that day", value: tipAmounts().eur(total - (f.actual[day - 2] ?? 0), 2) },
        { label: "total by then", value: tipAmounts().eur(total, 2) },
      );
    }
    const p = f.cone[day - f.recordedDay];
    if (day > f.recordedDay && p) {
      rows.push(
        { label: "forecast median", value: tipAmounts().eur(p.mid, 2) },
        { label: "likely between", value: `${tipAmounts().eur(p.lo)} – ${tipAmounts().eur(p.hi)}` },
        ...f.scheduled.filter((s) => s.day === day).map((s) => ({ label: `${s.brand}, due`, value: tipAmounts().eur(s.amount, 2) })),
      );
    }
    if (day <= f.previousActual.length) {
      rows.push({ label: `${comparison} by day ${day}`, value: tipAmounts().eur(f.previousActual[day - 1], 2) });
    }
    const value = p?.mid ?? f.actual[day - 1] ?? f.previousActual[day - 1];
    if (value === undefined) {
      guide.setAttribute("visibility", "hidden");
      dot.setAttribute("visibility", "hidden");
      hideTip();
      return;
    }
    guide.setAttribute("x1", String(x(day)));
    guide.setAttribute("x2", String(x(day)));
    dot.setAttribute("cx", String(x(day)));
    dot.setAttribute("cy", String(y(value)));
    guide.setAttribute("visibility", "visible");
    dot.setAttribute("visibility", "visible");
    const month = day > f.days ? f.previousMonth : f.month;
    showTip(ev, monthDay(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, day))), rows);
  });
  hit.addEventListener("pointerleave", () => {
    guide.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
    hideTip();
  });
  click(hit, () => {
    hideTip();
    go(monthHref(f.month));
  });
  box.replaceChildren(svg);
}
