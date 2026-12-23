// The line icons of app.html's payment list and editor.
import type { JSX } from "@solidjs/web";
import { groupOf } from "#domain/categories.ts";
import type { Transaction } from "#domain/contracts.ts";
import { MATERIAL_PAYMENT_PATHS } from "./MaterialPaymentIcons.ts";

const SHAPES: Readonly<Record<string, () => JSX.Element>> = {
  cart: () => (
    <>
      <circle cx="8" cy="21" r="1" />
      <circle cx="19" cy="21" r="1" />
      <path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12" />
    </>
  ),
  food: () => (
    <>
      <path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" />
    </>
  ),
  wine: () => (
    <>
      <path d="M8 22h8M7 10h10M12 15v7M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5Z" />
    </>
  ),
  bus: () => (
    <>
      <path d="M8 6v6M15 6v6M2 12h19.6M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3M9 18h5" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="16" cy="18" r="2" />
    </>
  ),
  plane: () => (
    <>
      <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" />
    </>
  ),
  health: () => (
    <>
      <rect width="20" height="14" x="2" y="7" rx="2" />
      <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2M12 11v6M9 14h6" />
    </>
  ),
  book: () => (
    <>
      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zM22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </>
  ),
  bag: () => (
    <>
      <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4ZM3 6h18M16 10a4 4 0 0 1-8 0" />
    </>
  ),
  shirt: () => (
    <>
      <path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z" />
    </>
  ),
  laptop: () => (
    <>
      <rect width="18" height="12" x="3" y="4" rx="2" />
      <path d="M2 20h20" />
    </>
  ),
  ball: () => (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M4.9 4.9c4 4 4 10.2 0 14.2M19.1 4.9c-4 4-4 10.2 0 14.2M2 12h20" />
    </>
  ),
  ticket: () => (
    <>
      <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2ZM13 5v2M13 17v2M13 11v2" />
    </>
  ),
  repeat: () => (
    <>
      <path d="m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3" />
    </>
  ),
  gift: () => (
    <>
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5" />
    </>
  ),
  family: () => (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      <circle cx="9" cy="7" r="4" />
    </>
  ),
  home: () => (
    <>
      <path d="M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6a2 2 0 0 1 .7 1.5v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 21v-8h6v8" />
    </>
  ),
  bolt: () => (
    <>
      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
    </>
  ),
  heart: () => (
    <>
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </>
  ),
  receipt: () => (
    <>
      <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1ZM8 8h8M8 12h8M8 16h5" />
    </>
  ),
  cash: () => (
    <>
      <rect width="20" height="12" x="2" y="6" rx="2" />
      <circle cx="12" cy="12" r="2" />
      <path d="M6 12h.01M18 12h.01" />
    </>
  ),
  what: () => (
    <>
      <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" />
    </>
  ),
  tag: () => (
    <>
      <path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4zM7.5 7.5h.01" />
    </>
  ),
  swap: () => (
    <>
      <path d="M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4" />
    </>
  ),
  income: () => (
    <>
      <path d="M12 5v14M19 12l-7 7-7-7" />
    </>
  ),
  plus: () => (
    <>
      <path d="M12 5v14M5 12h14" />
    </>
  ),
  calendar: () => (
    <>
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" />
    </>
  ),
  wallet: () => (
    <>
      <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
      <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
    </>
  ),
  chevron: () => (
    <>
      <path d="m9 18 6-6-6-6" />
    </>
  ),
  check: () => (
    <>
      <path d="M20 6 9 17l-5-5" />
    </>
  ),
  down: () => (
    <>
      <path d="m6 9 6 6 6-6" />
    </>
  ),
};
export type IconName =
  | "cart"
  | "food"
  | "wine"
  | "bus"
  | "plane"
  | "health"
  | "book"
  | "bag"
  | "shirt"
  | "laptop"
  | "ball"
  | "ticket"
  | "repeat"
  | "gift"
  | "family"
  | "home"
  | "bolt"
  | "heart"
  | "receipt"
  | "cash"
  | "what"
  | "tag"
  | "swap"
  | "income"
  | "plus"
  | "calendar"
  | "wallet"
  | "chevron"
  | "check"
  | "down";

export const Icon = (props: { readonly name: IconName; readonly extra?: string }) => (
  <svg
    class={props.extra ? "i " + props.extra : "i"}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {SHAPES[props.name]()}
  </svg>
);

export const CATEGORY_ICONS: Readonly<Record<string, IconName>> = {
  Transport: "bus",
  "Travel & hotels": "plane",
  Groceries: "cart",
  "Restaurants & cafes": "food",
  "Alcohol & bars": "wine",
  "Health & beauty": "health",
  Education: "book",
  "Shopping & household": "bag",
  Clothing: "shirt",
  Electronics: "laptop",
  "Sports & hobbies": "ball",
  "Entertainment & events": "ticket",
  "Subscriptions & software": "repeat",
  "Gifts & donations": "gift",
  "Family support": "family",
  "Rent & housing": "home",
  "Utilities & phone": "bolt",
  Wedding: "heart",
  "Fees & charges": "receipt",
  "Cash withdrawal": "cash",
  "Other spending": "what",
};

// A round icon in a colour: the category's group colour, or --g7 for a category the family added.
export const Circle = (props: { readonly icon: IconName; readonly color: string }) => (
  <span class={MATERIAL_PAYMENT_PATHS[props.icon] ? "cicon has-material-icon" : "cicon"} style={`--c: ${props.color};`}>
    <Icon name={props.icon} extra="classic-payment-icon" />
    <svg class="i material-payment-icon" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">
      <path d={MATERIAL_PAYMENT_PATHS[props.icon]} />
    </svg>
  </span>
);

export const CategoryCircle = (props: { readonly category: string }) => {
  const group = () => groupOf(props.category);
  return <Circle icon={CATEGORY_ICONS[props.category] ?? "tag"} color={group() ? `var(--g${group()!.slot})` : "var(--g7)"} />;
};

export const PaymentCircle = (props: { readonly t: Transaction }) => (
  <>
    {props.t.flow === "expense" ? (
      <CategoryCircle category={props.t.category} />
    ) : props.t.flow === "income" ? (
      <Circle icon="income" color="var(--g6)" />
    ) : (
      <Circle icon="swap" color="var(--g0)" />
    )}
  </>
);
