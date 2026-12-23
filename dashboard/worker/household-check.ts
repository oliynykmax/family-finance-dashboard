import { MEMBER_IDS, PRIMARY_ID, accountFor } from "../app/domain/Identity.ts";
import { ebAccounts } from "./banks.ts";
const eq = (actual: unknown, expected: unknown) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Unexpected bank account ownership");
};
const rejected = (call: () => unknown) => {
  try {
    call();
  } catch {
    return;
  }
  throw new Error("Invalid owner was accepted");
};
const sessions = Object.fromEntries(
  MEMBER_IDS.map((id) => [
    `OP/${id}`,
    {
      id,
      valid_until: "2099-01-01",
      accounts: [{ uid: id, iban: id, currency: "EUR" }],
    },
  ]),
);
const accounts = ebAccounts(sessions);
eq(
  accounts.map((a) => a.owner),
  MEMBER_IDS,
);
eq(
  accounts.map((a) => a.account),
  MEMBER_IDS.map((id) => (id === PRIMARY_ID ? "op" : accountFor("op", id))),
);
rejected(() =>
  ebAccounts({
    "OP/unknown_test_owner": {
      id: "x",
      valid_until: "2099-01-01",
      accounts: [],
    },
  }),
);
console.log(`Bank account IDs verified for ${MEMBER_IDS.length} members`);
