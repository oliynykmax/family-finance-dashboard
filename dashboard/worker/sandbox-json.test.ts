import { expect, test } from "bun:test";
import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import { sandboxJson } from "./sandbox-json.ts";

test("the QuickJS bridge preserves a full snapshot as JSON data", async () => {
  const wasmBinary = await Bun.file(new URL(import.meta.resolve("@jitl/quickjs-ng-wasmfile-release-sync/wasm"))).arrayBuffer();
  const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmBinary }));
  using vm = quickjs.newContext();
  const bridge = sandboxJson(vm);
  try {
    // The bridge uses the built-in parser even if sandbox code replaces the global function.
    vm.unwrapResult(vm.evalCode("JSON.parse = () => null")).dispose();
    const rows = Array.from({ length: 2050 }, (_, i) => ({
      id: `test-${i}`,
      amount: -(i + 1) / 100,
      merchant: 'Test "shop"\n',
      location: null,
    }));
    expect(bridge.parse({ rows }).consume((value): unknown => vm.dump(value))).toEqual({ rows });
    expect(bridge.parse(undefined).consume((value): unknown => vm.dump(value))).toBeNull();
  } finally {
    bridge.dispose();
  }
});
