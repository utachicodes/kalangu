#!/usr/bin/env node
/**
 * Sets up a fresh clone in one command: checks Node, installs Bun (the
 * version the repository pins) when missing, installs every package from
 * the lockfile, and builds. It needs nothing but Node, so it works before
 * Bun is installed, and it is safe to run again: when nothing has changed
 * since the last run it says so and stops.
 *
 *   node scripts/setup.mjs           set up, or confirm it is already done
 *   node scripts/setup.mjs --force   install and build again anyway
 *
 * VS Code runs it when the folder opens (.vscode/tasks.json, "Kalangu: set up").
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The packages need Node 20; the Ndiédieng example needs 22.13 (node:sqlite). */
export const NODE_RECOMMENDED = [22, 13];
export const NODE_MINIMUM = [20, 0];
const STAMP = join(ROOT, "node_modules", ".kalangu-setup");
const PACKAGES = ["core", "ussd", "sms", "sim"];

/** True when `version` ("v22.13.1" or "22.13.1") is at least `[major, minor]`. */
export function atLeast(version, [major, minor]) {
  const [maj = 0, min = 0] = version.replace(/^v/, "").split(".").map(Number);
  return maj > major || (maj === major && min >= minor);
}

/** The Bun version in a package.json's `packageManager` field ("bun@1.4.5" → "1.4.5"), or null. */
export function pinnedBun(packageJson) {
  const match = /^bun@(\d+\.\d+\.\d+)/.exec(packageJson.packageManager ?? "");
  return match ? match[1] : null;
}

/** What a finished setup depends on: the lockfile, the Bun version and the Node major version. */
export function fingerprint(lockfile, bunVersion, nodeVersion) {
  return createHash("sha256")
    .update(lockfile)
    .update(`\0${bunVersion ?? ""}\0${nodeVersion.replace(/^v/, "").split(".")[0]}`)
    .digest("hex");
}

const say = (line = "") => process.stdout.write(`${line}\n`);
const run = (command, args) =>
  spawnSync(command, args, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" }).status === 0;
const quiet = (command, args) =>
  spawnSync(command, args, { cwd: ROOT, stdio: "ignore", shell: process.platform === "win32" }).status === 0;

function bunInstalledPath() {
  return join(homedir(), ".bun", "bin", process.platform === "win32" ? "bun.exe" : "bun");
}

function nextSteps() {
  say();
  say("Next:");
  say("  bun demo      a keypad phone in your terminal (dial *384*1#)");
  say("  bun run test      every test");
  say("  bun run --cwd examples/ndiedieng start   the Ndiédieng example on http://localhost:3000");
  say("  Docs: https://kalangu.utachi.website/docs/");
}

function main(argv) {
  const force = argv.includes("--force");
  say("Kalangu setup");
  say();

  // 1. Node.
  const node = process.versions.node;
  if (!atLeast(node, NODE_MINIMUM)) {
    say(`Node ${node} is too old: Kalangu needs Node 20 or later, and 22.13 or later for the Ndiédieng example.`);
    say(
      process.platform === "win32"
        ? "Install the LTS from https://nodejs.org, or in PowerShell: winget install OpenJS.NodeJS.LTS. Then open a new terminal and run this again."
        : "Install the LTS from https://nodejs.org, then open a new terminal and run this again.",
    );
    return 1;
  }
  say(`Node ${node}: ok`);
  if (!atLeast(node, NODE_RECOMMENDED)) {
    say("  The packages work on it, but the Ndiédieng example needs Node 22.13 or later.");
  }

  // 2. Bun: the one on the PATH, else install the pinned release.
  const pinned = pinnedBun(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")));
  let bun = "bun";
  if (quiet("bun", ["--version"])) {
    say("Bun: ok");
  } else {
    say(`Bun is not installed: installing ${pinned ?? "latest"} from bun.sh.`);
    if (process.platform === "win32") {
      run("powershell", ["-NoProfile", "-Command", "irm bun.sh/install.ps1 | iex"]);
    } else {
      spawnSync("curl -fsSL https://bun.sh/install | bash", { cwd: ROOT, stdio: "inherit", shell: true });
    }
    const candidate = bunInstalledPath();
    if (!existsSync(candidate)) {
      say("Bun installation did not produce a binary. Install it by hand from https://bun.sh, then run this again.");
      return 1;
    }
    bun = candidate;
    say(`Bun: installed at ${candidate}`);
  }

  // 3. Already done?
  const bunVersion = spawnSync(bun, ["--version"], { encoding: "utf8", shell: process.platform === "win32" }).stdout?.trim() ?? pinned;
  const print = fingerprint(readFileSync(join(ROOT, "bun.lock")), bunVersion, node);
  const built = PACKAGES.every((name) => existsSync(join(ROOT, "packages", name, "dist")));
  if (!force && built && existsSync(STAMP) && readFileSync(STAMP, "utf8").trim() === print) {
    say();
    say("Already set up: nothing changed since the last run. (node scripts/setup.mjs --force to redo it.)");
    nextSteps();
    return 0;
  }

  // 4. Install exactly what the lockfile says, then build.
  say();
  say("Installing packages…");
  if (!run(bun, ["install", "--frozen-lockfile"])) {
    say();
    say("Installing failed (the error is above). Check your connection and run this again.");
    return 1;
  }
  say();
  say("Building…");
  if (!run(bun, ["run", "build"])) {
    say();
    say("The build failed (the error is above). If you changed code, fix it and run this again.");
    return 1;
  }
  writeFileSync(STAMP, `${print}\n`);
  say();
  say("Kalangu is set up.");
  nextSteps();
  return 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exit(main(process.argv.slice(2)));
