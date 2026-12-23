import { test, expect } from "bun:test";
import { defaultReporting, resolveReporting, reportedValue, reportingDay, reportingMonth, reportingNotice } from "./reporting.ts";

test("reporting profile preserves canonical EUR defaults and requires an explicit rate", () => {
  expect(resolveReporting()).toEqual(defaultReporting);
  expect(() => resolveReporting({ currency: "USD" })).toThrow("explicit");
  expect(() => resolveReporting({ currency: "EUR", eurRate: 2 })).toThrow("EUR requires 1");
  expect(() => resolveReporting({ currency: "XYZ", eurRate: 2 })).toThrow("ISO 4217");
  expect(() => resolveReporting({ eurRate: Infinity })).toThrow("positive");
  expect(() => resolveReporting({ timeZone: "Not/AZone" })).toThrow("time zone");
});
test("presentation uses explicit rate with a visible notice and does not change EUR amounts", () => {
  const config = resolveReporting({ currency: "USD", eurRate: 1.25, timeZone: "America/New_York" });
  const original = 12.8;
  expect(reportedValue(original, config)).toBe(16);
  expect(original).toBe(12.8);
  expect(reportingNotice(config)).toContain("Fixed rate: 1 EUR = 1.25 USD");
  expect(reportingNotice(config)).toContain("Plans entered in EUR");
});
test("reporting period rolls at local midnight, including DST transitions", () => {
  const east = resolveReporting({ timeZone: "America/New_York" });
  const instant = new Date("2026-07-01T02:00:00Z");
  expect(reportingDay(instant, east)).toBe("2026-06-30");
  expect(reportingMonth(instant, east)).toBe("2026-06");
  expect(reportingMonth(instant, defaultReporting)).toBe("2026-07");
  expect(reportingDay(new Date("2026-11-01T04:30:00Z"), east)).toBe("2026-11-01");
});
