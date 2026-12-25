import { reporting } from "../core/reporting.ts";
import { household, type ResolvedHousehold } from "../app/domain/Identity.ts";
// The family finance Worker: Cloudflare Access sign-in in front of everything, the app's static files, the raw transactions
// from D1, and the bank feeds (cron four times a day, on open when the data is older than 15 minutes, and Monobank
// webhooks as payments happen).
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Auth from "./auth.ts";
import {
  androidNativeUpdateRoute,
  androidReleaseNeedsSession,
  androidReleaseRoute,
  serveAndroidRelease,
  serveNativeAndroidUpdate,
} from "./android-release.ts";
import { androidSignInReturn } from "./android-sign-in.ts";
import * as Banks from "./banks.ts";
import { bankCallback } from "./bank-callback.ts";
import { bybitBalance, bybitCardHistory } from "./bybit.ts";
import { refreshFeed } from "./feed-refresh.ts";
import { reconcileNordea } from "./nordea.ts";
import { upsertTxnQuery } from "./txns.ts";
import { type Balances, wealthStore } from "./wealth.ts";
import { analyticsExclusionWrite, parseAnalyticsExclusionChange, readAnalyticsExclusionsQuery } from "./analytics-exclusions.ts";
import { deletedWrite, parseDeletedChange, readDeletedQuery } from "./deleted.ts";
import { householdStore, rosterFromRows } from "./household.ts";
import { plansStore } from "./plans.ts";
import { dataBody, dataQueries, merchantProfilesQuery } from "./data.ts";
import { type MerchantProfile, merchantCandidates, withMerchantProfiles } from "../core/merchant-enrichment.ts";
import { type MerchantCall, type MerchantLogo, parseMerchantLogo } from "./merchant-enrichment.ts";
import { paymentLogoAsset } from "./payment-logo-asset.ts";
import { instance, adapterIdentity, monobankSecretNames, hasBankFeeds, configuredInvestments } from "./instance.ts";
import { householdWorkerBuild } from "../scripts/household-toml.ts";
import { dotPath, handleDotCall } from "./dot-adapter.ts";
import { helsinkiMonth, isMonth, parsePlanSave } from "../core/plans.ts";
// worker/mcp.ts imports cloudflare:workers, which only exists in the Worker, so it is loaded on its first request.
import { androidModelQueries, androidReadModel } from "./android-read-model.ts";
import { androidApiRoute } from "./android-api-route.ts";
import type * as Mcp from "./mcp.ts";
import { buildModel } from "../core/model.ts";
import type { AnalyticsExclusion, Deletion, Edit, RawRow, Rules } from "../app/domain/contracts.ts";
import type { RuntimeContext } from "alchemy/RuntimeContext";

const deploymentEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const active = deploymentEnv.FINANCE_CUTOVER_ACTIVE === "true";
export const Database = Cloudflare.D1.Database.lookup({ databaseId: instance.databaseId });
// Immutable target resource IDs are also evaluated inside the deployed isolate.
export const OAuthKV = Cloudflare.KV.Namespace.lookup({ namespaceId: instance.oauthNamespaceId });
export const AndroidReleases = Cloudflare.KV.Namespace.lookup({ namespaceId: instance.androidNamespaceId });

const STALE_MS = 15 * 60_000;
const FORCE_GAP_MS = 10_000;
const API_START = instance.startDate; // first live fetch reaches back into the statements, so the model can learn bank names
const MCP = /^\/(mcp|authorize)$|^\/oauth\/|^\/\.well-known\/oauth-/; // worker/mcp.ts, which checks its own tokens
const PUBLIC = /^\/(\.well-known\/assetlinks\.json$|auth\/|hooks\/mono\/|manifest\.webmanifest$|icons\/|favicon|apple-touch-icon)/;

export default Cloudflare.Worker(
  "Finance",
  {
    main: import.meta.url,
    build: householdWorkerBuild,
    assets: { directory: "./dist", runWorkerFirst: true, notFoundHandling: "single-page-application" },
    name: instance.workerName,
    ...(instance.ingressMode === "custom-domain" ? { domain: instance.hostname } : {}),
    env: { FINANCE_CUTOVER_ACTIVE: active ? "true" : "false" },
    workersDev: { enabled: false, previewsEnabled: false },
    compatibility: { date: "2026-11-01" },
  },
  Effect.gen(function* () {
    const db = yield* Cloudflare.D1.QueryDatabase(Database);
    const wealth = wealthStore(db);
    const plans = plansStore(db);
    const rosterStore = householdStore(db);
    const env = yield* Cloudflare.Workers.WorkerEnvironment;
    const oauth = yield* Cloudflare.KV.ReadWriteNamespace(OAuthKV);
    const androidReleases = yield* Cloudflare.KV.ReadNamespace(AndroidReleases);
    // Secrets live in the instance account's Secrets Store, so a deploy
    // never handles their values and a changed secret needs no redeploy. Each isolate reads them once.
    const store = Cloudflare.SecretsStore.Store.lookup({ name: instance.secretsStoreName });
    const bind = (name: string) =>
      Cloudflare.SecretsStore.ReadSecret(Cloudflare.SecretsStore.Secret.lookup({ storeId: store.storeId, name }));
    const read = (client: Cloudflare.SecretsStore.ReadSecretClient) => client.pipe(Effect.map(Redacted.value));
    const optional = (enabled: boolean, name: string) => (enabled ? bind(name) : Effect.succeed(null));
    const readOptional = (client: Cloudflare.SecretsStore.ReadSecretClient | null, fallback = "") =>
      client ? read(client) : Effect.succeed(fallback);
    const bound = {
      clientId: yield* bind(instance.secretNames.accessClientId),
      clientSecret: yield* bind(instance.secretNames.accessClientSecret),
      sessionSecret: yield* bind(instance.secretNames.sessionSecret),
      issuer: yield* bind(instance.secretNames.issuer),
      ebKey: yield* optional(instance.feeds.enableBanking, instance.secretNames.ebKey),
      ebAppId: yield* optional(instance.feeds.enableBanking, instance.secretNames.ebAppId),
      ebSessions: yield* optional(instance.feeds.enableBanking, instance.secretNames.ebSessions),
    };
    const monoBindings = yield* Effect.forEach(Object.entries(monobankSecretNames()), ([id, name]) =>
      bind(name).pipe(Effect.map((client) => [id, client] as const)),
    );
    // Keep the values once read, but never share a read in flight: the runtime cancels a request that waits on
    // another request's I/O ("code had hung"), which hit cold isolates with a burst of logo requests.
    const load = Effect.all({
      access: Effect.all({
        clientId: read(bound.clientId),
        clientSecret: read(bound.clientSecret),
        sessionSecret: read(bound.sessionSecret),
        issuer: read(bound.issuer),
      }),
      eb: Effect.all({ key: readOptional(bound.ebKey), appId: readOptional(bound.ebAppId) }),
      mono: Effect.forEach(monoBindings, ([id, client]) => read(client).pipe(Effect.map((token) => [id, token] as const))).pipe(
        Effect.map((pairs): Record<string, string> => Object.fromEntries(pairs.filter(([, token]) => token))),
      ),
    }).pipe(Effect.orDie);
    // Session consent may be renewed independently of an isolate. Only long-lived credentials are cached.
    const readEbSessions = readOptional(bound.ebSessions, "{}").pipe(
      Effect.map((s) => JSON.parse(s) as Banks.EbSessions),
      Effect.orDie,
    );
    const investmentBindings = yield* Effect.forEach(configuredInvestments(), (connection) =>
      Effect.all({ id: bind(connection.names.id), secret: bind(connection.names.secret) }).pipe(
        Effect.map((bindings) => ({
          ...connection,
          credentials: Effect.all({ id: read(bindings.id), secret: read(bindings.secret) }).pipe(
            Effect.mapError(() => new Banks.BankError({ feed: connection.feed, message: "Investment credentials unavailable" })),
          ),
        })),
      ),
    );
    const investmentsFor = (roster: ResolvedHousehold) =>
      investmentBindings.filter((connection) => roster.members.some((m) => m.id === connection.owner));
    let loaded: Effect.Success<typeof load> | undefined;
    const secrets = Effect.suspend(() =>
      loaded
        ? Effect.succeed(loaded)
        : Effect.tap(load, (s) =>
            Effect.sync(() => {
              loaded = s;
            }),
          ),
    );

    // ---- store ----

    type FeedRow = {
      feed: string;
      ok_at: string | null;
      checked_at: string | null;
      error: string | null;
      state: string;
    };
    const feedRows = db
      .prepare("SELECT feed, ok_at, checked_at, error, state FROM feeds")
      .all<FeedRow>()
      .pipe(
        Effect.map(
          (r) =>
            new Map(
              r.results.map((f) => [
                f.feed,
                {
                  ...f,
                  state: JSON.parse(f.state) as {
                    rate?: number;
                    rateSource?: string;
                    hook?: string;
                    accountId?: string;
                  },
                },
              ]),
            ),
        ),
      );

    const upsert = (rows: ReadonlyArray<Banks.Row>, scannedAt = new Date().toISOString()) =>
      rows.map((r) =>
        db.prepare(upsertTxnQuery).bind(r.id, r.account, r.date, r.source, r.pending ? 1 : 0, scannedAt, JSON.stringify(r), scannedAt),
      );

    // A pending payment can become booked under another id. Remove pending rows that no longer came back, but do it
    // after upserting so a continuing pending row retains its original scan time.
    const removeMissingPending = (got: Banks.FeedRows) =>
      got.accounts.map((account) => {
        const ids = got.rows.filter((r) => r.account === account).map((r) => r.id);
        return db
          .prepare("DELETE FROM txns WHERE account = ? AND source = 'api' AND pending = 1 AND id NOT IN (SELECT value FROM json_each(?))")
          .bind(account, JSON.stringify(ids));
      });

    const save = (got: Banks.FeedRows, prev: Record<string, unknown>) => {
      const now = new Date().toISOString();
      return db.batch([
        ...upsert(got.rows, now),
        ...got.accounts
          .filter((account) => account.startsWith("nordea_"))
          .map((account) =>
            db.prepare(reconcileNordea).bind(account, now, JSON.stringify(got.rows.filter((r) => r.account === account).map((r) => r.id))),
          ),
        ...removeMissingPending(got),
        db
          .prepare(
            "INSERT INTO feeds (feed, ok_at, checked_at, error, state) VALUES (?, ?, ?, NULL, ?) " +
              "ON CONFLICT(feed) DO UPDATE SET ok_at = excluded.ok_at, checked_at = excluded.checked_at, error = NULL, state = excluded.state",
          )
          .bind(got.feed, now, now, JSON.stringify({ ...prev, ...got.state })),
      ]);
    };

    const fail = (feed: string, message: string) => {
      const now = new Date().toISOString();
      return db
        .prepare(
          "INSERT INTO feeds (feed, checked_at, error) VALUES (?, ?, ?) " +
            "ON CONFLICT(feed) DO UPDATE SET checked_at = excluded.checked_at, error = excluded.error",
        )
        .bind(feed, now, message)
        .run();
    };

    // ---- refresh ----

    const wealthFeeds = (sessions: Banks.EbSessions, mono: Record<string, string>, roster: ResolvedHousehold = household) => [
      ...Banks.ebAccounts(sessions, roster).map(({ account }) => account),
      ...Object.keys(mono).filter((who) => roster.members.some((m) => m.id === who)).map((who) => `monobank_${who}`),
      ...investmentsFor(roster).map((connection) => connection.feed),
    ];

    /** Fetch every feed and store what came back; one failing bank only marks its own feed. */
    const refresh = (opts: { psu?: Banks.Psu; origin?: string }) =>
      Effect.gen(function* () {
        if (env.FINANCE_CUTOVER_ACTIVE !== "true" || !hasBankFeeds()) return;
        const { access, eb, mono } = yield* secrets;
        const sessions = yield* readEbSessions;
        const roster = yield* rosterStore.read;
        const feeds = yield* feedRows;
        const since = (feed: string, days: number) => (feeds.get(feed)?.ok_at ? Banks.daysAgo(days) : API_START);
        const bybitSince = (feed: string) => {
          const lastSync = feeds.get(feed)?.ok_at?.slice(0, 10);
          const sevenDaysAgo = Banks.daysAgo(7);
          return lastSync ? (lastSync < sevenDaysAgo ? lastSync : sevenDaysAgo) : API_START;
        };
        const investments = investmentsFor(roster);
        const monoOwners = Object.entries(mono).filter(([who]) => roster.members.some((m) => m.id === who));
        for (const { feed } of investmentBindings.filter((connection) => !investments.includes(connection)))
          yield* fail(feed, "Investment connection references unknown household member");
        for (const who of Object.keys(mono).filter((who) => !roster.members.some((m) => m.id === who)))
          yield* fail(`monobank_${who}`, "Monobank connection references unknown household member");
        const rates = yield* Banks.monoRates;
        const at = new Date().toISOString();
        const observe = (feed: string, balance: Effect.Effect<Balances, Banks.BankError, RuntimeContext>) =>
          balance.pipe(
            Effect.flatMap((balances) => wealth.observe(feed, at, balances)),
            Effect.catchTag("BankError", () => wealth.miss(feed, at)),
          );
        const accounts = Banks.ebAccounts(sessions, roster);
        const balanceJobs = [
          ...accounts.map((a) => observe(a.account, Banks.ebBalance(eb, a, opts.psu))),
          ...investments.map(({ feed, provider, credentials }) =>
            observe(feed, credentials.pipe(Effect.flatMap((creds) => provider === "t212" ? Banks.t212Balance(creds, feed) : bybitBalance(creds, feed)))),
          ),
        ];

        type Job = [string, Effect.Effect<Banks.FeedRows, Banks.BankError, RuntimeContext>];
        const jobs: Job[] = [
          ...accounts.map((a): Job => [a.account, Banks.enableBanking(eb, a, since(a.account, 10), opts.psu)]),
          ...monoOwners
            .filter(([who]) => Date.now() - Date.parse(feeds.get(`monobank_${who}`)?.checked_at ?? "1970-01-01") > 70_000) // one statement call a minute
            .map(([who, token]): Job => {
              const from = feeds.get(`monobank_${who}`)?.ok_at ? Math.floor(Date.now() / 1000) - 7 * 86400 : 0;
              const feed = `monobank_${who}`;
              const rate = rates.uahPerEur;
              if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0)
                return [feed, Effect.fail(new Banks.BankError({ feed, message: "No observed UAH/EUR exchange rate" }))];
              return [
                feed,
                Banks.monoInfo(who, token).pipe(
                  Effect.tapError(() => wealth.miss(feed, at)),
                  Effect.tap((info) => observe(feed, Banks.monoBalances(who, info, rates))),
                  Effect.flatMap((info) => Banks.monobank(who, token, from, rate, info)),
                ),
              ];
            }),
          ...investments.map(({ feed, owner, provider, credentials }): Job => [
            feed, credentials.pipe(Effect.flatMap((creds) =>
              provider === "t212" ? Banks.t212(creds, since(feed, 10), feed, owner) : bybitCardHistory(creds, bybitSince(feed), feed, owner))),
          ]),
        ];
        const transactionJobs = jobs.map(([feed, job]) => refreshFeed(feed, job, (got) => save(got, feeds.get(feed)?.state ?? {}), fail));
        // Read transactions before balances so a newly observed credit is less likely to precede its balance.
        const results = yield* Effect.all(transactionJobs, { concurrency: "unbounded" });
        const fresh = results.map((r) => r.feed);
        const observed = results.flatMap((r) => r.rows.map((row) => ({ ...row, scanned_at: new Date().toISOString() })));
        yield* Effect.all(balanceJobs, { concurrency: "unbounded", discard: true });
        yield* wealth.saveDay(wealthFeeds(sessions, mono, roster), at, accounts, fresh, new Date().toISOString(), observed);

        // Webhooks need the public URL, which only a request knows.
        if (opts.origin) {
          const after = yield* feedRows;
          for (const [who, token] of monoOwners) {
            const url = `${opts.origin}/hooks/mono/${who}/${yield* Auth.derivedKey(access.sessionSecret, `mono:${who}`)}`;
            const f = after.get(`monobank_${who}`);
            if (!f?.ok_at || f.state.hook === url) continue;
            yield* Banks.setMonoWebhook(who, token, url).pipe(
              Effect.flatMap(() =>
                db.prepare("UPDATE feeds SET state = json_set(state, '$.hook', ?) WHERE feed = ?").bind(url, `monobank_${who}`).run(),
              ),
              Effect.catchTag("BankError", (e) => fail(`monobank_${who}`, e.message)),
            );
          }
        }
      });

    yield* Cloudflare.Workers.cron("15 5,11,17,23 * * *", () => refresh({}));

    // ---- HTTP ----

    const json = (body: string, status = 200) =>
      new Response(body, { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

    const merchantProfiles = db
      .prepare(merchantProfilesQuery)
      .all<MerchantProfile>()
      .pipe(Effect.map((result) => result.results));

    // Server-Timing carries how long D1 took and the whole answer, in milliseconds; no data.
    const data = Effect.gen(function* () {
      const start = performance.now();
      yield* rosterStore.read;
      const results = yield* db.batch<Record<string, unknown>>([
        ...dataQueries.map((query) => db.prepare(query)),
        ...rosterStore.queries(),
      ]);
      const read = performance.now();
      const response = json(
        dataBody(
          results.map((result) => result.results),
          rosterFromRows(results.slice(-2).map((r) => r.results)),
        ),
      );
      const end = performance.now();
      response.headers.set("Server-Timing", `d1;dur=${(read - start).toFixed(1)}, total;dur=${(end - start).toFixed(1)}`);
      return response;
    });

    const netWorth = Effect.gen(function* () {
      const { mono } = yield* secrets;
      const ebSessions = yield* readEbSessions;
      const balances = yield* wealth.read(wealthFeeds(ebSessions, mono, yield* rosterStore.read));
      return json(JSON.stringify(balances));
    });

    const merchantLogoWrite = (logo: MerchantLogo) =>
      db
        .prepare("INSERT INTO merchant_logos (merchant, icon) VALUES (?, ?) ON CONFLICT (merchant) DO UPDATE SET icon = excluded.icon")
        .bind(logo.merchant, logo.icon);

    const editWrite = (target: string, value: string | null, email: string, at: string) =>
      value === null
        ? db.prepare("DELETE FROM edits WHERE target = ?").bind(target)
        : db
            .prepare(
              "INSERT INTO edits (target, category, email, at) VALUES (?, ?, ?, ?) " +
                "ON CONFLICT (target) DO UPDATE SET category = excluded.category, email = excluded.email, at = excluded.at",
            )
            .bind(target, value.trim(), email, at);

    // Category choices from the payment editor: {changes: [{target, category}]}, a null category clears the choice.
    const saveEdits = (req: Request, email: string) =>
      Effect.gen(function* () {
        if (!req.headers.get("content-type")?.startsWith("application/json")) return json(`{"error":"expected JSON"}`, 415);
        const body = (yield* Effect.promise(() => req.json().catch(() => null))) as { changes?: unknown; logo?: unknown; analyticsExclusion?: unknown } | null;
        const changes = Array.isArray(body?.changes) ? (body.changes as Array<{ target?: unknown; category?: unknown }>) : [];
        const valid = (c: { target?: unknown; category?: unknown }) =>
          typeof c.target === "string" &&
          /^(row|merchant|name):[^\p{Cc}]{1,200}$/u.test(c.target) &&
          (c.category === null ||
            (typeof c.category === "string" &&
              /^[^\p{Cc}]{1,100}$/u.test(c.category.trim()) &&
              (c.target.startsWith("name:") || c.category.trim().length <= 40)));
        const logo = parseMerchantLogo(body?.logo);
        const exclusion = parseAnalyticsExclusionChange(body?.analyticsExclusion);
        if ((!changes.length && !logo && !exclusion) || changes.length > 10 || !changes.every((c) => c && valid(c)) ||
            (body?.changes !== undefined && !Array.isArray(body.changes)) ||
            (body?.logo !== undefined && !logo) || (body?.analyticsExclusion !== undefined && !exclusion))
          return json(`{"error":"invalid change"}`, 400);
        if (exclusion) {
          const existing = yield* db.prepare("SELECT id FROM txns WHERE id = ?").bind(exclusion.id).all<{id: string}>();
          if (!existing.results.length) return json(`{"error":"payment not found"}`, 404);
        }
        const at = new Date().toISOString();
        const writes = changes.map((c) => editWrite(c.target as string, c.category as string | null, email, at));
        if (logo) writes.push(merchantLogoWrite(logo));
        if (exclusion) {
          const write = analyticsExclusionWrite(exclusion, email, at);
          writes.push(db.prepare(write.sql).bind(...write.params));
        }
        yield* db.batch(writes);
        return json(`{"saved":${writes.length}}`);
      });

    const saveAnalyticsExclusion = (req: Request, email: string) =>
      Effect.gen(function* () {
        if (!req.headers.get("content-type")?.startsWith("application/json")) return json(`{"error":"expected JSON"}`, 415);
        const change = parseAnalyticsExclusionChange(yield* Effect.promise(() => req.json().catch(() => null)));
        if (!change) return json(`{"error":"invalid change"}`, 400);
        const existing = yield* db.prepare("SELECT id FROM txns WHERE id = ?").bind(change.id).all<{id: string}>();
        if (!existing.results.length) return json(`{"error":"payment not found"}`, 404);
        const write = analyticsExclusionWrite(change, email, new Date().toISOString());
        yield* db.prepare(write.sql).bind(...write.params).run();
        return json(`{"saved":true}`);
      });

    // Deletes one payment from the dashboard, or restores it: {id, deleted}.
    const saveDeleted = (req: Request, email: string) =>
      Effect.gen(function* () {
        if (!req.headers.get("content-type")?.startsWith("application/json")) return json(`{"error":"expected JSON"}`, 415);
        const change = parseDeletedChange(yield* Effect.promise(() => req.json().catch(() => null)));
        if (!change) return json(`{"error":"invalid change"}`, 400);
        const write = deletedWrite(change, email, new Date().toISOString());
        yield* db
          .prepare(write.sql)
          .bind(...write.params)
          .run();
        return json(`{"saved":true}`);
      });

    // The monthly spending plan: GET ?month=YYYY-MM reads one month, PUT {month, changes: [{category, cents}], items:
    // [{category, id, name, cents} | {category, id, removed: true}]} changes the categories (a null amount clears one)
    // and named items of the current Helsinki month or a later one, and answers with the month's plans and items.
    const readPlans = (req: Request) =>
      Effect.gen(function* () {
        const month = new URL(req.url).searchParams.get("month") ?? helsinkiMonth();
        if (!isMonth(month)) return json(`{"error":"invalid month"}`, 400);
        return json(JSON.stringify(yield* plans.read(month)));
      });

    const savePlans = (req: Request, email: string) =>
      Effect.gen(function* () {
        if (!req.headers.get("content-type")?.startsWith("application/json")) return json(`{"error":"expected JSON"}`, 415);
        const body: unknown = yield* Effect.promise(() => req.json().catch(() => null));
        const current = helsinkiMonth();
        const save = parsePlanSave(body, current);
        if (!save.ok) return json(JSON.stringify({ error: save.error, month: current }), save.status);
        return json(JSON.stringify(yield* plans.save(save.month, save.changes, save.items, email, new Date().toISOString())));
      });

    const refreshIfStale = (req: Request) =>
      Effect.gen(function* () {
        if (!hasBankFeeds()) return json(`{"refreshed":false}`);
        const feeds = yield* feedRows;
        const checked = [...feeds.values()].map((f) => Date.parse(f.checked_at ?? "") || 0);
        const sessions = yield* readEbSessions;
        const { mono } = yield* secrets;
        const hasNewAccount = wealthFeeds(sessions, mono, yield* rosterStore.read).some((feed) => !feeds.has(feed));
        // The header's refresh button forces a check, but not twice within a few seconds (a double tap).
        const force = new URL(req.url).searchParams.has("force");
        const fresh = force ? Date.now() - Math.max(0, ...checked) < FORCE_GAP_MS : Date.now() - Math.min(Infinity, ...checked) < STALE_MS;
        if (!hasNewAccount && fresh) return json(`{"refreshed":false}`);
        // A closed tab or a phone going to sleep disconnects the request, and Cloudflare then cancels the request's work,
        // usually before the slower banks (OP, Nordea) have saved. waitUntil lets the refresh finish without the browser.
        const services = yield* Effect.context<RuntimeContext>();
        const done = Effect.runPromiseWith(services)(
          refresh({
            psu: { ip: req.headers.get("cf-connecting-ip") ?? "", userAgent: req.headers.get("user-agent") ?? "" },
            origin: new URL(req.url).origin,
          }),
        );
        (yield* Cloudflare.WorkerExecutionContext).raw.waitUntil(done);
        yield* Effect.promise(() => done);
        return json(`{"refreshed":true}`);
      });

    const monoHook = (req: Request, who: string, key: string) =>
      Effect.gen(function* () {
        const { access, mono } = yield* secrets;
        if (!Object.hasOwn(mono, who) || !(yield* rosterStore.read).members.some((m) => m.id === who) || key !== (yield* Auth.derivedKey(access.sessionSecret, `mono:${who}`)))
          return new Response("not found", { status: 404 });
        if (req.method !== "POST") return new Response("ok"); // Monobank checks the URL with a GET first
        const body = (yield* Effect.promise(() => req.json())) as {
          type?: string;
          data?: { account: string; statementItem: Banks.MonoItem };
        };
        const f = (yield* feedRows).get(`monobank_${who}`);
        if (body.type !== "StatementItem" || !body.data || !f || body.data.account !== f.state.accountId) return new Response("ok");
        const rate = f.state.rate;
        if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 || f.state.rateSource !== "monobank") return new Response("Exchange rate unavailable", { status: 503 });
        yield* db.batch(upsert([Banks.monoRow(who, body.data.statementItem, rate)]));
        return new Response("ok");
      });

    // What MCP agents read and change. Rows and edits come from D1 like /api/data, the rules from the deployed rules.json.
    type Run = <A, E>(e: Effect.Effect<A, E, RuntimeContext>) => Promise<A>;
    const readAndroidModel = androidReadModel();
    const readManualPaymentLogos = async (keys: readonly string[], run: Run) => {
      if (!keys.length) return [];
      const { results } = await run(
        db
          .prepare(`SELECT merchant, icon FROM merchant_logos WHERE merchant IN (${keys.map(() => "?").join(",")})`)
          .bind(...keys)
          .all<{ merchant: string; icon: string }>(),
      );
      return results;
    };
    const financeApi = (req: Request, run: Run, ctx: ExecutionContext, android = false): Mcp.FinanceApi => ({
      household: () => run(rosterStore.read),
      addMember: (member, email) => run(rosterStore.add(member, email)),
      renameMember: (member, email) => run(rosterStore.rename(member, email)),
      manualPaymentLogos: async (keys) =>
        Object.fromEntries(
          (await readManualPaymentLogos(keys, run))
            .filter(({ icon }) => icon.length > 0 && icon.length <= 5600)
            .map(({ merchant, icon }) => [merchant, icon]),
        ),
      paymentLogos: async (keys) => {
        if (!keys.length) return {};
        const origin = new URL(req.url).origin;
        const fetchAsset = (r: Request) => (env.ASSETS as { fetch: (r: Request) => Promise<Response> }).fetch(r);
        const [rules, profiles, manual] = await Promise.all([
          fetchAsset(new Request(`${origin}/rules.json`)).then((r) => r.json<Rules>()),
          run(merchantProfiles),
          readManualPaymentLogos(keys, run),
        ]);
        const merged = withMerchantProfiles(rules, profiles);
        const overrides = new Map(manual.map((entry) => [entry.merchant, entry.icon]));
        return Object.fromEntries(
          (
            await Promise.all(
              keys.map(async (key) => {
                const brand = Object.hasOwn(merged.brands, key) ? merged.brands[key] : undefined;
                const domain = brand?.domain;
                const path = domain && Object.hasOwn(merged.logos, domain) ? merged.logos[domain] : "";
                const icon = overrides.get(key) || (await paymentLogoAsset(origin, path, fetchAsset));
                return [key, icon] as const;
              }),
            )
          ).filter(([, icon]) => icon.length > 0 && icon.length <= 9600),
        );
      },
      netWorth: async () => {
        const { mono } = await run(secrets);
        const ebSessions = await run(readEbSessions);
        return run(wealth.read(wealthFeeds(ebSessions, mono, await run(rosterStore.read))));
      },
      refresh: async () => {
        const now = new Date();
        const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
        const claimed = await run(
          db
            .prepare(
              "INSERT INTO mcp_refresh_budget (id, last_at) VALUES (1, ?) " +
                "ON CONFLICT(id) DO UPDATE SET last_at = excluded.last_at WHERE mcp_refresh_budget.last_at < ? RETURNING id",
            )
            .bind(now.toISOString(), cutoff)
            .all<{ id: number }>(),
        );
        if (!claimed.results.length) return { refreshed: false };
        // Like the scheduled refresh, use no agent-supplied bank identity or webhook origin.
        ctx.waitUntil(run(refresh({})));
        return { refreshed: true };
      },
      model: async () => {
        const roster = await run(rosterStore.read);
        if (android) {
          const day = new Date().toLocaleDateString("sv-SE", { timeZone: reporting.timeZone });
          return readAndroidModel(
            day,
            async (token) => {
              const results = await run(
                db.batch(androidModelQueries.map((query, i) => (i === 0 ? db.prepare(query) : db.prepare(query).bind(token)))),
              );
              return results.map(({ results }) => results);
            },
            () =>
              (env.ASSETS as { fetch: (r: Request) => Promise<Response> })
                .fetch(new Request(`${new URL(req.url).origin}/rules.json`))
                .then((r) => r.json<Rules>()),
            roster,
          );
        }
        const [[rows, edits, deleted, analyticsExclusions], rules, profiles] = await Promise.all([
          run(
            db.batch<Record<string, string>>([
              db.prepare("SELECT row FROM txns"),
              db.prepare("SELECT target, category, email, at FROM edits"),
              db.prepare(readDeletedQuery),
              db.prepare(readAnalyticsExclusionsQuery),
            ]),
          ).then(
            ([r, e, d, x]) =>
              [
                (r.results as Array<{ row: string }>).map((x) => JSON.parse(x.row) as RawRow),
                e.results as unknown as Array<typeof Edit.Type>,
                d.results as unknown as Array<typeof Deletion.Type>,
                x.results as unknown as Array<typeof AnalyticsExclusion.Type>,
              ] as const,
          ),
          (env.ASSETS as { fetch: (r: Request) => Promise<Response> })
            .fetch(new Request(`${new URL(req.url).origin}/rules.json`))
            .then((r) => r.json<Rules>()),
          run(merchantProfiles),
        ]);
        const today = new Date().toLocaleDateString("sv-SE", { timeZone: reporting.timeZone });
        return buildModel(rows, withMerchantProfiles(rules, profiles), { today, edits, deleted, analyticsExclusions, roster });
      },
      plan: (month) => run(plans.read(month)) as ReturnType<Mcp.FinanceApi["plan"]>,
      savePlan: (month, changes, items, email) =>
        run(plans.save(month, changes, items, email, new Date().toISOString())) as ReturnType<Mcp.FinanceApi["plan"]>,
      feeds: async () =>
        (await run(db.prepare("SELECT feed, ok_at, checked_at, error FROM feeds ORDER BY feed").all<Omit<FeedRow, "state">>())).results.map(
          (f) => ({
            feed: f.feed,
            okAt: f.ok_at,
            checkedAt: f.checked_at,
            error: f.error,
          }),
        ),
      setCategory: async (target, category, email) => {
        await run(editWrite(target, category, email, new Date().toISOString()).run());
      },
      savePaymentEdits: async (changes, email, exclusion) => {
        const at = new Date().toISOString();
        const writes = changes.map(({ target, category }) => editWrite(target, category, email, at));
        if (exclusion) {
          const write = analyticsExclusionWrite(exclusion, email, at);
          writes.push(db.prepare(write.sql).bind(...write.params));
        }
        await run(db.batch(writes));
      },
      deletions: async () => (await run(db.prepare(readDeletedQuery).all<typeof Deletion.Type>())).results,
      setAnalyticsExcluded: async (change, email) => {
        const write = analyticsExclusionWrite(change, email, new Date().toISOString());
        await run(db.prepare(write.sql).bind(...write.params).run());
      },
      setDeleted: async (change, email) => {
        const write = deletedWrite(change, email, new Date().toISOString());
        await run(
          db
            .prepare(write.sql)
            .bind(...write.params)
            .run(),
        );
      },
    });

    async function runMerchant(call: MerchantCall, api: Mcp.FinanceApi, run: Run) {
      if (call.kind === "list") {
        const { results } = await run(
          db
            .prepare("SELECT merchant FROM merchant_enrichment WHERE state = 'pending' ORDER BY first_seen, merchant")
            .all<{ merchant: string }>(),
        );
        if (!results.length) return { merchants: [] };
        return {
          merchants: merchantCandidates(
            await api.model(),
            results.map((row) => row.merchant),
          ),
        };
      }
      const { results } = await run(
        db
          .prepare("SELECT merchant FROM merchant_enrichment WHERE merchant = ? AND state = 'pending'")
          .bind(call.merchant)
          .all<{ merchant: string }>(),
      );
      if (!results.length || !merchantCandidates(await api.model(), [call.merchant]).length) return { applied: false };
      const statement =
        call.kind === "review"
          ? db
              .prepare("UPDATE merchant_enrichment SET state = 'review' WHERE merchant = ? AND state = 'pending' RETURNING merchant")
              .bind(call.merchant)
          : db
              .prepare(
                "UPDATE merchant_enrichment SET state = 'enriched', brand = ?, category = ?, domain = ?, icon = ?, evidence = ? " +
                  "WHERE merchant = ? AND state = 'pending' RETURNING merchant",
              )
              .bind(call.brand, call.category, call.domain, call.icon ?? null, call.evidence, call.merchant);
      return { applied: (await run(statement.all<{ merchant: string }>())).results.length === 1 };
    }

    return {
      fetch: Effect.gen(function* () {
        const req = (yield* HttpServerRequest.HttpServerRequest).source as Request;
        const url = new URL(req.url);
        const path = url.pathname;
        if (url.hostname !== instance.hostname && !instance.hostAliases.includes(url.hostname))
          return HttpServerResponse.fromWeb(new Response(null, { status: 404 }));
        if (env.FINANCE_CUTOVER_ACTIVE !== "true")
          return HttpServerResponse.fromWeb(new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } }));
        if (instance.hostAliases.includes(url.hostname) && (req.method === "GET" || req.method === "HEAD"))
          return HttpServerResponse.fromWeb(Response.redirect(`https://${instance.hostname}${url.pathname}${url.search}`, 301));
        if (androidReleaseRoute(path)) {
          const signedIn = androidReleaseNeedsSession(path)
            ? Boolean(yield* Auth.sessionEmail(req, (yield* secrets).access.sessionSecret))
            : false;
          const store = yield* androidReleases.raw;
          return HttpServerResponse.fromWeb(yield* Effect.promise(() => serveAndroidRelease(req, signedIn, store)));
        }
        const { access } = yield* secrets;
        const hook = path.match(/^\/hooks\/mono\/(\w+)\/([\w-]+)$/);
        let res: Response;
        if (path === dotPath) {
          const adapter = adapterIdentity();
          if (!adapter) return HttpServerResponse.fromWeb(Response.json({ error: "not found" }, { status: 404 }));
          const services = yield* Effect.context<RuntimeContext>();
          const ctx = (yield* Cloudflare.WorkerExecutionContext).raw;
          const run = Effect.runPromiseWith(services);
          const api = financeApi(req, run, ctx);
          res = yield* Effect.promise(() =>
            handleDotCall(
              req,
              async (nonce, expiry) => {
                const [claimed] = await run(
                  db.batch<{ nonce: string }>([
                    db
                      .prepare("INSERT OR IGNORE INTO dot_adapter_nonces (nonce, expires) VALUES (?, ?) RETURNING nonce")
                      .bind(nonce, expiry),
                    db.prepare("DELETE FROM dot_adapter_nonces WHERE expires < ?").bind(Math.floor(Date.now() / 1000) - 5),
                  ]),
                );
                return claimed.results.length === 1;
              },
              async (code) =>
                (await import("./mcp-code.ts")).executeFinanceCode(
                  api,
                  "private-dot-adapter",
                  ["finance:read", "finance:write"],
                  code,
                  true, // This signed route accepts only server-generated, allowlisted operations.
                  true,
                ),
              adapter,
              undefined,
              (call) => runMerchant(call, api, run),
            ),
          );
        } else if (MCP.test(path) || androidNativeUpdateRoute(path) || androidApiRoute(path)) {
          const services = yield* Effect.context<RuntimeContext>();
          const ctx = (yield* Cloudflare.WorkerExecutionContext).raw;
          const install = androidNativeUpdateRoute(path);
          const email = install || androidApiRoute(path) ? undefined : yield* Auth.sessionEmail(req, access.sessionSecret);
          const store = install ? yield* androidReleases.raw : undefined;
          const oauthStore = yield* oauth.raw;
          const run = Effect.runPromiseWith(services);
          const api = financeApi(req, run, ctx, androidApiRoute(path));
          res = yield* Effect.promise(async () =>
            (await import("./mcp.ts")).handle(
              req,
              { OAUTH_KV: oauthStore },
              ctx,
              api,
              email,
              async (logo) => {
                if (!(await api.model()).txns.some((txn) => txn.merchant === logo.merchant)) return false;
                await run(db.batch([merchantLogoWrite(logo)]));
                return true;
              },
              store ? (request, allowed) => serveNativeAndroidUpdate(request, allowed, store) : undefined,
            ),
          );
        } else if (path === "/auth/login") res = Auth.signInPage(200, undefined, Auth.safeNext(new URL(req.url).searchParams.get("next")));
        else if (path === "/auth/access" && req.method === "GET") res = yield* Auth.startAccessSignIn(req, access);
        else if (path === "/auth/callback") res = yield* Auth.callback(req, access);
        else if (path === "/auth/logout") res = Auth.logout();
        else if (path === "/android/sign-in" && req.method === "GET") res = androidSignInReturn(req);
        else if (hook) res = yield* monoHook(req, hook[1], hook[2]);
        else {
          const email = yield* Auth.sessionEmail(req, access.sessionSecret);
          if (!email && !PUBLIC.test(path)) {
            res = path.startsWith("/api/")
              ? json(`{"error":"signed out"}`, 401)
              : Response.redirect(new URL("/auth/login", req.url).toString(), 302);
          } else if (path === "/api/data") res = yield* data;
          else if (path === "/api/net-worth" && req.method === "GET") res = yield* netWorth;
          else if (path === "/api/refresh" && req.method === "POST") res = yield* refreshIfStale(req);
          else if (path === "/api/me") res = json(JSON.stringify({ email }));
          else if (path === "/api/edits" && req.method === "POST" && email) res = yield* saveEdits(req, email);
          else if (path === "/api/analytics-exclusions" && req.method === "POST" && email) res = yield* saveAnalyticsExclusion(req, email);
          else if (path === "/api/deleted" && req.method === "POST" && email) res = yield* saveDeleted(req, email);
          else if (path === "/api/plans" && req.method === "GET") res = yield* readPlans(req);
          else if (path === "/api/plans" && req.method === "PUT" && email) res = yield* savePlans(req, email);
          else if (path === "/bank/callback") res = bankCallback();
          else if (path.startsWith("/api/")) res = json(`{"error":"not found"}`, 404);
          else res = yield* Effect.promise(() => (env.ASSETS as { fetch: (r: Request) => Promise<Response> }).fetch(req));
        }
        return HttpServerResponse.fromWeb(res);
      }),
    };
  }).pipe(
    Effect.provide([
      Cloudflare.D1.QueryDatabaseBinding,
      Cloudflare.KV.ReadWriteNamespaceBinding,
      Cloudflare.KV.ReadNamespaceBinding,
      Cloudflare.SecretsStore.ReadSecretBinding,
      Cloudflare.Workers.CronEventSourceLive,
    ]),
  ),
);
