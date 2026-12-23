import type { QuickJSContext } from "quickjs-emscripten-core";

export function sandboxJson(vm: QuickJSContext) {
  // Capture the intrinsic before agent code runs, so changing global JSON cannot affect the bridge.
  const parser = vm.getProp(vm.global, "JSON").consume((json) => vm.getProp(json, "parse"));
  return {
    parse(value: unknown) {
      // Parsing JSON inside QuickJS avoids compiling a transaction list as a JavaScript program.
      return vm.newString(JSON.stringify(value ?? null)).consume((input) => vm.unwrapResult(vm.callFunction(parser, vm.undefined, input)));
    },
    dispose: () => parser.dispose(),
  };
}
