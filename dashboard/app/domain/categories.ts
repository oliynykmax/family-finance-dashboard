import type { Theme } from "./Theme.ts";

export const GROUPS = [
  { name: "Transport & travel", slot: 1, cats: ["Transport", "Travel & hotels"] },
  { name: "Food & drink", slot: 2, cats: ["Groceries", "Restaurants & cafes", "Alcohol & bars"] },
  { name: "Health & learning", slot: 3, cats: ["Health & beauty", "Education"] },
  { name: "Shopping", slot: 4, cats: ["Shopping & household", "Clothing", "Electronics"] },
  { name: "Leisure", slot: 5, cats: ["Sports & hobbies", "Entertainment & events", "Subscriptions & software"] },
  { name: "Giving & family", slot: 6, cats: ["Gifts & donations", "Family support"] },
  { name: "Home", slot: 7, cats: ["Rent & housing", "Utilities & phone"] },
  { name: "Wedding", slot: 8, cats: ["Wedding"] },
  { name: "Other", slot: 0, cats: ["Fees & charges", "Cash withdrawal", "Other spending"] },
] as const;

// --g0 to --g8 in src/app.html, for both themes.
const GROUP_COLORS: Record<Theme, ReadonlyArray<string>> = {
  light: ["#9a9a9a", "#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
  dark: ["#6b6b6b", "#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"],
};

// The first category of a group takes the group's colour, the next ones lighter tints of it.
// The arithmetic and rounding are d3.interpolateRgb's, so the colours match the d3 charts exactly.
function tint(hex: string, t: number) {
  const channel = (at: number) => {
    const from = parseInt(hex.slice(at, at + 2), 16),
      span = 255 - from;
    return Math.max(0, Math.min(255, Math.round(span ? from + t * span : from) || 0));
  };
  return `rgb(${channel(1)}, ${channel(3)}, ${channel(5)})`;
}

// The group a category belongs to, or undefined for one the family added.
export const groupOf = (category: string) => GROUPS.find((g) => (g.cats as ReadonlyArray<string>).includes(category));

export function categoryColor(category: string, theme: Theme) {
  const group = GROUPS.find((g) => (g.cats as ReadonlyArray<string>).includes(category)) ?? GROUPS.at(-1)!;
  const index = (group.cats as ReadonlyArray<string>).indexOf(category);
  return tint(GROUP_COLORS[theme][group.slot], [0, 0.32, 0.55][Math.max(0, index)] ?? 0);
}

export const slug = (category: string) =>
  category
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
