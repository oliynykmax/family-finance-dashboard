// The bank refresh: not started, reading, done, failed, or reading again after a failure (still showing the failure).
export type Banks = "unchecked" | "checking" | "checked" | "failed" | "retrying";

// "auto" is the check when the data first comes in, "click" the header's refresh button.
export type BanksEvent = "auto" | "click" | "succeeded" | "failed";

export const refreshFailed = (banks: Banks) => banks === "failed" || banks === "retrying";

const reading = (banks: Banks) => banks === "checking" || banks === "retrying";

/** Where the refresh goes on an event. An event that doesn't apply leaves it where it is, so no read starts. */
export function nextBanks(banks: Banks, event: BanksEvent): Banks {
  switch (event) {
    case "auto":
      return banks === "unchecked" ? "checking" : banks;
    case "click":
      return reading(banks) ? banks : refreshFailed(banks) ? "retrying" : "checking";
    case "succeeded":
      return reading(banks) ? "checked" : banks;
    case "failed":
      return reading(banks) ? "failed" : banks;
  }
}
