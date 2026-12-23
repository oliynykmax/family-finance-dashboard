import { Schema } from "effect";
import { NetWorth } from "#domain/NetWorth.ts";
import { getJson, query } from "./DashboardData.ts";

// The family's bank balances and the total over time, loaded once Net worth first shows. A bank refresh reloads them.
export const netWorth = () => query(async () => Schema.decodeUnknownSync(NetWorth)(await getJson("/api/net-worth")));
