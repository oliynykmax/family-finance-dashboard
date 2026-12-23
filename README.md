# Finance Dashboard

Self-hosted household finance dashboard for tracking money together.

- Payments, merchant categories and recurring expenses
- Income, spending forecasts and monthly budgets
- Net worth and individual or joint account views
- Optional bank sync or statement imports

![Analytics with fictional transactions](docs/dashboard.webp)

## Try it locally

Tested with [Bun](https://bun.sh/) 1.5.0.

```sh
git clone https://github.com/oliynykmax/family-finance-dashboard.git
cd family-finance-dashboard/dashboard
bun install --frozen-lockfile
bun run dev
```

Open <http://127.0.0.1:5173>. The demo uses fictional data and resets on exit.

## Self-host

[Deploy on Cloudflare](docs/self-hosting.md) using your own Workers, D1, KV and Access account.

Start with a solo or multi-member household in TOML; manage members through MCP without redeploying. Reporting uses EUR and Finnish-local dates. [Build the Android app](android/README.md) for your own server.

[Configure merchant rules](docs/merchant-rules.md) · [Development checks](docs/development.md)

## License

[MIT](LICENSE). Third-party assets retain their respective licenses.
