# Reporting and personal bank connections

The default remains EUR and Europe/Helsinki. Configure presentation at the **instance** level in the ignored `dashboard/members.local.toml`:

```toml
[reporting]
currency = "USD"
eurRate = 1.25
timeZone = "America/New_York"
```

Use an ISO 4217 currency and IANA time zone. The example rate is deliberately fictional: supply your own explicit rate (units of display currency for one EUR). EUR must use rate 1. Run your usual build and redeploy. Web and Android show the conversion rate and original bank money; agents can call `finance.reporting()` to discover the settings.

This is a **fixed-rate presentation**, not a multi-currency accounting migration. The stored ledger amount, plan cents, transaction totals returned to API clients, and historical net-worth values remain EUR. Existing bank-record dates remain the provider's dates; the configured zone controls the current day/month, editing cutoff, forecast coverage and snapshot grouping. Choose the report zone before live use: changing it does not rewrite historic bank dates or stored snapshots. Enter and save budgets in EUR; converted display figures are estimates. Historical FX and native non-EUR accounting are not implemented.

## Personal connections

Each member has a stable ledger ID; add them through the existing roster flow before configuring credentials. Store credentials in Cloudflare Secrets Store (not in TOML or JSON). Add optional per-member **secret names** to `dashboard/instance.local.json` and redeploy:

```json
{
  "monobankSecrets": {
    "alex": "MONO_A",
    "blair": "MONO_B"
  },
  "trading212Secrets": {
    "alex": { "id": "T2_A_ID", "secret": "T2_A_KEY" },
    "blair": { "id": "T2_B_ID", "secret": "T2_B_KEY" }
  },
  "bybitSecrets": {
    "blair": { "id": "BB_B_ID", "secret": "BB_B_KEY" }
  }
}
```

There is one Trading 212 and one Bybit account per member, not arbitrary replicate accounts. The primary member retains account IDs `t212` and `bybit` so legacy edits, history and snapshots remain valid; other members get `t212_<id>` and `bybit_<id>`. Their transaction identifiers include the account ID, so references do not collide across connections. Existing legacy `feeds.trading212` and `feeds.bybit` and their secret-name fields still work; conflicting legacy bindings or reused secret names are rejected. Member selections must already exist when the connection is fetched; unknown IDs are reported as feed errors, never auto-assigned to another member.

Provider limits stay explicit: Enable Banking accepts supported EUR OP/Nordea/Revolut account configurations per member; Monobank statements use a UAH Black card and convert using observed rates; Trading 212 uses EUR live account and EUR transactions; Bybit EU uses EUR card history and EUR-valued balances. The old guessed 50 UAH/EUR fallback has been removed. After upgrading, run one successful Monobank refresh with an observed rate before relying on webhook imports; if the rate is unavailable, the feed reports an error instead of minting a converted amount. Existing stored transactions are not rewritten. API keys must be read-only. Never configure the same real account under different member IDs. Ambiguous external broker deposits still follow configured merchant transfer rules; own-member transfers can be inferred when that broker account is known in the ledger. Review ambiguous imports rather than assuming that every similarly named merchant is the same account.
