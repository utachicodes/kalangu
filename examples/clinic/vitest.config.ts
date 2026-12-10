import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const pkg = (name: string) => fileURLToPath(new URL(`../../packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  test: {
    // The file-backed SQLite tests (sqliteStore.test.ts) took 7.5 s and 10.7 s
    // on the Windows CI runner on 10 Dec 2026, over the default 5 s, while the
    // in-memory test in the same file took 6 ms. Slow file I/O, not a hang.
    testTimeout: 20_000,
  },
  resolve: {
    alias: {
      "@kalangu/core": pkg("core"),
      "@kalangu/sim": pkg("sim"),
      "@kalangu/sms": pkg("sms"),
      "@kalangu/ussd": pkg("ussd"),
    },
  },
});
