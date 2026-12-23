// The loading page of every view, rendered on the server from the app itself, so src/app.html can show one before
// the bundle arrives. scripts/shells.ts loads this module through Vite, which compiles it for the server.
import { renderToString } from "@solidjs/web";
import { helsinkiToday } from "#domain/format.ts";
import { pending } from "#queries/DashboardData.ts";
import { App, loadingName } from "./App.tsx";
import { staticRouter } from "./router.ts";
import { parseRoute } from "./routes.ts";

/** The app at `url` before any data is in, and the `data-loading` mark it gives <html> there. */
export function loadingShell(url: string) {
  const route = parseRoute(url) ?? { _tag: "Other" };
  const html = renderToString(() => (
    <App
      router={staticRouter(route)}
      today={helsinkiToday()}
      member="all"
      theme={null}
      systemDark={false}
      masked={false}
      data={pending()}
      balances={pending}
      reloadBalances={() => {}}
      plans={pending}
    />
  ));
  return { name: loadingName(route), html };
}
