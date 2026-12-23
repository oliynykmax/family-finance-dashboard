# Merchant rules

The Finnish starter catalog classifies 36 common chains via 54 exact aliases. Ten images are bundled locally; see [image credits](../rules/logos/NOTICE.md). Merchants without a logo use a category icon. User category edits take precedence and live in D1.

## Customize

Put overrides in ignored `rules.local/`, using the JSON names in [rules/](../rules/). A local `merchants.json` or `brands.json` replaces that starter file. Place authorized PNGs in `rules.local/logos/` named by merchant domain.

Rules cover merchant and category mapping, logo domains, exact transfer aliases, account names, offsets, rebooking and map locations. Use a normalized merchant key and target member ID, `joint`, `self` or `cash` for transfer aliases. `transferPatterns.json` accepts bounded merchant-name patterns; `incomeEvents.json` can assign income to a historical event.

Keep private rules and images out of Git. Map tiles can disclose the displayed area to the tile provider when you open a map.
