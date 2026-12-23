import { expect, test } from "bun:test";
import { type Banks, type BanksEvent, nextBanks } from "./Banks.ts";

test("the bank refresh moves only on the events that apply to it", () => {
  const steps: ReadonlyArray<readonly [Banks, BanksEvent, Banks]> = [
    // The automatic check runs once, from a refresh that has not started.
    ["unchecked", "auto", "checking"],
    ["checking", "auto", "checking"],
    ["checked", "auto", "checked"],
    ["failed", "auto", "failed"],
    ["retrying", "auto", "retrying"],
    // A click starts a read unless one is out; after a failure it keeps showing the failure while it reads.
    ["unchecked", "click", "checking"],
    ["checked", "click", "checking"],
    ["failed", "click", "retrying"],
    ["checking", "click", "checking"],
    ["retrying", "click", "retrying"],
    // A read ends in checked or failed.
    ["checking", "succeeded", "checked"],
    ["retrying", "succeeded", "checked"],
    ["checking", "failed", "failed"],
    ["retrying", "failed", "failed"],
    ["unchecked", "succeeded", "unchecked"],
    ["checked", "failed", "checked"],
    ["failed", "succeeded", "failed"],
  ];
  for (const [from, event, to] of steps) expect([from, event, nextBanks(from, event)]).toEqual([from, event, to]);
});
