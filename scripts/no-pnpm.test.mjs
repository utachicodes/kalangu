// The repo uses Bun (#137). Contributor-facing text and runtime hints must not
// tell anyone to run pnpm. History (the changelog) and this guard are exempt.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("..", import.meta.url).pathname;
const exempt = new Set([
  "CHANGELOG.md",
  "site/docs/changelog/index.html",
  "scripts/setup.test.mjs",
  "scripts/no-pnpm.test.mjs",
]);

test("no tracked file tells contributors to use pnpm", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((f) => f && !exempt.has(f) && !/\.(png|jpg|jpeg|gif|ico|woff2?|pdf|lock)$/.test(f));
  const hits = [];
  for (const f of files) {
    let text;
    try { text = readFileSync(root + f, "utf8"); } catch { continue; }
    text.split("\n").forEach((line, i) => {
      if (/\bpnpm\b/i.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});
