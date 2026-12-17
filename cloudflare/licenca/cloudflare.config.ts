import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.js" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "estoque-licenca",
    compatibilityDate: "2026-12-08",
    entrypoint,
    env: {
      DB: bindings.d1({ name: "estoque-licenca-db" }),
      ADMIN_TOKEN: bindings.secret(),
    },
  },
});
