import { expect, test } from "bun:test";
import { countThemeTap, paymentIconPack } from "./PaymentIconPreference.ts";

test("four quick taps switch once and reset", () => {
  let recent: readonly number[] = [];
  for (const now of [100, 430, 770, 1110, 1300]) {
    const tap = countThemeTap(recent, now);
    recent = tap.recent;
    expect(tap.switchPack).toBe(now === 1110);
  }
  expect(recent).toEqual([1300]);
});

test("separated theme clicks never switch the icon pack", () => {
  expect(countThemeTap([100, 800, 1500], 2200)).toEqual({ recent: [800, 1500, 2200], switchPack: false });
  expect(paymentIconPack(null)).toBe("classic");
  expect(paymentIconPack("invalid")).toBe("classic");
  expect(paymentIconPack("material")).toBe("material");
});
