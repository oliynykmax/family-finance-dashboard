// The Worker imports .wasm files as compiled WebAssembly.Module objects; Bun imports them as file paths. This makes
// `bun test` match the Worker, so tests can run agent code in the QuickJS sandbox (worker/sandbox.ts).
import { plugin } from "bun";
import { readFileSync } from "node:fs";

plugin({
  name: "worker-wasm",
  setup(build) {
    build.onLoad({ filter: /\.wasm$/ }, ({ path }) => ({
      loader: "object",
      exports: { default: new WebAssembly.Module(readFileSync(path)) },
    }));
  },
});
