// The dashboard page: src/app.html with its module script swapped for the bundled app/main.tsx.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import { D3_SCRIPT } from "../app/components/charts/libs.ts";
import { loadingShells } from "./shells.ts";
import { root } from "./static.ts";

/** Bundles app/main.tsx and returns the page that loads it, plus the bundle's files. */
export async function page({ production }: { production: boolean }) {
  const built = await build({
    configFile: join(root, "dashboard/vite.config.ts"),
    define: { PRODUCTION: JSON.stringify(production) },
    build: {
      write: false,
      minify: production,
      sourcemap: production ? false : "inline",
      rollupOptions: {
        input: join(root, "dashboard/app/main.tsx"),
        output: { entryFileNames: "[name]-[hash].js", chunkFileNames: "[name]-[hash].js", assetFileNames: "[name]-[hash][extname]" },
      },
    },
  });
  if (!("output" in built)) throw new Error("Vite started a watcher instead of returning the browser bundle.");
  const output = built.output;
  const files = output
    .filter((file) => file.type === "chunk" || file.type === "asset")
    .map((file) => ({
      name: file.fileName,
      body: file.type === "chunk" ? file.code : typeof file.source === "string" ? file.source : Buffer.from(file.source).toString(),
    }));
  const entry = files.find((f) => f.name.endsWith(".js"));
  if (!entry) throw new Error("The bundle has no JavaScript entry");
  const html = await readFile(join(root, "dashboard/src/app.html"), "utf8");
  const bootstrap = '<link rel="modulepreload" href="/app/main.ts" id="app" />';
  if (!html.includes(bootstrap)) throw new Error("The app/main.ts preload is missing from src/app.html");
  if (!html.includes(D3_SCRIPT)) throw new Error("src/app.html and libs.ts must use the same D3 URL");
  const shells = "<!-- loading pages -->";
  if (!html.includes(shells)) throw new Error("The loading pages' place is missing from src/app.html");
  return {
    html: html
      .replace(bootstrap, `<link rel="modulepreload" href="/assets/${entry.name}" id="app" />`)
      .replace(shells, await loadingShells())
      .replace('href="/logout"', 'href="/auth/logout"'),
    assets: files,
  };
}
