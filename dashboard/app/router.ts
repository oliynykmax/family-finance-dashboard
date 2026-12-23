// The address bar as a signal: link clicks inside the app, back and forward, scroll positions, focus and the
// announcement of the new page, as the dashboard always handled them.
import { type Accessor, createSignal, flush } from "solid-js";
import { type AppRoute, parseRoute } from "./routes.ts";

export interface Router {
  readonly route: Accessor<AppRoute>;
  /** Opens an href like a link to it: a new history entry, the top of the new page. */
  readonly push: (href: string) => void;
  /** Changes the address within the page: a new history entry, no scroll, no announcement, focus stays. */
  readonly quiet: (href: string) => void;
}

/** A router fixed at one route, for rendering on the server. */
export const staticRouter = (route: AppRoute): Router => ({ route: () => route, push: () => {}, quiet: () => {} });

export function browserRouter(): Router {
  const here = () => location.pathname + location.search;
  const [route, setRoute] = createSignal<AppRoute>(parseRoute(here()) ?? { _tag: "Other" });

  // Each entry knows its place in the history, so back and forward find the position saved when it was left.
  const positions = new Map<number, { readonly x: number; readonly y: number }>();
  const savedIndex = () => {
    const state = history.state as { readonly index?: unknown } | null;
    return typeof state?.index === "number" ? state.index : 0;
  };
  let index = savedIndex();
  if ((history.state as { readonly index?: unknown } | null)?.index !== index)
    history.replaceState({ ...(history.state as object | null), index }, "");
  history.scrollRestoration = "manual";

  const live = document.createElement("div");
  live.setAttribute("aria-live", "assertive");
  live.setAttribute("aria-atomic", "true");
  live.setAttribute(
    "style",
    "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0",
  );
  document.body.appendChild(live);
  let announcing = 0;

  const settled = (pop: boolean) => {
    const saved = pop ? positions.get(index) : undefined;
    scrollTo(saved?.x ?? 0, saved?.y ?? 0);
    const body = document.body;
    if (document.activeElement === null || document.activeElement === body) {
      const tabindex = body.getAttribute("tabindex");
      body.setAttribute("tabindex", "-1");
      body.focus({ preventScroll: true });
      if (tabindex === null) body.removeAttribute("tabindex");
      else body.setAttribute("tabindex", tabindex);
    }
    const text = document.title.trim() || (document.querySelector("main h1")?.textContent ?? "").trim() || location.pathname;
    const seq = ++announcing;
    live.textContent = "";
    requestAnimationFrame(() => {
      if (seq === announcing) live.textContent = text;
    });
  };

  const go = (href: string, quiet: boolean) => {
    const next = parseRoute(href);
    if (!next) return location.assign(href);
    const url = new URL(href, location.href);
    if (url.pathname + url.search === here()) return;
    positions.set(index, { x: scrollX, y: scrollY });
    history.pushState({ index: ++index }, "", url.pathname + url.search + url.hash);
    setRoute(next);
    flush();
    if (!quiet) settled(false);
  };

  addEventListener("popstate", () => {
    index = savedIndex();
    setRoute(parseRoute(here()) ?? { _tag: "Other" });
    flush();
    settled(true);
  });
  // Links are plain anchors. A click is the app's when the routes know its href and nothing asks for the browser's way.
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event
      .composedPath()
      .find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement && node.hasAttribute("href"));
    if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
    const url = new URL(anchor.getAttribute("href")!, document.baseURI);
    if (url.origin !== location.origin || !parseRoute(url.pathname + url.search)) return;
    event.preventDefault();
    go(url.pathname + url.search + url.hash, false);
  });

  return { route, push: (href) => go(href, false), quiet: (href) => go(href, true) };
}
