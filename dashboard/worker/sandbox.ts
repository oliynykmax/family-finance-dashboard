// Runs an agent's JavaScript in QuickJS (compiled to Wasm) inside this Worker. The code sees only `finance.*` and
// console; host functions take and return JSON. Memory, stack and time are capped.
import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import wasmModule from "../node_modules/@jitl/quickjs-ng-wasmfile-release-sync/dist/emscripten-module.wasm";
import { newQuickJSWASMModuleFromVariant, newVariant, shouldInterruptAfterDeadline, type QuickJSWASMModule } from "quickjs-emscripten-core";

import { sandboxJson } from "./sandbox-json.ts";

type Fns = Record<string, (arg: unknown) => Promise<unknown>>;
export type Outcome = { result?: unknown; error?: string; logs: string[] };

const errorText = (e: unknown) => {
  if (typeof e !== "object" || !e) return String(e);
  const { name, message } = e as { name?: unknown; message?: unknown };
  return `${typeof name === "string" ? name : "Error"}: ${typeof message === "string" ? message : JSON.stringify(e)}`;
};

let quickjs: Promise<QuickJSWASMModule> | undefined;

export async function execute(code: string, fns: Fns, timeoutMs = 30_000): Promise<Outcome> {
  const qjs = await (quickjs ??= newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmModule })));
  const deadline = Date.now() + timeoutMs;
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(64 * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
  const vm = runtime.newContext();
  const bridge = sandboxJson(vm);
  const logs: string[] = [];
  let pending = 0;
  try {
    const log = vm.newFunction("log", (...args) => {
      logs.push(args.map((a) => (vm.typeof(a) === "string" ? vm.getString(a) : JSON.stringify(vm.dump(a)))).join(" "));
    });
    const console = vm.newObject();
    vm.setProp(console, "log", log);
    vm.setProp(console, "error", log);
    vm.setProp(vm.global, "console", console);
    console.dispose();
    log.dispose();

    const finance = vm.newObject();
    for (const [name, fn] of Object.entries(fns)) {
      const handle = vm.newFunction(name, (arg) => {
        const input: unknown = arg === undefined ? undefined : vm.dump(arg);
        const promise = vm.newPromise();
        pending++;
        void fn(input).then(
          (value) => {
            if (!vm.alive) return;
            try {
              bridge.parse(value).consume((v) => promise.resolve(v));
            } catch (e) {
              vm.newError(e instanceof Error ? e.message : String(e)).consume((err) => promise.reject(err));
            }
          },
          (e: unknown) => {
            if (!vm.alive) return;
            const err = vm.newError(e instanceof Error ? e.message : String(e));
            promise.reject(err);
            err.dispose();
          },
        );
        void promise.settled.then(() => {
          pending--;
          if (vm.alive) runtime.executePendingJobs();
        });
        return promise.handle;
      });
      vm.setProp(finance, name, handle);
      handle.dispose();
    }
    vm.setProp(vm.global, "finance", finance);
    finance.dispose();

    const started = vm.evalCode(`(async () => JSON.stringify((await (${code})()) ?? null))()`, "agent.js");
    if (started.error) {
      const error = errorText(vm.dump(started.error));
      started.error.dispose();
      return { error, logs };
    }
    const settled = vm.resolvePromise(started.value);
    started.value.dispose();
    runtime.executePendingJobs();
    const timer = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Timed out")), Math.max(0, deadline - Date.now())));
    const out = await Promise.race([settled, timer]);
    if (out.error) {
      const error = errorText(vm.dump(out.error));
      out.error.dispose();
      return { error, logs };
    }
    const json = vm.getString(out.value);
    out.value.dispose();
    return { result: JSON.parse(json), logs };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), logs };
  } finally {
    if (pending === 0) {
      bridge.dispose();
      vm.dispose();
      runtime.dispose();
    }
  }
}
