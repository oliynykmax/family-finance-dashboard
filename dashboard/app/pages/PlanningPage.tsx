import { type Accessor, createEffect, createMemo, createSignal, For, getOwner, onSettled, runWithOwner, Show, untrack } from "solid-js";
import { categoryColor } from "#domain/categories.ts";
import type { DashboardData } from "#domain/contracts.ts";
import { amount, monthLabel, monthName } from "#domain/format.ts";
import {
  budgetLevel,
  centsText,
  dailyAllowance,
  editorItems,
  type ItemDraft,
  monthPace,
  parseEuros,
  type PlanRow,
  planTable,
  shiftMonth,
  withItemChanges,
} from "#domain/Planning.ts";
import { monthSpending } from "#domain/Spending.ts";
import { Dual, DualText } from "#components/Amount.tsx";
import { Skeleton } from "#components/Static.tsx";
import { categoryHref } from "../routes.ts";
import { type AppState, PageFrame, type PageProps, whileShown } from "./frame.tsx";
import { type PlanEditor, planEditor } from "./PlanEditor.ts";

const euros = (cents: number) => amount(cents / 100, 2);

function rowNote(row: PlanRow) {
  if (row.planned === null) return row.actual ? [euros(row.actual), " spent · no plan"] : ["No plan"];
  if (row.planned === 0 && row.actual === 0) return ["Nothing to spend"];
  const spent = [euros(row.actual), " spent · "];
  if (row.left! < 0) return [...spent, euros(-row.left!), " over"];
  return row.left === 0 ? [...spent, "all spent"] : [...spent, euros(row.left!), " left"];
}

// A note on the items only when they and the amount set for the category disagree.
function itemsNote(row: PlanRow) {
  if (!row.unallocated) return null;
  return row.unallocated < 0 ? ["Items ", euros(-row.unallocated), " over budget"] : [euros(row.unallocated), " not in items"];
}

// The household's spending plan for the month in the address beside what Analytics counts as spent in it.
export function PlanningPage(props: PageProps & { readonly month: Accessor<string> }) {
  const { app, shown } = props;
  const owner = getOwner();
  const editors = new Map<string, PlanEditor>();
  const editorOf = (month: string) => {
    let editor = editors.get(month);
    if (!editor)
      editors.set(
        month,
        (editor = runWithOwner(owner, () => untrack(() => planEditor(month, app.plans(month), month >= app.today.slice(0, 7))))!),
      );
    return editor;
  };
  const editor = createMemo(() => editorOf(props.month()));
  const value = whileShown(shown, () => {
    const data = app.data.value(),
      now = editor();
    return data && now.plan() && { data, editor: now };
  });
  const planFailed = whileShown(shown, () => editor().query.failed());
  const failed = whileShown(shown, () => app.data.failed() || planFailed());
  // The months beside the shown one load as it shows, so stepping to them shows their plan at once.
  createEffect(
    () => (shown() && value() ? props.month() : null),
    (month) => {
      if (month) for (const by of [-1, 1]) app.plans(shiftMonth(month, by));
    },
  );
  onSettled(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      if ([...editors.values()].some((e) => e.edits().count || e.invalidCount())) event.preventDefault();
    };
    addEventListener("beforeunload", leaving);
    return () => removeEventListener("beforeunload", leaving);
  });
  return (
    <PageFrame
      page={props}
      value={value}
      failed={failed}
      loading={
        <>
          {planFailed() ? (
            <p class="note">
              Could not load the plan.{" "}
              <button
                class="textbtn"
                type="button"
                onClick={() =>
                  void editor()
                    .query.reload()
                    .catch(() => {})
                }
              >
                Try again
              </button>
            </p>
          ) : failed() ? null : (
            <Skeleton />
          )}
        </>
      }
    >
      {(value) => (
        <Show when={value().editor} keyed>
          {(editor: PlanEditor) => <MonthPlanView app={app} editor={editor} data={() => value().data} />}
        </Show>
      )}
    </PageFrame>
  );
}

function MonthPlanView(props: { readonly app: AppState; readonly editor: PlanEditor; readonly data: Accessor<DashboardData> }) {
  const { app, editor } = props;
  const { month, editable, edits, status, locked, invalidCount } = editor;
  const stale = () => {
    const now = status();
    return typeof now === "object" ? now.stale : null;
  };
  const spending = createMemo(() => monthSpending(props.data().model.txns, "all", month, app.today));
  const savedItems = () => editor.plan()?.items ?? [];
  const listed = createMemo(() => Map.groupBy(editorItems(savedItems(), editor.itemDrafts()), (item) => item.category));
  // The table follows what is typed, so the totals show a change before it is saved.
  const table = createMemo(() => {
    const shownPlans = new Map(editor.saved());
    for (const change of edits().changes)
      if (change.cents === null) shownPlans.delete(change.category);
      else shownPlans.set(change.category, change.cents);
    return planTable(props.data().model.spending, shownPlans, spending(), withItemChanges(savedItems(), edits().items));
  });
  const text = (category: string) => editor.drafts().get(category) ?? centsText(editor.saved().get(category));
  const addItem = (category: string) => {
    const id = editor.addItem(category);
    queueMicrotask(() => document.getElementById(`plan-item-${id}`)?.focus());
  };
  const message = createMemo(() => {
    const now = status();
    const { count, invalid, invalidItems } = edits();
    if (typeof now === "object")
      return `${monthName(month)} has ended, so its plan can no longer change. Reload to plan ${now.stale ? monthName(now.stale) : "the new month"}.`;
    if (invalid.length) return `Enter an amount in euros, like 120 or 120.50, for ${invalid.join(", ")}.`;
    if (invalidItems.length) {
      const categories = [...new Set(invalidItems.map((id) => editor.itemDrafts().get(id)!.category))];
      return `Give each item in ${categories.join(", ")} a name and an amount in euros, or remove it.`;
    }
    if (now === "saving") return "Saving…";
    if (now === "failed") return "Could not save. Your changes are kept.";
    if (now === "saved" && !count) return "Saved.";
    return count === 1 ? "1 unsaved change" : `${count} unsaved changes`;
  });
  const showActions = () => editable && (status() !== "idle" || edits().count > 0 || invalidCount() > 0);
  const known = createMemo(() => new Set(props.data().model.spending));
  const over = () => table().left !== null && table().left! < 0;
  // A category without a saved plan or saved item waits in its own card, so a row stays put while it is typed into.
  const unplanned = (category: string) => !editor.saved().has(category) && !savedItems().some((item) => item.category === category);
  const planned = createMemo(() => table().rows.filter((row) => !unplanned(row.category)));
  const rest = createMemo(() => table().rows.filter((row) => unplanned(row.category)));
  // Keep the category in its original group until Save, including when a draft changes the total.
  const unbudgetedSpending = createMemo(() => rest().filter((row) => row.actual !== 0));
  const other = createMemo(() => rest().filter((row) => row.actual === 0));
  // Reopen a month with drafts visible, then leave the disclosure under the user's control.
  const showDrafts = untrack(() => other().some(({ category }) => text(category) || listed().has(category)));
  const pace = (category: string) => monthPace(category, month, app.today);
  const changing = () => editable && !app.masked();
  const name = (category: string) => (
    <div class="plan-name">
      <i aria-hidden="true" style={{ background: categoryColor(category, app.theme()) }} />
      {known().has(category) ? <a href={categoryHref(category, month)}>{category}</a> : <span>{category}</span>}
    </div>
  );
  const itemsOf = (row: PlanRow): ReadonlyArray<ItemDraft> =>
    editable ? (listed().get(row.category) ?? []) : row.items.map((item) => ({ ...item, amount: centsText(item.cents) }));
  const AddItem = (p: { readonly category: string }) => (
    <Show when={changing()}>
      <button class="textbtn plan-item-add" type="button" disabled={locked()} onClick={() => addItem(p.category)}>
        + Item<span class="sr-only"> in {p.category}</span>
      </button>
    </Show>
  );
  const Items = (p: { readonly row: PlanRow }) => (
    <Show when={itemsOf(p.row).length > 0}>
      <PlanItems
        category={p.row.category}
        items={itemsOf(p.row)}
        invalid={edits().invalidItems}
        locked={locked()}
        changing={changing()}
        onType={editor.typeItem}
      />
    </Show>
  );
  const Field = (p: { readonly row: PlanRow; readonly open: boolean; readonly setOpen: (open: boolean) => void }) => (
    <PlanAmount
      category={p.row.category}
      planned={p.row.planned}
      placeholder={p.row.set === null && p.row.items.length ? centsText(p.row.planned!) : "No plan"}
      text={text(p.row.category)}
      invalid={edits().invalid.includes(p.row.category)}
      editable={editable}
      changing={changing()}
      locked={locked()}
      open={p.open}
      setOpen={p.setOpen}
      onType={(value) => editor.type(p.row.category, value)}
    />
  );
  const Daily = (p: { readonly row: PlanRow }) => {
    const cents = () => dailyAllowance(p.row, month, app.today);
    return (
      <Show when={cents() !== null}>
        <span class="plan-daily">
          <Dual a={euros(cents()!)} />
          /day
        </span>
      </Show>
    );
  };
  const restRows = (rows: Accessor<ReadonlyArray<PlanRow>>) => (
    <For each={rows()} keyed={(row) => row.category}>
      {(row) => {
        const [open, setOpen] = createSignal(false);
        const started = () => open() || text(row().category) !== "" || itemsOf(row()).length > 0;
        return (
          <div class="plan-row" role="group" aria-label={row().category}>
            {name(row().category)}
            <div class="plan-rest-end">
              <Show when={row().actual !== 0}>
                <span class="plan-note">
                  <DualText parts={[euros(row().actual), " spent"]} />
                </span>
              </Show>
              <Show when={changing() && !started()}>
                <button
                  class="textbtn plan-add"
                  type="button"
                  disabled={locked()}
                  onClick={() => {
                    setOpen(true);
                    queueMicrotask(() => document.getElementById(amountId(row().category))?.focus());
                  }}
                >
                  + Plan<span class="sr-only"> for {row().category}</span>
                </button>
              </Show>
              <Show when={editable && started()}>
                <Field row={row()} open={open()} setOpen={setOpen} />
              </Show>
            </div>
            <Show when={editable && started()}>
              <Items row={row()} />
              <div class="plan-detail">
                <Daily row={row()} />
                <AddItem category={row().category} />
              </div>
            </Show>
          </div>
        );
      }}
    </For>
  );
  return (
    <>
      <section class="plan-top">
        <dl class={over() ? "card plan-summary over" : "card plan-summary"} id="plan-summary">
          <div>
            <dt>Planned</dt>
            <dd>{table().planned === null ? "—" : <Dual a={euros(table().planned!)} />}</dd>
          </div>
          <div>
            <dt>{editable ? "Spent so far" : "Spent"}</dt>
            <dd>
              <Dual a={euros(table().actual)} />
            </dd>
          </div>
          <div class="plan-summary-left">
            <dt>{over() ? "Over plan" : "Left"}</dt>
            <dd class={over() ? "neg" : undefined} id="plan-left" aria-live="polite">
              {table().left === null ? "—" : <Dual a={euros(Math.abs(table().left!))} />}
            </dd>
          </div>
        </dl>
        <Show when={table().planned === null}>
          <p class="note" id="plan-empty">
            {editable ? "Tap + Plan to set a category budget. Enter 0 to plan no spending." : `No plan was made for ${monthName(month)}.`}
          </p>
        </Show>
        <Show when={editable}>
          <p class="note plan-private-note">Private mode hides the amounts. Turn it off to change the plan.</p>
        </Show>
      </section>
      <form
        class={editable ? "plan-form" : "plan-form plan-fixed"}
        aria-label={`Spending plan for ${monthLabel(month)}`}
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <section class="card plan-list" aria-labelledby="plan-list-title" hidden={planned().length ? undefined : true}>
          <h2 id="plan-list-title">Planned categories</h2>
          <For each={planned()} keyed={(row) => row.category}>
            {(row) => {
              const [open, setOpen] = createSignal(false);
              const level = () => budgetLevel(row());
              const share = () => {
                const { planned, actual } = row();
                if (planned === null || actual <= 0) return 0;
                return planned === 0 ? 100 : Math.min(100, (actual / planned) * 100);
              };
              return (
                <div class="plan-row" role="group" aria-label={row().category}>
                  {name(row().category)}
                  <Field row={row()} open={open()} setOpen={setOpen} />
                  <div class="plan-bar" data-level={level() ?? undefined} hidden={level() === null ? true : undefined}>
                    <span style={{ width: `${share()}%` }} />
                    <Show when={pace(row().category)}>{(at) => <i class="plan-pace" style={{ left: `${at() * 100}%` }} />}</Show>
                  </div>
                  <div class="plan-detail">
                    <div class={level() === "over" ? "plan-note neg" : "plan-note"}>
                      <DualText parts={rowNote(row())} /> <Daily row={row()} />
                    </div>
                    <AddItem category={row().category} />
                  </div>
                  <Show when={itemsNote(row())}>
                    {(note) => (
                      <div class={row().unallocated! < 0 ? "plan-note neg" : "plan-note"}>
                        <DualText parts={note()} />
                      </div>
                    )}
                  </Show>
                  <Items row={row()} />
                </div>
              );
            }}
          </For>
        </section>
        <section class="card plan-rest" aria-labelledby="plan-rest-title" hidden={rest().length ? undefined : true}>
          <h2 id="plan-rest-title">Not planned</h2>
          {restRows(unbudgetedSpending)}
          <Show when={other().length}>
            <Show when={planned().length || unbudgetedSpending().length} fallback={restRows(other)}>
              <details class="report-disclosure plan-other" open={showDrafts ? true : undefined}>
                <summary>Other categories · {other().length}</summary>
                {restRows(other)}
              </details>
            </Show>
          </Show>
        </section>
        <div class="plan-actions" hidden={showActions() ? undefined : true}>
          <p
            class={status() === "failed" || stale() !== null || invalidCount() ? "plan-status neg" : "plan-status"}
            id="plan-status"
            role={status() === "failed" || stale() !== null ? "alert" : "status"}
          >
            {message()}
          </p>
          <div class="plan-buttons">
            <Show
              when={stale() === null}
              fallback={
                <button class="primary" type="button" onClick={() => location.reload()}>
                  Reload
                </button>
              }
            >
              <button
                class="textbtn"
                id="plan-discard"
                type="button"
                hidden={edits().count || invalidCount() ? undefined : true}
                disabled={status() === "saving"}
                onClick={editor.discard}
              >
                Discard
              </button>
              <button
                class="primary"
                id="plan-save"
                type="submit"
                hidden={edits().count || invalidCount() || status() === "saving" ? undefined : true}
                disabled={locked() || !edits().count || invalidCount() > 0}
              >
                {status() === "failed" ? "Retry" : "Save"}
              </button>
            </Show>
          </div>
        </div>
      </form>
    </>
  );
}

const amountId = (category: string) => `plan-amount-${category.replace(/[^\p{L}\p{N}]+/gu, "-")}`;

// A category's amount: text, which a tap turns into its field while the plan can change. A field whose text is not an
// amount stays one.
function PlanAmount(props: {
  readonly category: string;
  readonly planned: number | null;
  readonly placeholder: string;
  readonly text: string;
  readonly invalid: boolean;
  readonly editable: boolean;
  readonly changing: boolean;
  readonly locked: boolean;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly onType: (text: string) => void;
}) {
  const shown = () => (props.planned === null ? "No plan" : <Dual a={euros(props.planned)} />);
  return (
    <Show
      when={props.changing && (props.open || props.invalid)}
      fallback={
        <Show when={props.editable} fallback={<span class="plan-amount">{shown()}</span>}>
          <button
            class="plan-amount"
            type="button"
            disabled={props.locked || !props.changing}
            aria-label={
              !props.changing
                ? props.category
                : props.planned === null
                  ? `Plan ${props.category}`
                  : `Change ${props.category} plan, ${euros(props.planned)[0]}`
            }
            onClick={() => {
              props.setOpen(true);
              queueMicrotask(() => document.getElementById(amountId(props.category))?.focus());
            }}
          >
            {shown()}
          </button>
        </Show>
      }
    >
      <label
        class="plan-field"
        onFocusOut={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null) && parseEuros(props.text) !== undefined)
            props.setOpen(false);
        }}
      >
        <span class="plan-euro" aria-hidden="true">
          €
        </span>
        <input
          id={amountId(props.category)}
          type="text"
          inputmode="decimal"
          enterkeyhint="done"
          autocomplete="off"
          placeholder={props.placeholder}
          aria-label={`${props.category} plan in euros`}
          aria-invalid={props.invalid ? "true" : undefined}
          disabled={props.locked}
          value={props.text}
          onInput={(event) => props.onType(event.currentTarget.value)}
        />
      </label>
    </Show>
  );
}

// The category's named items as text lines. While the plan can change, a tap turns one into its name and amount fields,
// and an item that cannot be saved yet stays as fields.
function PlanItems(props: {
  readonly category: string;
  readonly items: ReadonlyArray<ItemDraft>;
  readonly invalid: ReadonlyArray<string>;
  readonly locked: boolean;
  readonly changing: boolean;
  readonly onType: (item: ItemDraft, change: Partial<ItemDraft>) => void;
}) {
  return (
    <ul class="plan-items" aria-label={`Planned items in ${props.category}`}>
      <For each={props.items} keyed={(item) => item.id}>
        {(item) => {
          const cents = () => parseEuros(item().amount);
          const valid = () => item().name.trim() !== "" && typeof cents() === "number";
          const [open, setOpen] = createSignal(untrack(() => !valid()));
          const invalid = () => props.invalid.includes(item().id);
          const badName = () => (invalid() && !item().name.trim() ? "true" : undefined);
          const badAmount = () => (invalid() && cents() == null ? "true" : undefined);
          const label = () => item().name.trim() || "New item";
          const line = () => (
            <>
              <span class="plan-item-text">{item().name}</span>
              <span class="plan-item-amount">{typeof cents() === "number" ? <Dual a={euros(cents()!)} /> : "—"}</span>
            </>
          );
          return (
            <Show
              when={props.changing && (open() || !valid())}
              fallback={
                <li class="plan-item plan-item-read">
                  <Show when={props.changing} fallback={<span class="plan-item-line">{line()}</span>}>
                    <button
                      class="plan-item-line"
                      type="button"
                      disabled={props.locked}
                      aria-label={`Change ${label()} in ${props.category}, ${typeof cents() === "number" ? euros(cents()!)[0] : ""}`}
                      onClick={() => {
                        setOpen(true);
                        queueMicrotask(() => document.getElementById(`plan-item-${item().id}`)?.focus());
                      }}
                    >
                      {line()}
                    </button>
                  </Show>
                </li>
              }
            >
              <li
                class="plan-item"
                onFocusOut={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null) && valid()) setOpen(false);
                }}
              >
                <input
                  id={`plan-item-${item().id}`}
                  class="plan-item-name"
                  type="text"
                  maxlength={80}
                  autocomplete="off"
                  enterkeyhint="next"
                  placeholder="Item name"
                  aria-label={`Item name in ${props.category}`}
                  aria-invalid={badName()}
                  disabled={props.locked}
                  value={item().name}
                  onInput={(event) => props.onType(item(), { name: event.currentTarget.value })}
                />
                <label class="plan-field">
                  <span class="plan-euro" aria-hidden="true">
                    €
                  </span>
                  <input
                    type="text"
                    inputmode="decimal"
                    enterkeyhint="done"
                    autocomplete="off"
                    placeholder="0"
                    aria-label={`${label()} amount in euros`}
                    aria-invalid={badAmount()}
                    disabled={props.locked}
                    value={item().amount}
                    onInput={(event) => props.onType(item(), { amount: event.currentTarget.value })}
                  />
                </label>
                <button
                  class="plan-item-remove"
                  type="button"
                  aria-label={`Remove ${label()} from ${props.category}`}
                  disabled={props.locked}
                  onClick={() => props.onType(item(), { removed: true })}
                >
                  ×
                </button>
              </li>
            </Show>
          );
        }}
      </For>
    </ul>
  );
}
