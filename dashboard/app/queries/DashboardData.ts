import { type Accessor, createSignal } from "solid-js";
import { Schema } from "effect";
import { type DashboardData, Data, Rules } from "#domain/contracts.ts";
import { withMerchantLogos, withMerchantProfiles } from "../../core/merchant-enrichment.ts";
import { household } from "#domain/Identity.ts";
import { buildModel } from "../../core/model.ts";

declare const PRODUCTION: boolean; // set by scripts/page.ts

declare global {
  interface Window {
    // Set by src/app.html, which starts the first loads before this bundle arrives.
    firstLoads?: Partial<Record<string, Promise<Response>>>;
    firstData?: Promise<unknown>;
  }
}

// The response src/app.html started for `path`, the first time only, so later loads and reloads fetch again.
function firstLoad(path: string) {
  const response = window.firstLoads?.[path];
  if (response) delete window.firstLoads![path];
  return response;
}

export async function getJson(path: string, method = "GET"): Promise<unknown> {
  if (method === "GET" && path === "/api/data" && window.firstData) {
    const value = window.firstData;
    delete window.firstData;
    void firstLoad(path);
    return value;
  }
  const response = await ((method === "GET" && firstLoad(path)) || fetch(path, { method, cache: "no-store", redirect: "manual" }));
  if (response.status === 401 || response.type === "opaqueredirect") {
    location.assign("/auth/login");
    throw new Error("Session expired.");
  }
  if (!response.ok) throw new Error(`Request failed (HTTP ${response.status}).`);
  return response.json();
}

// The Worker and the build write these files to the contracts, and decoding them only checks that, since nothing in
// them is transformed. Production takes them as they are; development checks them.
export const decode =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (json: unknown): S["Type"] =>
    PRODUCTION ? json : Schema.decodeUnknownSync(schema)(json);

/** A value loaded from the Worker: undefined until the first load lands, kept while a reload runs. */
export interface Query<A> {
  readonly value: Accessor<A | undefined>;
  // The last load failed. The pages only look at it while there is no value.
  readonly failed: Accessor<boolean>;
  /** Loads the value again; resolves once the new value is in. */
  readonly reload: () => Promise<void>;
}

export function query<A>(load: () => Promise<A>): Query<A> {
  const [value, setValue] = createSignal<A>();
  const [failed, setFailed] = createSignal(false);
  let latest = 0;
  const reload = async () => {
    const run = ++latest;
    try {
      const next = await load();
      if (run !== latest) return;
      setValue(() => next);
      setFailed(false);
    } catch (error) {
      if (run === latest) setFailed(true);
      throw error;
    }
  };
  return { value, failed, reload };
}

/** A query that never answers, for the loading pages rendered on the server. */
export const pending = <A>(): Query<A> => ({ value: () => undefined, failed: () => false, reload: () => new Promise(() => {}) });

// Every page reads this one value: the bank rows and the rules, categorised by buildModel as of `today`.
export const dashboardData = (today: string): Query<DashboardData> =>
  query(async () => {
    const [raw, rules] = await Promise.all([getJson("/api/data"), getJson("/rules.json").then(decode(Rules))]);
    const roster = (raw as { household?: unknown }).household;
    if (roster && JSON.stringify(roster) !== JSON.stringify(household)) {
      location.reload();
      throw new Error("Household changed; reloading.");
    }
    const data = decode(Data)(raw);
    const merged = withMerchantLogos(withMerchantProfiles(rules, data.merchantProfiles ?? []), data.merchantLogos ?? []);
    return {
      model: buildModel(data.rows, merged, { today, edits: data.edits, deleted: data.deleted, analyticsExclusions: data.analyticsExclusions ?? [] }),
      logos: merged.logos,
      feeds: data.feeds,
      checkedAt: data.checkedAt,
    };
  });
