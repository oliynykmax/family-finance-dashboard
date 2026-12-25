import { reporting } from "../../../core/reporting.ts";
import { ownerColor, ownerInk } from "../../domain/Identity.ts";
import { createEffect, createMemo, createSignal, flush, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { GROUPS, groupOf } from "#domain/categories.ts";
import type { DashboardData as Data, MerchantLogo, Transaction } from "#domain/contracts.ts";
import { count, formatAmounts } from "#domain/format.ts";
import { SearchIcon } from "#components/Static.tsx";
import type { Query } from "#queries/DashboardData.ts";
import { CategoryCircle, Circle, Icon } from "./Icons.tsx";
import { merchantCategoryDefaults, merchantChoices, merchantKey } from "../../../core/merchant.ts";
import { accountLabel, bankLogoSrc, longDay, MEMBERS } from "./payments.ts";
import { type EditorEvent, type EditorMode, editing, type PickerKind, nextMode } from "./editorMode.ts";

interface Change {
  readonly target: string;
  readonly category: string | null;
}

// Saves category choices to the Worker's edits table.
async function saveEdits(changes: ReadonlyArray<Change>, logo?: MerchantLogo) {
  const response = await fetch("/api/edits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ changes, logo }),
  });
  if (response.status === 401) {
    location.assign("/auth/login");
    throw new Error("Session expired.");
  }
  if (!response.ok) throw new Error(`Request failed (HTTP ${response.status}).`);
}

async function readLogo(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 2_000_000) throw new Error("Unsupported image");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const size = 32;
    const scale = size / Math.max(bitmap.width, bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not draw logo");
    context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    bitmap.close();
  }
}

const capitalize = (name: string) => name[0].toUpperCase() + name.slice(1);
const tidy = (name: string) => name.trim().replace(/\s+/g, " ");

// How many spending payments share the place, which is the merchant key the rules use.
const samePlace = (data: Data, t: Transaction) =>
  t.merchant ? data.model.txns.filter((x) => x.flow === "expense" && x.merchant === t.merchant).length : 0;

function pickerGroups(data: Data) {
  const custom = data.model.spending.filter((c) => !groupOf(c));
  return [
    ...GROUPS.map((g) => [g.name, g.cats as ReadonlyArray<string>] as const),
    ...(custom.length ? [["Your categories", custom] as const] : []),
  ];
}

// The name the add row offers, when the search holds a category that doesn't exist yet.
function newName(data: Data, search: string) {
  const raw = tidy(search);
  return raw && !data.model.spending.some((c) => c.toLowerCase() === raw.toLowerCase()) ? capitalize(raw) : null;
}

const hidden = (shown: boolean) => (shown ? undefined : true);

const Trash = () => (
  <svg
    class="i"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
  </svg>
);

const EdRow = (props: { readonly icon: JSX.Element; readonly k: string; readonly v: string; readonly x?: string }) => (
  <>
    <span class="ico">{props.icon}</span>
    <span>
      <span class="k">{props.k}</span>
      <span class="v">{props.v}</span>
      {props.x ? <span class="x">{props.x}</span> : null}
    </span>
  </>
);

/** The details of one payment, where its category changes. Closes once saved, or when asked to. */
export function PaymentEditor(props: {
  readonly id: string;
  readonly data: Query<Data>;
  readonly masked: boolean;
  readonly setDeleted: (id: string, deleted: boolean) => Promise<void>;
  readonly close: () => void;
}) {
  const data = props.data.value;
  // The page opens the editor only for a payment it shows, so a missing one is a reload that dropped it.
  const t = createMemo(() => data()?.model.txns.find((t) => t.id === props.id));
  return (
    <Show when={t()} fallback={<dialog class="editor" id="editor" />}>
      <Editor t={t()!} data={data()!} masked={props.masked} reload={props.data.reload} setDeleted={props.setDeleted} close={props.close} />
    </Show>
  );
}

function Editor(props: {
  readonly t: Transaction;
  readonly data: Data;
  readonly masked: boolean;
  readonly reload: () => Promise<void>;
  readonly setDeleted: (id: string, deleted: boolean) => Promise<void>;
  readonly close: () => void;
}) {
  const [mode, setMode] = createSignal<EditorMode>(editing);
  // Moves the mode and says whether the event applied, so an action that doesn't apply starts nothing.
  const step = (event: EditorEvent) => {
    let moved = false;
    setMode((now) => {
      const next = nextMode(now, event);
      moved = next !== now;
      return next;
    });
    return moved;
  };
  const picker = () => {
    const now = mode();
    return now._tag === "picker" ? now : null;
  };
  const [excluded, setExcluded] = createSignal(!!props.t.excludedFromAnalytics);
  const [exclusionBusy, setExclusionBusy] = createSignal(false);
  const [exclusionError, setExclusionError] = createSignal(false);
  const expense = () => props.t.flow === "expense";
  const busy = () => exclusionBusy() || mode()._tag === "saving" || mode()._tag === "deleting";
  const toggleExcluded = async (next: boolean) => {
    if (busy()) return;
    setExclusionBusy(true);
    setExclusionError(false);
    try {
      const res = await fetch("/api/analytics-exclusions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: props.t.id, excluded: next }),
      });
      if (res.status === 401) location.assign("/auth/login");
      if (!res.ok) throw new Error("Exclusion could not be saved");
      setExcluded(next);
      void props.reload().catch(() => {});
    } catch {
      setExclusionError(true);
    } finally {
      setExclusionBusy(false);
    }
  };
  const confirming = () => mode()._tag === "confirmDelete" || mode()._tag === "deleting";
  const [search, setSearch] = createSignal("");
  const [merchantName, setMerchantName] = createSignal(props.t.merchantName || "");
  // An explicit choice wins over a merchant default, which only applies after changing the merchant.
  const [chosen, setChosen] = createSignal<string | null>(null);
  const [typed, setTyped] = createSignal("");
  // Whether the change goes to every payment at the place. null until the switch is touched: it then shows what the
  // payment had, and a save that changes nothing else saves only a new logo.
  const [scope, setScope] = createSignal<boolean | null>(null);
  // A logo can be read while the details or a list show; saving waits for it.
  const [logoRead, setLogoRead] = createSignal<"idle" | "reading" | "failed">("idle");
  const [logo, setLogo] = createSignal<string>();
  const clearLogoFailure = () => setLogoRead((now) => (now === "failed" ? "idle" : now));
  const error = () => {
    const now = mode();
    const failed = now._tag === "form" || now._tag === "picker" ? now.failed : null;
    if (exclusionError()) return "Could not save analytics exclusion. Try again.";
    if (failed === "save") return "Could not save. Check your connection and try again.";
    if (failed === "delete") return "Could not delete. Check your connection and try again.";
    return logoRead() === "failed" ? "Could not read the logo. Try a PNG, JPEG or WebP under 2 MB." : "";
  };
  let logoInput!: HTMLInputElement;

  const selectLogo = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    step("readLogo");
    setLogoRead("reading");
    try {
      const icon = await readLogo(file);
      if (!icon || icon.length > 5600) throw new Error("Image is too large");
      setLogo(icon);
      setLogoRead("idle");
    } catch {
      setLogoRead("failed");
    }
  };

  let dialog!: HTMLDialogElement;
  let merchantButton!: HTMLButtonElement;
  let categoryButton!: HTMLButtonElement;
  let pickerSearch!: HTMLInputElement;
  let deleteButton!: HTMLButtonElement;
  let confirmButton!: HTMLButtonElement;

  const scopeChecked = () => scope() ?? (props.t.edited ?? "").startsWith("merchant:");
  const same = createMemo(() => samePlace(props.data, props.t));
  const groups = createMemo(() => pickerGroups(props.data));
  const query = createMemo(() => tidy(search()).toLowerCase());
  const off = (c: string) => !!query() && !c.toLowerCase().includes(query());
  const isMerchant = () => picker()?.kind === "merchant";
  const merchants = createMemo(() =>
    merchantChoices(props.data.model.txns).map(({ name, value, transaction }) => ({
      name,
      value,
      logo: props.data.logos[transaction.domain],
    })),
  );
  const matchingMerchants = createMemo(() => (isMerchant() ? merchants().filter(({ name, value }) => !off(name) || !off(value)) : []));
  const selectedMerchant = () => merchants().find(({ value }) => value === merchantName());
  const merchantChanged = () => tidy(merchantName()) !== (props.t.merchantName || "");
  const defaults = createMemo(() => merchantCategoryDefaults(props.data.model.txns));
  const suggested = () => {
    const merchant = selectedMerchant();
    return merchant && merchantChanged() && props.t.flow === "expense" ? defaults().get(merchant.name.toLowerCase()) : null;
  };
  const category = () => typed() || (chosen() ?? suggested() ?? props.t.category);
  const radioChecked = (c: string) => !typed() && category() === c;
  const adding = createMemo(() => {
    if (!isMerchant()) return picker() ? newName(props.data, search()) : null;
    const name = tidy(search());
    return name && !merchants().some((m) => m.name.toLowerCase() === query() || m.value.toLowerCase() === query()) ? name : null;
  });

  // Closed before it goes, so the browser puts focus back where it was when the editor opened.
  let gone = false;
  onSettled(() => {
    dialog.showModal();
    return () => {
      gone = true;
      if (dialog.open) dialog.close();
    };
  });

  const closePicker = () => {
    const trigger = isMerchant() ? merchantButton : categoryButton;
    if (!step("closePicker")) return;
    flush();
    trigger.focus({ preventScroll: true });
  };
  const pick = (category: string | null, name: string) => {
    setChosen(category);
    setTyped(name);
    closePicker();
  };
  const save = async (changes: ReadonlyArray<Change>, merchantLogo?: MerchantLogo) => {
    if (!step("save")) return;
    clearLogoFailure();
    try {
      await saveEdits(changes, merchantLogo);
    } catch {
      step("failed");
      return;
    }
    // Every page shows the change once the data is in again.
    void props.reload().catch(() => {});
    props.close();
  };

  const confirmDelete = () => {
    if (!step("askDelete")) return;
    clearLogoFailure();
    flush();
    confirmButton.focus();
  };
  const cancelDelete = () => {
    if (!step("cancelDelete")) return;
    flush();
    deleteButton.focus({ preventScroll: true });
  };
  const remove = async () => {
    if (!step("delete")) return;
    try {
      await props.setDeleted(props.t.id, true);
    } catch {
      step("failed");
      return;
    }
    props.close();
  };

  const pickMerchant = (name: string) => {
    if (name !== merchantName()) setLogo(undefined);
    setMerchantName(name);
    closePicker();
  };
  const openPicker = (kind: PickerKind) => {
    if (!step({ _tag: "openPicker", kind })) return;
    setSearch("");
    flush();
    if (kind === "merchant") {
      pickerSearch.focus({ preventScroll: true });
      return;
    }
    const checked = dialog.querySelector<HTMLLabelElement>("#ed-cats label.ed-opt:has(input:checked)");
    if (checked && groups().some(([, cats]) => cats.some(radioChecked))) {
      checked.scrollIntoView({ block: "center" });
      checked.querySelector("input")!.focus({ preventScroll: true });
    } else pickerSearch.focus({ preventScroll: true });
  };
  const addChoice = () => {
    const name = adding();
    if (name) return isMerchant() ? pickMerchant(name) : pick(null, name);
    step("name");
    flush();
    pickerSearch.focus();
  };
  const logoMerchant = () => {
    if (!merchantChanged()) return props.t.merchant;
    const counterparty = tidy(merchantName()) || props.t.counterparty;
    return merchantKey({ account: "", kind: "", counterparty }) || counterparty.toLowerCase();
  };
  const submit = () => {
    if (!expense() || busy() || logoRead() === "reading") return;
    const { t, data } = props;
    const name = tidy(typed());
    const merchant = tidy(merchantName());
    const icon = logo();
    const merchantLogo = icon && logoMerchant() ? { merchant: logoMerchant(), icon } : undefined;
    if (merchantChanged()) {
      void save(
        [
          { target: `name:${t.id}`, category: merchant || null },
          { target: `row:${t.id}`, category: name || category() },
        ],
        merchantLogo,
      );
      return;
    }
    if (merchantLogo && !name && chosen() === null && scope() === null) {
      void save([], merchantLogo);
      return;
    }
    const nextCategory = name
      ? (data.model.spending.find((c) => c.toLowerCase() === name.toLowerCase()) ?? capitalize(name))
      : (chosen() ?? t.category);
    void save(
      scopeChecked() && same() > 1
        ? [
            { target: `merchant:${t.merchant}`, category: nextCategory },
            { target: `row:${t.id}`, category: null },
          ]
        : [{ target: `row:${t.id}`, category: nextCategory }],
      merchantLogo,
    );
  };

  const amount = () => Math.abs(props.t.amount);
  const original = () => Math.abs(props.t.amount_orig);
  const placeLogo = () => props.data.logos[props.t.domain];
  const bankLogo = () => bankLogoSrc(props.data, props.t.account);

  return (
    <dialog
      class="editor"
      id="editor"
      aria-labelledby="ed-title"
      ref={(el) => (dialog = el)}
      // Only a click on the backdrop reaches the dialog itself.
      onClick={(event) => {
        if (event.target === dialog) props.close();
      }}
      // Escape closes the picker or the delete question first. The dialog closes either way, as the browser closes it.
      onCancel={() => (picker() ? closePicker() : mode()._tag === "confirmDelete" ? cancelDelete() : props.close())}
      onClose={() => gone || props.close()}
    >
      <form
        id="ed-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div class="ed-bar">
          <button class="roundbtn" id="ed-close" type="button" aria-label="Back" disabled={busy()} onClick={() => props.close()}>
            <svg
              class="i"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <h2 id="ed-title">Transaction details</h2>
          <span />
        </div>
        <div class="ed-body">
          <div class="ed-card">
            <div class="ed-amount" id="ed-amount">
              {formatAmounts(props.masked).eur(amount(), Number.isInteger(amount()) && reporting.currency === "EUR" ? 0 : 2)}
            </div>
            <p class="ed-orig" id="ed-orig" hidden={hidden(props.t.currency !== "EUR" || reporting.currency !== "EUR")}>
              {`Charged ${formatAmounts(props.masked).mask(original(), `${count(original())} ${props.t.currency}`)}`}
            </p>
            <div class="ed-type">
              <span>Type</span>
              <span class={props.t.amount > 0 ? "type-pill in" : "type-pill"} id="ed-type">
                {props.t.flow === "income" ? "+ Income" : props.t.amount > 0 ? "+ Refund" : "− Expense"}
              </span>
            </div>
            <button
              class="ed-row"
              id="ed-place"
              ref={(el) => (merchantButton = el)}
              type="button"
              aria-haspopup="dialog"
              disabled={busy() || !expense()}
              onClick={() => openPicker("merchant")}
            >
              <EdRow
                icon={
                  selectedMerchant()?.logo || (!merchantChanged() && placeLogo()) ? (
                    <img src={selectedMerchant()?.logo || placeLogo()} alt="" />
                  ) : (
                    <Icon name="bag" />
                  )
                }
                k="Merchant"
                v={selectedMerchant()?.name || merchantName() || (merchantChanged() ? props.t.counterparty : props.t.brand)}
                x={
                  props.t.counterparty && props.t.counterparty !== (merchantName() || props.t.brand)
                    ? `Bank statement: ${props.t.counterparty}`
                    : ""
                }
              />
              <Icon name="chevron" extra="chev" />
            </button>
            <Show when={expense() && logoMerchant()}>
              <input
                ref={(el) => (logoInput = el)}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label="Logo image"
                hidden
                onChange={(event) => void selectLogo(event.currentTarget)}
              />
              <button class="ed-row" type="button" disabled={busy() || logoRead() === "reading"} onClick={() => logoInput.click()}>
                <EdRow
                  icon={
                    <Show
                      when={logo() ? "data:image/png;base64," + logo() : selectedMerchant()?.logo || (!merchantChanged() && placeLogo())}
                      fallback={<Icon name="bag" />}
                    >
                      {(src) => <img src={src()} alt="" />}
                    </Show>
                  }
                  k="Merchant logo"
                  v={
                    logoRead() === "reading"
                      ? "Preparing image…"
                      : logo()
                        ? "Logo ready to save"
                        : selectedMerchant()?.logo || (!merchantChanged() && placeLogo())
                          ? "Replace logo"
                          : "Choose logo"
                  }
                  x="Used on every payment for this merchant"
                />
                <Icon name="chevron" extra="chev" />
              </button>
            </Show>
            <button
              class="ed-row"
              id="ed-cat"
              ref={(el) => (categoryButton = el)}
              type="button"
              aria-haspopup="dialog"
              disabled={busy() || !expense()}
              onClick={() => openPicker("category")}
            >
              <EdRow
                icon={<CategoryCircle category={category()} />}
                k="Category"
                v={category()}
                x={
                  category() !== props.t.category
                    ? `Was ${props.t.category}`
                    : props.t.confidence === "low"
                      ? "A guess. Tap to pick the right one"
                      : ""
                }
              />
              <Icon name="chevron" extra="chev" />
            </button>
            <label class="ed-row" id="ed-analytics-row">
              <span class="ico" aria-hidden="true"><Icon name="check" /></span>
              <span>
                <span class="v">Exclude from analytics</span>
                <span class="x">Keep this payment in history and balances</span>
              </span>
              <span class="switch">
                <input type="checkbox" role="switch" id="ed-analytics-exclusion" aria-label="Exclude from analytics"
                  checked={excluded()} disabled={busy()}
                  onChange={(event) => {
                    const next = event.currentTarget.checked;
                    event.currentTarget.checked = excluded();
                    void toggleExcluded(next);
                  }} />
                <span />
              </span>
            </label>
            <div id="ed-facts">
              <div class="ed-row">
                <EdRow
                  icon={
                    <span class="dot" style={`--c: ${ownerColor(props.t.owner)}; --c-ink: ${ownerInk(props.t.owner)};`}>
                      {(MEMBERS[props.t.owner] || "?")[0]}
                    </span>
                  }
                  k="Who"
                  v={MEMBERS[props.t.owner] || props.t.owner}
                />
              </div>
              <div class="ed-row">
                <EdRow
                  icon={bankLogo() ? <img src={bankLogo()!} alt="" /> : <Icon name="wallet" />}
                  k="Account"
                  v={accountLabel(props.data, props.t)}
                />
              </div>
              <div class="ed-row">
                <EdRow
                  icon={<Icon name="calendar" />}
                  k="Date"
                  v={longDay(props.t.date, true)}
                  x={props.t.paid ? `Paid ${longDay(props.t.paid, true)}` : props.t.pending ? "Pending at the bank" : ""}
                />
              </div>
            </div>
            <label class="ed-row" id="ed-scope-row" hidden={hidden(expense() && same() > 1 && !merchantChanged())}>
              <span class="ico">
                <svg
                  class="i"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="m12 2 9 5-9 5-9-5 9-5Z" />
                  <path d="m3 12 9 5 9-5" />
                  <path d="m3 17 9 5 9-5" />
                </svg>
              </span>
              <span>
                <span class="v" id="ed-scope-text">
                  {`All ${same()} payments at ${props.t.brand}`}
                </span>
                <span class="x">Including payments there later</span>
              </span>
              <span class="switch">
                <input
                  type="checkbox"
                  role="switch"
                  name="scope"
                  value="merchant"
                  id="ed-scope"
                  checked={scopeChecked()}
                  onChange={(event) => setScope(event.currentTarget.checked)}
                />
                <span />
              </span>
            </label>
          </div>
          <p class="ed-error" id="ed-error" role="alert" hidden={hidden(error() !== "")}>
            {error()}
          </p>
          <button
            class="ed-delete"
            id="ed-delete"
            hidden={hidden(expense())}
            type="button"
            ref={(el) => (deleteButton = el)}
            disabled={busy()}
            onClick={confirmDelete}
          >
            <Trash />
            Delete payment
          </button>
        </div>
        <div class="ed-foot" hidden={hidden(expense())}>
          <button
            class="textbtn"
            id="ed-reset"
            type="button"
            hidden={hidden(!!props.t.edited)}
            disabled={busy()}
            onClick={() => {
              if (props.t.edited) void save([{ target: props.t.edited, category: null }]);
            }}
          >
            Back to automatic
          </button>
          <button class="primary" id="ed-save" type="submit" disabled={busy() || logoRead() === "reading"}>
            Save
          </button>
        </div>
        <input
          type="hidden"
          id="ed-new"
          // Written only when it changes, so the empty field carries no value attribute.
          ref={(el) => createEffect(typed, (v) => void (el.value === v || (el.value = v)))}
        />
        <div
          class="ed-shade"
          id="ed-shade"
          hidden={hidden(!!picker() || confirming())}
          onClick={() => (picker() ? closePicker() : cancelDelete())}
        />
        <section
          class="ed-confirm"
          id="ed-confirm"
          role="alertdialog"
          aria-labelledby="ed-confirm-title"
          aria-describedby="ed-confirm-what"
          hidden={hidden(confirming())}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            cancelDelete();
          }}
        >
          <div class="ed-grip" aria-hidden="true" />
          <span class="ed-confirm-icon">
            <Trash />
          </span>
          <h3 id="ed-confirm-title">Delete this payment?</h3>
          <p id="ed-confirm-what">
            {`${props.t.brand} · ${formatAmounts(props.masked).eur(amount(), Number.isInteger(amount()) && reporting.currency === "EUR" ? 0 : 2)} · ${longDay(props.t.date, true)}`}
          </p>
          <p class="x">Gone from every total. Your bank keeps it.</p>
          <button
            class="danger"
            id="ed-confirm-delete"
            type="button"
            ref={(el) => (confirmButton = el)}
            disabled={busy()}
            onClick={() => void remove()}
          >
            Delete
          </button>
          <button class="textbtn" id="ed-confirm-cancel" type="button" disabled={busy()} onClick={cancelDelete}>
            Cancel
          </button>
        </section>
        <section
          class="ed-picker"
          id="ed-picker"
          role="dialog"
          aria-labelledby="ed-picker-title"
          hidden={hidden(!!picker())}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            closePicker();
          }}
        >
          <div class="ed-grip" aria-hidden="true" />
          <div class="ed-ph">
            <h3 id="ed-picker-title">{isMerchant() ? "Select merchant" : "Select category"}</h3>
            <button
              class="roundbtn"
              id="ed-add"
              type="button"
              aria-label={isMerchant() ? "New merchant" : "New category"}
              disabled={busy()}
              onClick={addChoice}
            >
              <svg
                class="i"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 8v8M8 12h8" />
              </svg>
            </button>
          </div>
          <label class="search-box">
            <SearchIcon />
            <input
              id="ed-search"
              ref={(el) => (pickerSearch = el)}
              type="search"
              placeholder={picker()?.naming ? (isMerchant() ? "Name a new merchant" : "Name a new category") : "Search"}
              aria-label={isMerchant() ? "Search merchants, or type a new one" : "Search categories, or type a new one"}
              autocomplete="off"
              maxlength={isMerchant() ? 100 : 40}
              value={search()}
              onInput={(event) => setSearch(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const exact =
                  isMerchant() &&
                  matchingMerchants().find(({ name, value }) => name.toLowerCase() === query() || value.toLowerCase() === query());
                if (exact) pickMerchant(exact.value);
                else if (adding()) addChoice();
              }}
            />
          </label>
          <div class="ed-list" id="ed-cats">
            <div class="ed-addrow">
              {adding() ? (
                <button class="ed-opt add" type="button" disabled={busy()} onClick={addChoice}>
                  <Circle icon="plus" color="var(--sunken)" />
                  <span>{`Add “${adding()}”`}</span>
                </button>
              ) : null}
            </div>
            <Show
              when={isMerchant()}
              fallback={
                <>
                  <For each={groups()}>
                    {([name, cats]) => (
                      <div class="ed-g" hidden={cats.every(off) ? true : undefined}>
                        <h4 class="ed-gh">{name}</h4>
                        <For each={cats}>
                          {(c) => (
                            <label class="ed-opt" data-name={c.toLowerCase()} hidden={off(c) ? true : undefined}>
                              <input type="radio" name="cat" value={c} checked={radioChecked(c)} onChange={() => pick(c, "")} />
                              <CategoryCircle category={c} />
                              <span>{c}</span>
                              <Icon name="check" extra="tick" />
                            </label>
                          )}
                        </For>
                      </div>
                    )}
                  </For>
                  <p class="ed-empty" hidden={!query() || groups().some(([, cats]) => !cats.every(off)) ? true : undefined}>
                    No category with that name yet.
                  </p>
                </>
              }
            >
              <Show when={merchantName() && !query()}>
                <button class="ed-opt" type="button" onClick={() => pickMerchant("")}>
                  <Circle icon="bag" color="var(--sunken)" />
                  <span>Use bank statement name</span>
                </button>
              </Show>
              <For each={matchingMerchants()}>
                {({ name, value, logo }) => (
                  <label class="ed-opt">
                    <input
                      type="radio"
                      name="merchant"
                      value={value}
                      checked={(merchantName() || props.t.brand) === value}
                      onClick={() => pickMerchant(value)}
                    />
                    <Show when={logo} fallback={<Circle icon="bag" color="var(--g0)" />}>
                      <img class="cicon merchant-logo" src={logo} alt="" />
                    </Show>
                    <span>{name}</span>
                    <Icon name="check" extra="tick" />
                  </label>
                )}
              </For>
            </Show>
          </div>
        </section>
      </form>
    </dialog>
  );
}
