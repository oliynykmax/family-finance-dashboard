import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";

import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const maxStatementRows = 100000;
export const maxStatementBytes = 64 * 1024 * 1024;

export async function readStatement(path: string) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maxStatementBytes) throw new Error("Statement must be a file of at most 64 MiB");
  // Reject legacy codepages rather than silently replace merchant names with U+FFFD.
  return new TextDecoder("utf-8", { fatal: true }).decode(await Bun.file(path).arrayBuffer());
}

export async function privateOutputPath(path: string) {
  const absolute = resolve(path);
  const parent = await realpath(dirname(absolute));
  const root = await realpath(fileURLToPath(new URL("../../", import.meta.url)));
  const fromRoot = relative(root, parent);
  if (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(".." + sep))
    throw new Error("Write financial artifacts outside the repository");
  return absolute;
}

export async function writePrivate(path: string, contents: string) {
  const handle = await open(await privateOutputPath(path), "wx", 0o600);
  try {
    await handle.writeFile(contents);
  } finally {
    await handle.close();
  }
}

export async function fileDigest(path: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest("hex"), bytes };
}
