// Build the actual production entry through Alchemy's Worker bundler without credentials or network calls.
import { WorkerBundle } from "@alchemy.run/cloudflare/Workers/Sources/Rolldown";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import { householdWorkerBuild } from "./household-toml.ts";

const checked = await Effect.runPromise(
  Effect.gen(function* () {
    const bundler = yield* WorkerBundle;
    return yield* bundler.build({
      id: "Finance",
      main: new URL("../worker/index.ts", import.meta.url).pathname,
      compatibility: { date: "2026-11-01", flags: [] },
      entry: { kind: "effect", exports: {} },
      stack: { name: "FamilyFinance", stage: "bundle-check" },
      extraOptions: householdWorkerBuild,
    });
  }).pipe(Effect.provide(BunServices.layer)),
);
console.log(`Worker bundle verified: ${checked.files.length} file(s)`);
