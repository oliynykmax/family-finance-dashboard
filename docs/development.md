# Development checks

Built with Bun, Solid, Effect and Cloudflare Workers.

From `dashboard/`:

```sh
bun install --frozen-lockfile
bun run setup
bun run check
bun run test:worker-bundle
bun run lint
bun test
bun run build
bunx playwright-core install chromium
bun run test:smoke
```

CI tests solo, four-member, default and alternate persistent household member IDs, builds the app, runs the Chromium demo checks and scans the source for secrets. It does not deploy or use bank credentials. Fonts and chart libraries are bundled from pinned packages.
