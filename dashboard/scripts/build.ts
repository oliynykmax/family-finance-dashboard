// Builds dist/ for the Worker's static assets: the page, its bundle, public/, rules.json, logos, and a service worker
// that caches exactly these files under a content hash.
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { page } from "./page.ts";
import { closeShells } from "./shells.ts";
import { root, staticData } from "./static.ts";
import { vendorFiles } from "./vendor.ts";
import { dirname } from "node:path";

const out = join(root, "dashboard/dist");
await rm(out, { recursive: true, force: true });
await cp(join(root, "dashboard/public"), out, { recursive: true });

await Promise.all(
  [...vendorFiles].map(async ([name, source]) => {
    const destination = join(out, "vendor", name);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }),
);

const association = join(root, "instance-assets.local/.well-known/assetlinks.json");
if (await Bun.file(association).exists()) {
  await mkdir(join(out, ".well-known"), { recursive: true });
  await copyFile(association, join(out, ".well-known/assetlinks.json"));
}
const { html, assets } = await page({ production: true });
await closeShells();
await mkdir(join(out, "assets"));
await writeFile(join(out, "index.html"), html);
await Promise.all(assets.map((a) => writeFile(join(out, "assets", a.name), a.body)));

const { rules, files } = await staticData();
await mkdir(join(out, "logos"));
await Promise.all([...files].map(([name, source]) => copyFile(source, join(out, "logos", name))));
await writeFile(join(out, "rules.json"), JSON.stringify(rules));

const shell = [
  "/",
  "/manifest.webmanifest",
  ...(await readdir(join(out, "icons"))).sort().map((name) => "/icons/" + name),
  ...assets.map((a) => "/assets/" + a.name).sort(),
];
const worker = await readFile(join(out, "sw.js"), "utf8");
const hash = createHash("sha256").update(worker);
for (const path of shell) hash.update(path).update(await readFile(join(out, path === "/" ? "index.html" : path)));
await writeFile(
  join(out, "sw.js"),
  worker.replace('["/"]', JSON.stringify(shell)).replace('"development"', JSON.stringify(hash.digest("hex").slice(0, 16))),
);
console.log(`dist: ${shell.length} shell files, ${files.size} logos`);
