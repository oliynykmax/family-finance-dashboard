# Finance Dashboard

Self-hosted finance dashboard for individuals and households.

- Payments, merchant categories and recurring expenses
- Income, spending forecasts and monthly budgets
- Net worth and individual or joint account views
- Optional bank sync, CSV/OFX import and export

![Analytics with fictional transactions](docs/dashboard.webp)

## Try it locally

Tested with [Bun](https://bun.sh/) 1.5.0.

```sh
git clone https://github.com/oliynykmax/finance-dashboard.git
cd finance-dashboard/dashboard
bun install --frozen-lockfile
bun run dev
```

Open <http://127.0.0.1:5173>. The demo uses fictional data and resets on exit.

## Self-host

[Deploy on Cloudflare](docs/self-hosting.md) using your own Workers, D1, KV and Access account.

Start with a solo or multi-member household in TOML; manage members through MCP without redeploying. [Configure reporting currencies, time zones and personal bank connections](docs/reporting-and-connections.md). [Build the Android app](android/README.md) for your own server.

[Data portability](docs/data-portability.md) · [Merchant rules](docs/merchant-rules.md) · [MCP](docs/self-hosting.md#connect-an-agent-mcp) · [Upgrade and rollback](docs/upgrading.md) · [Development checks](docs/development.md)

## License

[MIT](LICENSE). Third-party assets retain their respective licenses.
