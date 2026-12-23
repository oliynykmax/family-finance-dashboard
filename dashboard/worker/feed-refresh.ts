import * as Effect from "effect/Effect";
import { BankError, type FeedRows, type Row } from "./banks.ts";

const failed = { feed: "", rows: [] as ReadonlyArray<Row> };

/** A failed fetch records the error without saving any of that feed's rows. */
export function refreshFeed<R, SaveError, SaveEnv, FailError, FailEnv>(
  feed: string,
  fetchRows: Effect.Effect<FeedRows, BankError, R>,
  save: (rows: FeedRows) => Effect.Effect<unknown, SaveError, SaveEnv>,
  fail: (feed: string, message: string) => Effect.Effect<unknown, FailError, FailEnv>,
) {
  return fetchRows.pipe(
    Effect.flatMap((rows) => save(rows).pipe(Effect.as({ feed, rows: rows.rows }))),
    Effect.catchIf(
      (error): error is BankError => error instanceof BankError,
      (error) => fail(feed, error.message).pipe(Effect.as(failed)),
    ),
    Effect.catchCause((cause) => fail(feed, String(cause).slice(0, 300)).pipe(Effect.as(failed))),
  );
}
