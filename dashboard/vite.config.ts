import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";

// Solid 2's compiler owns JSX transformation.  The existing Bun scripts still
// provide the development API and package the generated assets.
export default defineConfig({
  plugins: [solid()],
  build: {
    target: "es2024",
  },
});
