import { readFile, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
const ruleNames = [
  "merchants",
  "brands",
  "offsets",
  "rebook",
  "overrides",
  "places",
  "transferAliases",
  "accounts",
  "transferPatterns",
  "incomeEvents",
];

export async function staticData() {
  const rules: Record<string, unknown> = Object.fromEntries(
    await Promise.all(
      ruleNames.map(
        async (name) =>
          [
            name,
            JSON.parse(
              await readFile(join(root, "rules.local", name + ".json"), "utf8").catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error;
                return readFile(join(root, "rules", name + ".json"), "utf8");
              }),
            ) as unknown,
          ] as const,
      ),
    ),
  );
  const files = new Map<string, string>();
  for (const folder of ["rules/logos", "build/logos", "rules.local/logos"]) {
    const path = join(root, folder);
    const entries = await readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const file of entries) {
      if (file.isFile() && file.name.endsWith(".png")) files.set(file.name, join(path, file.name));
    }
  }
  const entries = await Promise.all(
    [...files].map(async ([name, source]) => {
      const domain = basename(name, ".png");
      const logo = await readFile(source);
      const asset = logo[0] === 0xff && logo[1] === 0xd8 ? domain + ".jpg" : name;
      return { domain, asset, source };
    }),
  );
  const logos = Object.fromEntries(entries.map(({ domain, asset }) => [domain, "/logos/" + encodeURIComponent(asset)]));
  return { rules: { ...rules, logos }, files: new Map(entries.map(({ asset, source }) => [asset, source])) };
}
