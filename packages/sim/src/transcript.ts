/**
 * Golden transcript snapshots (issue #113, first step). A transcript is
 * the exact screens and SMS a recorded conversation produces, as plain
 * text: what was dialed or pressed, what the phone showed, and every SMS
 * that arrived with its encoding and segment count. Stored next to the
 * tests, a transcript turns a string or menu change into a readable
 * before/after diff, segment delta included.
 *
 * Recording drives a real SimPhone, so nothing here invents screens: the
 * agent under test produces every line.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatSms } from "./terminal.js";
import type { Screen, SimPhone, SimSms } from "./phone.js";

/** One step to play on the phone while recording. */
export type TranscriptAction =
  | { type: "dial"; code: string }
  | { type: "press"; input: string }
  | { type: "sms"; text: string }
  | { type: "hangUp" };

/** One recorded line group in a transcript. */
export type TranscriptEvent =
  | { kind: "dial"; code: string; screen: Screen }
  | { kind: "press"; input: string; screen: Screen }
  | { kind: "sms-out"; text: string }
  | { kind: "hang-up" }
  | { kind: "sms-in"; sms: SimSms };

export interface RecordTranscriptOptions {
  /**
   * How long the inbox must stay quiet before recording stops, in
   * milliseconds. Deferred answers arrive after their screen, so the
   * recorder waits for them instead of cutting them off. Default 50.
   */
  settleMs?: number;
  /** Longest wait for late SMS, in milliseconds. Default 2000. */
  maxWaitMs?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Plays `actions` on `phone` and returns the formatted transcript.
 * SMS arriving during a step is recorded when it lands; recording ends
 * once the inbox has been quiet for `settleMs` (bounded by `maxWaitMs`).
 */
export async function recordTranscript(
  phone: SimPhone,
  actions: readonly TranscriptAction[],
  options: RecordTranscriptOptions = {},
): Promise<string> {
  const events: TranscriptEvent[] = [];
  const off = phone.onSms((sms) => events.push({ kind: "sms-in", sms }));
  try {
    for (const action of actions) {
      switch (action.type) {
        case "dial":
          events.push({ kind: "dial", code: action.code, screen: await phone.dial(action.code) });
          break;
        case "press":
          events.push({ kind: "press", input: action.input, screen: await phone.press(action.input) });
          break;
        case "sms":
          events.push({ kind: "sms-out", text: action.text });
          await phone.sendSms(action.text);
          break;
        case "hangUp":
          phone.hangUp();
          events.push({ kind: "hang-up" });
          break;
      }
    }
    await waitForQuietInbox(phone, options);
  } finally {
    off();
  }
  return formatTranscript(events);
}

/**
 * Waits until no SMS has arrived for `settleMs`, at most `maxWaitMs`.
 * Internal: shared with session bundles.
 */
export async function waitForQuietInbox(phone: SimPhone, options: RecordTranscriptOptions): Promise<void> {
  const settleMs = options.settleMs ?? 50;
  const maxWaitMs = options.maxWaitMs ?? 2000;
  let lastCount = phone.inbox.length;
  let quietMs = 0;
  let waitedMs = 0;
  while (quietMs < settleMs && waitedMs < maxWaitMs) {
    await sleep(Math.min(10, settleMs));
    waitedMs += Math.min(10, settleMs);
    if (phone.inbox.length === lastCount) {
      quietMs += Math.min(10, settleMs);
    } else {
      lastCount = phone.inbox.length;
      quietMs = 0;
    }
  }
}

/**
 * Formats recorded events as plain text. Screens keep their exact text;
 * a screen that ended the session gets an ` [END]` suffix on its last
 * line. SMS lines carry encoding and segment count (see `formatSms`).
 */
export function formatTranscript(events: readonly TranscriptEvent[]): string {
  const lines: string[] = [];
  for (const event of events) {
    switch (event.kind) {
      case "dial":
        lines.push(`$ dial ${event.code}`, ...screenLines(event.screen));
        break;
      case "press":
        lines.push(`$ press ${event.input}`, ...screenLines(event.screen));
        break;
      case "sms-out":
        lines.push(`SMS to agent: ${event.text}`);
        break;
      case "hang-up":
        lines.push("$ hang up");
        break;
      case "sms-in":
        lines.push(formatSms(event.sms));
        break;
    }
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function screenLines(screen: Screen): string[] {
  const textLines = screen.text.split("\n");
  if (screen.end && textLines.length > 0 && textLines.at(-1) !== undefined) {
    textLines[textLines.length - 1] = `${textLines.at(-1)} [END]`;
  }
  return textLines;
}

/** A readable line diff: ` ` context, `-` expected only, `+` actual only. */
export function diffTranscript(expected: string, actual: string): string {
  if (expected === actual) return "";
  const want = expected.split("\n");
  const got = actual.split("\n");
  const lcs = longestCommonSubsequence(want, got);
  const rows: string[] = ["--- expected", "+++ actual"];
  let i = 0;
  let j = 0;
  for (const line of lcs) {
    while (want[i] !== line) rows.push(`-${want[i++] ?? ""}`);
    while (got[j] !== line) rows.push(`+${got[j++] ?? ""}`);
    rows.push(` ${line}`);
    i += 1;
    j += 1;
  }
  while (i < want.length) rows.push(`-${want[i++] ?? ""}`);
  while (j < got.length) rows.push(`+${got[j++] ?? ""}`);
  return rows.join("\n");
}

function longestCommonSubsequence(a: readonly string[], b: readonly string[]): string[] {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const cell = dp[i]!;
      cell[j] = a[i] === b[j] ? cell[j + 1]! + 1 : Math.max(cell[j + 1]!, dp[i + 1]![j]!);
    }
  }
  const common: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      common.push(a[i]!);
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return common;
}

export interface TranscriptSnapshotOptions {
  /** Directory holding `<name>.txt` golden files. Required. */
  dir: string;
  /**
   * Write (or rewrite) the golden file instead of comparing. Defaults to
   * the `KALANGU_UPDATE_SNAPSHOTS=1` environment variable.
   */
  update?: boolean;
}

/**
 * Compares `actual` with the golden file `<dir>/<name>.txt`. Returns
 * silently when they match. With update on, or when the file does not
 * exist yet and update is on, writes the golden and returns. Otherwise
 * throws with a line diff of expected vs actual.
 */
export async function assertTranscriptSnapshot(
  name: string,
  actual: string,
  options: TranscriptSnapshotOptions,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`Invalid snapshot name "${name}". Use letters, digits, ".", "_" or "-".`);
  }
  const update = options.update ?? process.env["KALANGU_UPDATE_SNAPSHOTS"] === "1";
  const file = join(options.dir, `${name}.txt`);
  if (update) {
    await mkdir(options.dir, { recursive: true });
    await writeFile(file, actual, "utf8");
    return;
  }
  let expected: string;
  try {
    expected = await readFile(file, "utf8");
  } catch {
    throw new Error(
      `No transcript snapshot at ${file}. ` +
        "Create it by running the test with KALANGU_UPDATE_SNAPSHOTS=1, then review and commit the file.",
    );
  }
  if (expected !== actual) {
    throw new Error(
      `Transcript "${name}" differs from ${file}:\n${diffTranscript(expected, actual)}\n` +
        "If the change is intended, rerun with KALANGU_UPDATE_SNAPSHOTS=1 and commit the updated golden file.",
    );
  }
}
