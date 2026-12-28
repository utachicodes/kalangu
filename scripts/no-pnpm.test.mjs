// The repo uses Bun (#137). Contributor-facing text and runtime hints must not
// tell anyone to run pnpm. History (the changelog) and this guard are exempt.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const skipDirs = new Set([".git", "node_modules", "dist", ".vercel", ".turbo"]);

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!skipDirs.has(e.name)) out.push(...walk(join(dir, e.name)));
    } else if (e.isFile()) out.push(relative(root, join(dir, e.name)).split(sep).join("/"));
  }
  return out;
}
const exempt = new Set([
  "CHANGELOG.md",
  "site/docs/changelog/index.html",
  "scripts/setup.test.mjs",
  "scripts/no-pnpm.test.mjs",
]);

test("no file tells contributors to use pnpm", () => {
  const files = walk(root)
    .filter((f) => !exempt.has(f) && !/(^|\/)\.env/.test(f) && !/\.(png|jpg|jpeg|gif|ico|woff2?|pdf|lock)$/.test(f));
  const hits = [];
  for (const f of files) {
    let text;
    try { text = readFileSync(join(root, f), "utf8"); } catch { continue; }
    text.split("\n").forEach((line, i) => {
      if (/\bpnpm\b/i.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});
