// The loading page of every view, rendered from the app itself, so src/app.html can show one before the bundle arrives.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createServer, isRunnableDevEnvironment, type ViteDevServer } from "vite";
import type { loadingShell } from "../app/shells.tsx";
import { root } from "./static.ts";

// One path per loading look. src/app.html fills in the month titles and the member boxes as it shows one.
const PATHS = ["/", "/payments", "/year", "/net-worth", "/planning", "/month/2026-01", "/category/loading"];

// Vite compiles the app's JSX for the server; nothing is served. The dev server renders the page on each load, so one
// Vite server answers every call and compiles the app again only after one of its files changed.
let vite: Promise<ViteDevServer> | undefined;
let compiled = 0;

const latestChange = () =>
  Math.max(
    ...["dashboard/app", "dashboard/core"].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map((file) => statSync(join(root, dir, file)).mtimeMs),
    ),
  );

/** A `<template id="loading-NAME">` per view, NAME being the `data-loading` value the app sets while that view loads. */
export async function loadingShells() {
  const server = await (vite ??= createServer({
    configFile: join(root, "dashboard/vite.config.ts"),
    root: join(root, "dashboard"),
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
    logLevel: "error",
  }));
  // Nothing watches the files, so a change to any of them since the last call compiles them all again.
  const changed = latestChange();
  const ssr = server.environments.ssr;
  if (!isRunnableDevEnvironment(ssr)) throw new Error("Vite's ssr environment cannot run modules.");
  if (changed !== compiled) {
    ssr.moduleGraph.invalidateAll();
    ssr.runner.clearCache();
  }
  compiled = changed;
  const shells = await ssr.runner.import<{ loadingShell: typeof loadingShell }>("/app/shells.tsx");
  return PATHS.map((path) => {
    const { name, html } = shells.loadingShell(path);
    // The comments mark components for hydration, which this copy never does.
    return `<template id="loading-${name}">${html.replace(/<!--[^>]*-->/g, "")}</template>`;
  }).join("");
}

/** Stops the server behind loadingShells, so a one-off build can exit. */
export const closeShells = async () => {
  const server = vite;
  vite = undefined;
  await (await server)?.close();
};
