// An amount's two readings, so private mode is one attribute change on <html>, not a re-render of the page.
import { createMemo, For, Show } from "solid-js";
import type { Amount } from "#domain/format.ts";

export const Dual = (props: { readonly a: Amount }) => (
  <span class="am">
    <span class="am-r">{props.a[0]}</span>
    <span class="am-m">{props.a[1]}</span>
  </span>
);

/** Joins neighbouring strings, so each run of text is one text node, as the page always rendered it. */
export function joinText<T>(parts: ReadonlyArray<T | string | boolean | null | undefined>): Array<T | string> {
  const out: Array<T | string> = [];
  for (const part of parts) {
    if (part === null || part === undefined || part === false || part === true) continue;
    const last = out.at(-1);
    if (typeof part === "string" && typeof last === "string") out[out.length - 1] = last + part;
    else out.push(part);
  }
  return out;
}

// A text with amounts in it: strings render as themselves, amounts as their two readings. Each part keeps its
// nodes when the text changes, so a new number is a text update, not new spans.
export const DualText = (props: { readonly parts: ReadonlyArray<string | Amount> }) => (
  <span class="am-t">
    <For each={joinText(props.parts)} keyed={false}>
      {(part) => {
        const text = createMemo(() => {
          const value = part();
          return typeof value === "string" ? value : undefined;
        });
        return (
          <Show when={text() === undefined} fallback={text()}>
            <Dual a={part() as Amount} />
          </Show>
        );
      }}
    </For>
  </span>
);
