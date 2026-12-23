import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { root } from "./static.ts";
const config = join(root, "dashboard/instance.local.json");
if (!(await Bun.file(config).exists())) await copyFile(join(root, "dashboard/instance.example.json"), config);
const labels = join(root, "dashboard/member-labels.local.json");
if (!(await Bun.file(labels).exists())) await copyFile(join(root, "dashboard/member-labels.example.json"), labels);
await mkdir(join(root, "rules.local"), { recursive: true });
console.log("Instance configuration: dashboard/instance.local.json. Complete it before deployment.");
