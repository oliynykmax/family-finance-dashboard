import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";
import { householdToml } from "./scripts/household-toml.ts";

// Solid 2's compiler owns JSX transformation.  The existing Bun scripts still
// provide the development API and package the generated assets.
export default defineConfig({
  plugins: [{ ...householdToml(), enforce: "pre" }, solid()],
  build: {
    target: "es2024",
  },
});
