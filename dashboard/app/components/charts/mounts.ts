// Hosts for the d3 charts and the Leaflet map. Each draws its chart from the page's selection, draws it again when
// the selection or the window width changes, and reports the links its marks open. A chart draws only while its page
// shows; a kept page's chart keeps what it drew and redraws what changed once the page shows again.
import { type Accessor, createEffect } from "solid-js";
import type { Member } from "#domain/Member.ts";
import type { NetWorthDay } from "#domain/NetWorth.ts";
import type { Theme } from "#domain/Theme.ts";
import type { DashboardData } from "#domain/contracts.ts";
import {
  butterfly,
  categoryTrend,
  type ChartInput,
  flowChart,
  forecastChart,
  incomeChart,
  incomeMonthly,
  monthly,
  netWorthChart,
  pairChart,
  spark,
  whoMonthly,
} from "./charts.ts";
import { hideTip } from "./draw.ts";
import { loadD3, loadMap } from "./libs.ts";
import { spendMap } from "./map.ts";

// `data` is the dashboard query's value, compared by identity: a new value means the data was loaded again.
export interface ChartArgs {
  readonly data: DashboardData;
  readonly member: Member;
  readonly period: string;
  readonly theme: Theme;
  readonly category: string;
  readonly place: string;
}

interface Chart<A> {
  readonly draw: (input: A) => void;
  // Called on every resize while the chart shows, and when a kept page shows it again.
  readonly resized?: () => void;
}

/** A kind of chart: whether two args draw the same chart, and how to make one on a node. */
export interface ChartKind<A> {
  readonly same: (a: A, b: A) => boolean;
  // Loads the libraries the chart draws with, if they are not in yet; it draws once they are.
  readonly load: () => Promise<void> | undefined;
  readonly start: (node: HTMLElement, emit: (value: string) => void, first: A) => Chart<A>;
}

const sameArgs = (a: ChartArgs, b: ChartArgs) =>
  a.data === b.data &&
  a.member === b.member &&
  a.period === b.period &&
  a.theme === b.theme &&
  a.category === b.category &&
  a.place === b.place;

// Charts asked to draw wait for the next frame. Those on screen draw in that frame: an observer keeps whether each
// shown chart is on screen, and the frame reads where a chart is itself only the first time it draws. The others draw after it from the top of the page, in tasks of up to
// 50 ms, so the top shows first and the page answers input while the rest draw.
interface Job {
  readonly node: HTMLElement;
  readonly run: () => void;
  cancelled?: boolean;
}
const asked: Array<Job> = [];
// The charts off screen, in page order.
const below: Array<Job> = [];
const drawBelow = () => {
  const end = performance.now() + 50;
  while (below.length && performance.now() < end) below.shift()!.run();
  if (below.length) setTimeout(drawBelow);
};
const onScreen = new WeakMap<Element, boolean>();
let watcher: IntersectionObserver | undefined;
const unwatch = (node: HTMLElement) => {
  watcher?.unobserve(node);
  onScreen.delete(node);
};
const sort = () => {
  const jobs = asked.splice(0);
  const shown = jobs.map(({ node }) => {
    const known = onScreen.get(node);
    if (known !== undefined) return known;
    watcher ??= new IntersectionObserver((entries) => {
      for (const entry of entries) onScreen.set(entry.target, entry.isIntersecting);
    });
    watcher.observe(node);
    const { top, bottom } = node.getBoundingClientRect();
    return top < innerHeight && bottom > 0;
  });
  const wasEmpty = !below.length;
  jobs.forEach((job, i) => {
    if (shown[i]) return;
    const next = below.findIndex((other) => job.node.compareDocumentPosition(other.node) & Node.DOCUMENT_POSITION_FOLLOWING);
    below.splice(next < 0 ? below.length : next, 0, job);
  });
  if (wasEmpty && below.length) setTimeout(drawBelow);
  jobs.forEach((job, i) => {
    if (shown[i] && !job.cancelled) job.run();
  });
};
function schedule(node: HTMLElement, run: () => void): () => void {
  if (!asked.length) requestAnimationFrame(sort);
  const job: Job = { node, run };
  asked.push(job);
  return () => {
    job.cancelled = true;
    for (const list of [asked, below]) {
      const i = list.indexOf(job);
      if (i >= 0) list.splice(i, 1);
    }
  };
}

/**
 * A ref that hosts a chart on its element while `shown` is true, drawn from `args`. app.html drew every chart again
 * when the window grew or shrank by more than 30 pixels, and once the fonts were in.
 */
export function chart<A>(kind: ChartKind<A>, shown: Accessor<boolean>, args: Accessor<A>, emit: (value: string) => void = () => {}) {
  let node!: HTMLElement;
  let made: Chart<A> | undefined;
  let drawnArgs: A | undefined;
  let drawnWidth = innerWidth;
  let current: A | undefined;
  let live = false;
  let cancel = () => {};
  const plan = (job: () => void) => {
    cancel();
    cancel = schedule(node, job);
  };

  const draw = (force: boolean) => {
    if (!live || current === undefined) return;
    const loading = kind.load();
    if (loading) {
      void loading.then(() => plan(() => draw(false)));
      return;
    }
    if (!force && drawnArgs !== undefined && kind.same(drawnArgs, current) && Math.abs(innerWidth - drawnWidth) <= 30) return;
    made ??= kind.start(node, emit, current);
    made.draw(current);
    drawnArgs = current;
    drawnWidth = innerWidth;
  };
  const redraw = () => draw(true);
  const resized = () => {
    made?.resized?.();
    if (Math.abs(innerWidth - drawnWidth) > 30) redraw();
  };

  createEffect(shown, (on) => {
    if (!on) return;
    live = true;
    addEventListener("resize", resized);
    made?.resized?.();
    // Once the fonts are in, as they are after the first page, the first draw already used them. Otherwise the chart
    // draws again with them.
    if (document.fonts?.status !== "loaded")
      void document.fonts?.ready.then(() => {
        if (live) plan(redraw);
      });
    return () => {
      live = false;
      cancel();
      unwatch(node);
      removeEventListener("resize", resized);
      hideTip();
    };
  });
  // The charts read the theme's colours from CSS, and <html> gets the new data-theme in the same update, so the
  // redraw waits for a frame anyway.
  createEffect(
    () => (shown() ? args() : undefined),
    (next) => {
      if (next === undefined) return;
      current = next;
      void kind.load();
      plan(() => draw(false));
    },
  );
  return (element: HTMLElement) => {
    node = element;
  };
}

const drawn = (draw: (node: HTMLElement, input: ChartInput, emit: (value: string) => void) => void): ChartKind<ChartArgs> => ({
  same: sameArgs,
  load: loadD3,
  start: (node, emit) => ({ draw: (input) => draw(node, input, emit) }),
});

// Each of these reports the href of the page a click opens.
export const DrawFlow = drawn(flowChart);
export const DrawPair = drawn(pairChart);
export const DrawButterfly = drawn(butterfly);
export const DrawWhoMonthly = drawn(whoMonthly);
export const DrawMonthly = drawn(monthly);
export const DrawIncomeMonthly = drawn(incomeMonthly);
export const DrawIncome = drawn(incomeChart);
export const DrawCategoryTrend = drawn(categoryTrend);
export const DrawSpark = drawn(spark);
export const DrawForecast = drawn(forecastChart);
export const DrawMap: ChartKind<ChartArgs> = {
  same: sameArgs,
  load: loadMap,
  start: (node, emit, first) => spendMap(node, first.theme === "dark", emit),
};

// The family total by day. `history` is compared by identity, so loading the balances again draws it again.
export interface NetWorthArgs {
  readonly history: ReadonlyArray<NetWorthDay>;
  readonly theme: Theme;
}
export const DrawNetWorth: ChartKind<NetWorthArgs> = {
  same: (a, b) => a.history === b.history && a.theme === b.theme,
  load: loadD3,
  start: (node) => ({ draw: ({ history }) => netWorthChart(node, history) }),
};
