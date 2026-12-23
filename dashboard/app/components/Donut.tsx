// This month's spending as a donut, with a legend that lists every category and opens its page.
import { createMemo, createSignal, For, Show } from "solid-js";
import { categoryColor } from "#domain/categories.ts";
import { type Amount, amount, formatAmounts } from "#domain/format.ts";
import type { Theme } from "#domain/Theme.ts";
import { categoryHref } from "../routes.ts";
import { Dual } from "./Amount.tsx";
import { hideTip, privateMode, showTip } from "./charts/draw.ts";

/** One category's spending this month. */
export interface MonthSlice {
  readonly category: string;
  readonly amount: number;
}

// The ring in a 240-unit square, so the donut scales with its box instead of measuring it.
const SIDE = 240;
const OUTER = SIDE / 2 - 4;
const INNER = OUTER * 0.62;
const TURN = Math.PI * 2;
// The gap between two slices, in radians; a thin slice keeps a third of its own width as gap.
const GAP = 0.016;
// How far a pointed slice steps out of the ring, in the viewBox's units.
const LIFT = 4;

const at = (radius: number, angle: number) => `${radius * Math.sin(angle)} ${-radius * Math.cos(angle)}`;

// A ring's piece, from angle `a0` to `a1`, both clockwise from 12 o'clock.
const sector = (a0: number, a1: number) => {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${at(OUTER, a0)}A${OUTER} ${OUTER} 0 ${large} 1 ${at(OUTER, a1)}L${at(INNER, a1)}A${INNER} ${INNER} 0 ${large} 0 ${at(INNER, a0)}Z`;
};

interface Arc {
  readonly category: string;
  readonly amount: number;
  readonly share: number;
  readonly color: string;
  readonly d: string;
  // The slice's whole share of the turn, gaps included, so the gaps point at the slice either side of them.
  readonly from: number;
  readonly to: number;
  // The way the slice steps out of the ring along its own middle, so a pointed slice shows which one it is.
  readonly lift: string;
}

const percentage = (share: number) => (share * 100 >= 1 ? Math.round(share * 100) + "%" : "<1%");

type RingEvent = (PointerEvent | MouseEvent) & { readonly currentTarget: SVGSVGElement };

/**
 * The month's categories as slices of a donut, biggest first, each in its category's colour. The legend names every
 * one with its amount and share; pointing at a slice or a row dims the rest, and either opens the category's page.
 */
export function CategoryDonut(props: {
  readonly rows: ReadonlyArray<MonthSlice>;
  readonly period: string;
  readonly theme: Theme;
  readonly go: (href: string) => void;
}) {
  const [hovered, setHovered] = createSignal<string | undefined>();
  const arcs = createMemo<ReadonlyArray<Arc>>(() => {
    const sum = props.rows.reduce((total, row) => total + row.amount, 0) || 1;
    let from = 0;
    return props.rows.map((row) => {
      const to = from + (row.amount / sum) * TURN;
      const gap = Math.min(GAP, (to - from) / 3);
      const mid = (from + to) / 2;
      const arc = {
        category: row.category,
        amount: row.amount,
        share: row.amount / sum,
        color: categoryColor(row.category, props.theme),
        d: sector(from + gap, to - gap),
        from,
        to,
        lift: `translate(${Math.sin(mid) * LIFT}px, ${-Math.cos(mid) * LIFT}px)`,
      };
      from = to;
      return arc;
    });
  });
  const total = createMemo<Amount>(() =>
    amount(
      arcs().reduce((sum, arc) => sum + arc.amount, 0),
      0,
    ),
  );
  // The slice under the pointer, read from its angle and distance to the ring rather than from the shape under the
  // cursor: a pointed slice steps out of the ring, and a shape that moves out from under the pointer would flicker.
  const sliceAt = (event: RingEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    const scale = box.width / SIDE || 1;
    const x = (event.clientX - box.left - box.width / 2) / scale;
    const y = (event.clientY - box.top - box.height / 2) / scale;
    const radius = Math.hypot(x, y);
    if (radius < INNER || radius > OUTER + LIFT + 2) return undefined;
    const angle = (Math.atan2(x, -y) + TURN) % TURN;
    return arcs().find((arc) => angle >= arc.from && angle < arc.to);
  };
  const open = (category: string) => {
    hideTip();
    props.go(categoryHref(category, props.period));
  };
  return (
    <div class="month-donut" id="current-donut">
      {/* Every number here is in the legend and the graph above, so the drawing is for the eye only. */}
      <svg
        viewBox={`${-SIDE / 2} ${-SIDE / 2} ${SIDE} ${SIDE}`}
        aria-hidden="true"
        onPointerMove={(event) => {
          const arc = sliceAt(event);
          setHovered(arc?.category);
          if (!arc) return hideTip();
          showTip(event, arc.category, [
            { label: `${percentage(arc.share)} of spending`, value: formatAmounts(privateMode()).eur(arc.amount, 2), color: arc.color },
          ]);
        }}
        onPointerLeave={() => {
          setHovered(undefined);
          hideTip();
        }}
        onClick={(event) => {
          const arc = sliceAt(event);
          if (arc) open(arc.category);
        }}
      >
        <Show
          when={arcs().length > 1}
          fallback={<circle r={(INNER + OUTER) / 2} fill="none" stroke={arcs()[0]?.color} stroke-width={OUTER - INNER} />}
        >
          <For each={arcs()} keyed={(arc) => arc.category}>
            {(arc) => (
              <path
                d={arc().d}
                fill={arc().color}
                style={{ transform: hovered() === arc().category ? arc().lift : "" }}
                opacity={hovered() && hovered() !== arc().category ? 0.3 : 1}
              />
            )}
          </For>
        </Show>
        <text class="total am-r" text-anchor="middle" y="6">
          {total()[0]}
        </text>
        <text class="total am-m" text-anchor="middle" y="6">
          {total()[1]}
        </text>
        <text class="small" text-anchor="middle" y="26">
          total spent
        </text>
      </svg>
      <ul class="month-legend" id="current-categories" role="list">
        <For each={arcs()} keyed={(arc) => arc.category}>
          {(arc) => (
            <li>
              <a
                href={categoryHref(arc().category, props.period)}
                class={hovered() === arc().category ? "on" : undefined}
                onPointerEnter={() => setHovered(arc().category)}
                onPointerLeave={() => setHovered(undefined)}
              >
                <i style={{ background: arc().color }} />
                <span class="nm">{arc().category}</span>
                <span class="num">
                  <Dual a={amount(arc().amount, 2)} />
                </span>
                <span class="pc num">{percentage(arc().share)}</span>
              </a>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
