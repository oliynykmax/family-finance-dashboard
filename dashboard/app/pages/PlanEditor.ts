// One month's plan as Planning edits it: the plan it loaded or last saved, the fields and items typed since, and how
// the last save went. Planning keeps one per month it has shown, so a draft stays with its month when the month
// changes, and a save that answers after a switch lands in the month it was for.
import { type Accessor, createMemo, createSignal } from "solid-js";
import { changesOf, type ItemDraft, itemChangesOf, type MonthPlan } from "#domain/Planning.ts";
import type { Query } from "#queries/DashboardData.ts";
import { savePlan } from "#queries/Plans.ts";

// "saved" shows for a moment after a save, then the save bar goes away. `stale` is the month it now is on the server
// when this month ended while the page was open.
export type Status = "idle" | "saving" | "saved" | "failed" | { readonly stale: string };

const SAVED_FOR = 1500;

export type StatusEvent = "typed" | "discarded" | "saving" | "saved" | "savedShown" | "failed" | { readonly stale: string };

/**
 * Where a save status goes on an event. A keystroke or a discard clears a finished save's message (a failure too),
 * but not a running save. `stale` stays: the month has ended, so its plan can no longer change.
 */
export function nextStatus(status: Status, event: StatusEvent): Status {
  if (typeof status === "object") return status;
  switch (event) {
    case "typed":
    case "discarded":
      return status === "saving" ? status : "idle";
    case "savedShown":
      return status === "saved" ? "idle" : status;
    case "saving":
      return "saving";
    default:
      return status === "saving" ? event : status;
  }
}

export interface PlanEditor {
  readonly month: string;
  // Months before the current one keep the plan they had.
  readonly editable: boolean;
  readonly query: Query<MonthPlan>;
  // What the last save answered, else what loaded: undefined until the month's plan is in.
  readonly plan: Accessor<MonthPlan | undefined>;
  readonly drafts: Accessor<ReadonlyMap<string, string>>;
  readonly itemDrafts: Accessor<ReadonlyMap<string, ItemDraft>>;
  readonly status: Accessor<Status>;
  readonly saved: Accessor<ReadonlyMap<string, number>>;
  readonly edits: Accessor<
    ReturnType<typeof changesOf> & { items: ReturnType<typeof itemChangesOf>["items"]; invalidItems: string[]; count: number }
  >;
  readonly invalidCount: () => number;
  readonly locked: () => boolean;
  readonly type: (category: string, text: string) => void;
  readonly typeItem: (item: ItemDraft, change: Partial<ItemDraft>) => void;
  readonly addItem: (category: string) => string;
  readonly discard: () => void;
  readonly save: () => Promise<void>;
}

/** Call inside the owner the editor should live as long as. */
export function planEditor(month: string, query: Query<MonthPlan>, editable: boolean): PlanEditor {
  const [stored, setStored] = createSignal<MonthPlan>();
  const plan = () => stored() ?? query.value();
  // The fields typed into since the last save, by category. An empty field clears the plan.
  const [drafts, setDrafts] = createSignal<ReadonlyMap<string, string>>(new Map());
  // The items added, typed into or removed since the last save, by id.
  const [itemDrafts, setItemDrafts] = createSignal<ReadonlyMap<string, ItemDraft>>(new Map());
  const [status, setStatus] = createSignal<Status>("idle");
  const step = (event: StatusEvent) => setStatus((now) => nextStatus(now, event));
  const saved = createMemo(() => new Map((plan()?.plans ?? []).map((p) => [p.category, p.cents])));
  const edits = createMemo(() => {
    const plans = changesOf(saved(), drafts());
    const items = itemChangesOf(plan()?.items ?? [], itemDrafts());
    return { ...plans, items: items.items, invalidItems: items.invalid, count: plans.changes.length + items.items.length };
  });
  const invalidCount = () => edits().invalid.length + edits().invalidItems.length;
  const locked = () => !editable || status() === "saving" || typeof status() === "object";
  return {
    month,
    editable,
    query,
    plan,
    drafts,
    itemDrafts,
    status,
    saved,
    edits,
    invalidCount,
    locked,
    type: (category, text) => {
      setDrafts((prev) => new Map(prev).set(category, text));
      step("typed");
    },
    typeItem: (item, change) => {
      setItemDrafts((prev) => new Map(prev).set(item.id, { ...(prev.get(item.id) ?? item), ...change }));
      step("typed");
    },
    addItem: (category) => {
      const id = crypto.randomUUID();
      setItemDrafts((prev) => new Map(prev).set(id, { category, id, name: "", amount: "" }));
      step("typed");
      return id;
    },
    discard: () => {
      setDrafts(new Map());
      setItemDrafts(new Map());
      step("discarded");
    },
    save: async () => {
      const { changes, items, count } = edits();
      if (invalidCount() || !count || locked()) return;
      step("saving");
      try {
        const result = await savePlan(month, changes, items);
        if ("stale" in result) return void step({ stale: result.stale });
        // The fields are locked while a save runs, so every draft is in what it saved.
        setStored(result.saved);
        setDrafts(new Map());
        setItemDrafts(new Map());
        step("saved");
        setTimeout(() => step("savedShown"), SAVED_FOR);
      } catch {
        step("failed");
      }
    },
  };
}
