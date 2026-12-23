import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import Worker from "./worker/index.ts";

import { instance, assertDeployable } from "./worker/instance.ts";
assertDeployable();
const targetAccount = instance.accountId;
if (process.env.CLOUDFLARE_ACCOUNT_ID !== targetAccount) throw new Error("Cloudflare account does not match instance.local.json");

export default Alchemy.Stack(
  "FamilyFinance",
  { providers: Cloudflare.providers(), state: Cloudflare.state({ accountId: targetAccount }) },
  Effect.gen(function* () {
    const worker = yield* Worker;
    return { url: worker.url };
  }),
);
