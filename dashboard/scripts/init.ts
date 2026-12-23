import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { root } from "./static.ts";
const config = join(root, "dashboard/instance.local.json");
if (!(await Bun.file(config).exists())) await copyFile(join(root, "dashboard/instance.example.json"), config);
const labels = join(root, "dashboard/member-labels.local.json");
if (!(await Bun.file(labels).exists())) await copyFile(join(root, "dashboard/member-labels.example.json"), labels);
const identities = join(root, "dashboard/member-ids.local.ts");
if (!(await Bun.file(identities).exists())) await copyFile(join(root, "dashboard/member-ids.example.ts"), identities);
const household = join(root, "dashboard/members.local.toml");
if (!(await Bun.file(household).exists())) await copyFile(join(root, "dashboard/members.example.toml"), household);
await mkdir(join(root, "rules.local"), { recursive: true });
if (process.argv.includes("--guide")) await (await import("./setup-guide.ts")).guidedSetup(config, household);
else if (!process.argv.includes("--quiet"))
  console.log("Instance configuration: dashboard/instance.local.json. Complete it before deployment.");
