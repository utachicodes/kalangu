/**
 * Session bundles (issue #117, first step). A bundle is one conversation on
 * a simulated phone, redacted and ready to send to a developer: what was
 * dialled and typed, the screens shown, the SMS in and out, and when.
 * `replay` drives the recorded inputs against an agent and reports the
 * screens and SMS that differ.
 *
 * Redaction happens while the bundle is built, so an unredacted bundle never
 * exists. It lowers what a bundle can reveal; it does not make it anonymous.
 * Read a bundle before sharing it.
 */

import { foldForMatch, maskPhone, toUssdSafe, type Agent } from "@kalangu/core";
import { createPhone, type Screen, type SimPhone } from "./phone.js";
import {
  diffTranscript,
  formatTranscript,
  waitForQuietInbox,
  type RecordTranscriptOptions,
  type TranscriptAction,
  type TranscriptEvent,
} from "./transcript.js";

/** One recorded step or incoming SMS. `atMs` counts from the start of the recording. */
export type BundleEvent =
  | { kind: "dial"; code: string; screen: Screen; atMs: number; tookMs: number; masked?: true }
  | { kind: "press"; input: string; screen: Screen; atMs: number; tookMs: number; masked?: true }
  | { kind: "sms-out"; text: string; atMs: number; tookMs: number; masked?: true }
  | { kind: "hang-up"; atMs: number }
  | { kind: "sms-in"; text: string; atMs: number };

export interface SessionBundle {
  version: 1;
  /** The simulated phone. The number is masked. */
  phone: { number: string; sender: string; code?: string; maxScreenChars?: number };
  events: BundleEvent[];
}

export interface RecordSessionOptions extends RecordTranscriptOptions {
  /**
   * What happens to typed text. "mask" (the default) replaces every letter
   * with x and every digit with 0, except menu choices and words the screen
   * offered. "keep" records it as typed: use it only for made-up
   * conversations. Phone numbers are masked either way.
   */
  freeText?: "mask" | "keep";
  /**
   * Further things to hide wherever they appear, such as a name the agent
   * reads from its own database. Each match becomes "[masked]". Pass the
   * same list to `replay`.
   */
  mask?: readonly (string | RegExp)[];
}

export interface ReplayOptions extends RecordTranscriptOptions {
  /** The `mask` list the bundle was recorded with. */
  mask?: readonly (string | RegExp)[];
}

export interface ReplayResult {
  /** True when every screen and SMS matched. */
  ok: boolean;
  /** A line diff, recorded against replayed. Empty when `ok`. */
  diff: string;
  /**
   * Steps whose input was masked. The agent gets the placeholder, not what
   * was typed, so a difference after such a step may come from that.
   */
  maskedSteps: number;
}

/** Plays `actions` on `phone`, as `recordTranscript` does, and returns the redacted bundle. */
export async function recordSession(
  phone: SimPhone,
  actions: readonly TranscriptAction[],
  options: RecordSessionOptions = {},
): Promise<SessionBundle> {
  const events = await play(phone, actions, options);
  const redact = redactor(phone.number, options.mask ?? []);
  const hideListed = maskList(options.mask ?? []);
  const keepFreeText = options.freeText === "keep";
  /** Typed text to hide, also wherever a later screen or SMS repeats it. */
  const secrets: string[] = [];
  const secret = (text: string): string => {
    secrets.push(text);
    secrets.sort((a, b) => b.length - a.length);
    return shape(text);
  };
  /** A longer screen is being paged through, so typed text can be cut anywhere. */
  let paging = false;
  /** The last screen and SMS the phone showed: what a typed word may answer. */
  let screenShown = "";
  let smsShown = "";

  // A shaped input has no letters or digits left, so it is not redacted again:
  // the replayed agent still gets something of the same form.
  const hide = (typed: string): string => {
    if (keepFreeText) {
      return hideListed(typed.replace(NUMBER, (found) => (isDate(found) ? found : secret(found))));
    }
    // A choice is kept, but not a number or a listed word inside its label.
    if (typed === "" || offered(typed, screenShown) || offered(typed, smsShown)) return redact(typed);
    return secret(typed);
  };
  const clean = (text: string, page = false): string => redact(hideEchoes(text, secrets, page));

  const redacted = events.map((event): BundleEvent => {
    if (event.kind === "hang-up") return event;
    if (event.kind === "sms-in") {
      smsShown = event.text;
      return { ...event, text: clean(event.text) };
    }
    let masked = false;
    const input = (typed: string): string => {
      const out = hide(typed);
      if (out !== typed) masked = true;
      return out;
    };
    if (event.kind === "sms-out") {
      const text = input(event.text);
      return { ...event, text, ...(masked ? { masked } : {}) };
    }
    const step =
      event.kind === "dial"
        ? { ...event, code: hideInCode(event.code, phone.code, input) }
        : { ...event, input: input(event.input) };
    screenShown = event.screen.text;
    // The last page has no "More" line, and can be shown again (a wrong key,
    // a redial), so paging lasts until the session ends.
    const more = /^98\. /mu.test(event.screen.text);
    const page = paging || more;
    paging = page && (more || !event.screen.end);
    return {
      ...step,
      screen: { text: clean(event.screen.text, page), end: event.screen.end },
      ...(masked ? { masked } : {}),
    };
  });

  return {
    version: 1,
    phone: {
      number: maskPhone(phone.number),
      sender: phone.sender,
      ...(phone.code !== undefined ? { code: phone.code } : {}),
      ...(phone.maxScreenChars !== undefined ? { maxScreenChars: phone.maxScreenChars } : {}),
    },
    events: redacted,
  };
}

/**
 * Drives a new simulated phone through the recorded inputs and compares
 * each screen, then the SMS received, in order. The agent should start with
 * an empty session store, as the recording did: a bundle holds no store
 * state. Timings are recorded for reading and are not replayed.
 */
export async function replay(
  bundle: SessionBundle,
  agent: Agent,
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  const { number, sender, code, maxScreenChars } = bundle.phone;
  // The masked number with zeros: same country, so the same language order.
  // No regex: the number comes from a file, and a backtracking one can stall.
  const hidden = number.indexOf("•");
  const phone = createPhone(agent, {
    phone: hidden < 0 ? number : number.slice(0, hidden) + "0".repeat(number.length - hidden),
    sender,
    ...(code !== undefined ? { code } : {}),
    ...(maxScreenChars !== undefined ? { maxScreenChars } : {}),
  });

  const actions: TranscriptAction[] = [];
  const smsBefore: number[] = [];
  let received = 0;
  for (const event of bundle.events) {
    if (event.kind === "sms-in") {
      received += 1;
      continue;
    }
    smsBefore.push(received);
    if (event.kind === "dial") actions.push({ type: "dial", code: event.code });
    else if (event.kind === "press") actions.push({ type: "press", input: event.input });
    else if (event.kind === "sms-out") actions.push({ type: "sms", text: event.text });
    else actions.push({ type: "hangUp" });
  }

  const redact = redactor(phone.number, options.mask ?? []);
  const played = await play(phone, actions, options, smsBefore);
  const replayed = played.map((event): BundleEvent => {
    if (event.kind === "sms-in") return { ...event, text: redact(event.text) };
    if (event.kind === "dial" || event.kind === "press") {
      return { ...event, screen: { text: redact(event.screen.text), end: event.screen.end } };
    }
    return event;
  });
  // Inputs are the recorded ones on both sides; only what the agent did can differ.
  const steps = bundle.events.filter((event) => event.kind !== "sms-in");
  let next = 0;
  const merged = replayed.map((event): BundleEvent => {
    if (event.kind === "sms-in") return event;
    const recorded = steps[next++];
    if (recorded && "screen" in recorded && "screen" in event) return { ...recorded, screen: event.screen };
    return recorded ?? event;
  });

  const diff = diffTranscript(comparable(bundle.events), comparable(merged));
  return {
    ok: diff === "",
    diff,
    maskedSteps: bundle.events.filter((event) => "masked" in event && event.masked).length,
  };
}

/** Reads a bundle saved with `JSON.stringify`, refusing anything else. */
export function parseSessionBundle(json: string): SessionBundle {
  const value: unknown = JSON.parse(json);
  const bad = (what: string): never => {
    throw new TypeError(`Not a session bundle: ${what}`);
  };
  if (!isRecord(value) || value["version"] !== 1) return bad("expected version 1");
  const phone = value["phone"];
  if (!isRecord(phone) || typeof phone["number"] !== "string" || typeof phone["sender"] !== "string") {
    return bad("phone needs a number and a sender");
  }
  if (phone["code"] !== undefined && typeof phone["code"] !== "string") return bad("phone.code must be text");
  if (phone["maxScreenChars"] !== undefined && typeof phone["maxScreenChars"] !== "number") {
    return bad("phone.maxScreenChars must be a number");
  }
  const events = value["events"];
  if (!Array.isArray(events)) return bad("events must be a list");
  events.forEach((event: unknown, index) => {
    const fields = { dial: "code", press: "input", "sms-out": "text", "sms-in": "text", "hang-up": null };
    const kind = isRecord(event) ? String(event["kind"]) : "";
    // hasOwn: "toString" is not a kind.
    const field = Object.hasOwn(fields, kind) ? fields[kind as keyof typeof fields] : undefined;
    if (!isRecord(event) || field === undefined) return bad(`event ${index} has no known kind`);
    if (field !== null && typeof event[field] !== "string") return bad(`event ${index} needs "${field}"`);
    if (event["kind"] === "dial" || event["kind"] === "press") {
      const screen = event["screen"];
      if (!isRecord(screen) || typeof screen["text"] !== "string" || typeof screen["end"] !== "boolean") {
        return bad(`event ${index} needs a screen`);
      }
    }
  });
  return value as unknown as SessionBundle;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Plays the actions and returns what happened, in order. Before step `i` it
 * waits for `smsBefore[i]` SMS, so a reply to a late answer is not sent
 * before the answer arrives.
 */
async function play(
  phone: SimPhone,
  actions: readonly TranscriptAction[],
  options: RecordTranscriptOptions,
  smsBefore?: readonly number[],
): Promise<BundleEvent[]> {
  const events: BundleEvent[] = [];
  const started = Date.now();
  const now = (): number => Date.now() - started;
  let received = 0;
  const off = phone.onSms((sms) => {
    received += 1;
    events.push({ kind: "sms-in", text: sms.text, atMs: now() });
  });
  try {
    for (const [index, action] of actions.entries()) {
      const deadline = Date.now() + (options.maxWaitMs ?? 2000);
      while (received < (smsBefore?.[index] ?? 0) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const atMs = now();
      const took = (): number => now() - atMs;
      // An SMS can arrive while the step runs. The step goes in ahead of it,
      // so what was typed is known before any reply that repeats it is read.
      const at = events.length;
      const step = (event: BundleEvent): void => {
        events.splice(at, 0, event);
      };
      switch (action.type) {
        case "dial": {
          const screen = await phone.dial(action.code);
          step({ kind: "dial", code: action.code, screen, atMs, tookMs: took() });
          break;
        }
        case "press": {
          // A replayed conversation may end sooner than the recorded one.
          const screen =
            smsBefore && !phone.inSession
              ? { text: "(no USSD session: the conversation had already ended)", end: true }
              : await phone.press(action.input);
          step({ kind: "press", input: action.input, screen, atMs, tookMs: took() });
          break;
        }
        case "sms":
          await phone.sendSms(action.text);
          step({ kind: "sms-out", text: action.text, atMs, tookMs: took() });
          break;
        case "hangUp":
          phone.hangUp();
          step({ kind: "hang-up", atMs });
          break;
      }
    }
    await waitForQuietInbox(phone, options);
  } finally {
    off();
  }
  return events;
}

/**
 * The text two runs are compared on: the steps, then the SMS received. A
 * late SMS may land between different steps from one run to the next, which
 * is timing and not a difference in what the agent said.
 */
function comparable(events: readonly BundleEvent[]): string {
  const view = (event: BundleEvent): TranscriptEvent =>
    event.kind === "sms-in"
      ? { kind: "sms-in", sms: { from: "agent", text: event.text, at: new Date(0) } }
      : event;
  return (
    formatTranscript(events.filter((e) => e.kind !== "sms-in").map(view)) +
    formatTranscript(events.filter((e) => e.kind === "sms-in").map(view))
  );
}

/** Seven or more digits, with the separators people put between them. */
const NUMBER = /\+?\p{Nd}(?:[ .()-]{0,2}\p{Nd}){6,}/gu;

function isDate(found: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(found);
}

/** Replaces each match of the caller's `mask` list with "[masked]". */
function maskList(mask: readonly (string | RegExp)[]): (text: string) => string {
  const patterns = mask
    .filter((m) => m !== "")
    .map((m) =>
      typeof m === "string"
        ? // As written, and as a USSD screen may show it: "Kâ" as "Ka".
          new RegExp([...spellings(m)].map(flexible).join("|"), "giu")
        : new RegExp(m.source, m.flags.includes("g") ? m.flags : `${m.flags}g`),
    );
  return (text) => patterns.reduce((out, pattern) => out.replace(pattern, "[masked]"), text);
}

/** Masks the `mask` list and phone numbers. Applied to recording and replay alike. */
function redactor(own: string, mask: readonly (string | RegExp)[]): (text: string) => string {
  const ownTail = own.replace(/\D/g, "").slice(-8);
  const hideListed = maskList(mask);
  return (text) =>
    hideListed(text).replace(NUMBER, (found) => {
      if (isDate(found)) return found;
      const digits = found.replace(/[^\p{Nd}]/gu, "");
      if (ownTail.length === 8 && digits.endsWith(ownTail)) return "<caller>";
      return `${found.startsWith("+") ? found.slice(0, 4) : ""}••••${digits.slice(-2)}`;
    });
}

/** Letters become x or X and digits 0, so length, case and shape survive. */
function shape(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[\p{L}\p{Nd}]/gu, (c) => (/\p{Nd}/u.test(c) ? "0" : /[\p{Lu}\p{Lt}]/u.test(c) ? "X" : "x"));
}

/**
 * Hides typed text that a screen or SMS repeats, in any case, spacing or
 * accent form the agent or a USSD screen may show. Text under 3 characters
 * is left: hiding every "a" would destroy the screens. A repeat can be only
 * part of what was typed, so two or more of its words in a row are hidden
 * too, and on a page of a longer screen any one of them.
 */
function hideEchoes(text: string, secrets: readonly string[], page: boolean): string {
  let out = text;
  for (const secret of secrets) {
    const typed = secret.trim();
    if (typed.length < 3) continue;
    // Also without the punctuation around it: "Awa!" comes back as "Awa".
    for (const form of new Set([...spellings(typed), ...spellings(typed.replace(EDGES, ""))])) {
      if (form.length < 3) continue;
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${flexible(form)}(?![\\p{L}\\p{N}])`, "giu"), shape);
    }
    out = hideNumbers(out, typed);
    if (page) out = hideCutWords(out, typed);
    out = hideParts(out, typed, page);
  }
  return out;
}

/** Punctuation and spaces at either end. */
const EDGES = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

/** The ways an agent or a USSD screen may spell `text`. */
function spellings(text: string): Set<string> {
  return new Set(
    [text, toUssdSafe(text).text, text.normalize("NFD").replace(/\p{M}/gu, "")]
      .flatMap((form) => [form.trim().normalize("NFC"), form.trim().normalize("NFD")])
      .filter((form) => form !== ""),
  );
}

/** A pattern for `text` with any spacing between its words. */
function flexible(text: string): string {
  return text.split(/\s+/).map(escapeRegExp).join("\\s+");
}

/** Hides typed numbers an agent writes back grouped differently: 250000 as "250,000". */
function hideNumbers(text: string, typed: string): string {
  let out = text;
  for (const [number] of typed.matchAll(/\p{Nd}(?:[ .,'()/-]{0,2}\p{Nd}){2,}/gu)) {
    const digits = number.match(/\p{Nd}/gu) ?? [];
    const grouped = digits.join("[\\s.,'/-]?");
    out = out.replace(new RegExp(`(?<!\\p{Nd})${grouped}(?!\\p{Nd})`, "gu"), shape);
  }
  return out;
}

/**
 * A word longer than a screen is cut mid-word, so the first and last words
 * of a page can be pieces of it. Only long typed words can be cut this way.
 */
function hideCutWords(text: string, typed: string): string {
  const long = typed
    .split(/\s+/)
    .filter((word) => word.length >= 20)
    .map(foldForMatch);
  if (long.length === 0) return text;
  const nav = text.search(/^98\. /mu);
  const body = nav < 0 ? text : text.slice(0, nav);
  const piece = (found: string): string => {
    const key = foldForMatch(found.replace(EDGES, ""));
    return key.length >= 3 && long.some((word) => word.includes(key)) ? shape(found) : found;
  };
  return (
    body.replace(/^\S+/, piece).replace(/\S+(?=\s*$)/, piece) + text.slice(body.length)
  );
}

const WORD = /[\p{L}\p{M}\p{N}]+/gu;

/** Hides runs of words in `text` that appear in the same order in `typed`. */
function hideParts(text: string, typed: string, page: boolean): string {
  const said = (typed.match(WORD) ?? []).map(foldForMatch);
  if (said.length < 2) return text;
  // The "98. More" line is the renderer's own, never a repeat.
  const found = [...text.matchAll(WORD)].map((m) => ({ word: m[0], at: m.index, key: foldForMatch(m[0]) }));
  const nav = text.search(/^98\. /mu);
  const words = nav < 0 ? found : found.filter((w) => w.at < nav);
  const hidden = new Set<(typeof words)[number]>();
  for (let i = 0; i < words.length; i += 1) {
    for (let j = 0; j < said.length; j += 1) {
      let run = 0;
      while (j + run < said.length && words[i + run]?.key === said[j + run]) run += 1;
      if (run >= 2 || (page && run === 1 && words[i]!.word.length >= 3)) {
        for (let k = 0; k < run; k += 1) hidden.add(words[i + k]!);
      }
    }
  }
  let out = text;
  // Last first, so earlier positions stay right.
  for (const { word, at } of [...hidden].sort((a, b) => b.at - a.at)) {
    out = out.slice(0, at) + shape(word) + out.slice(at + word.length);
  }
  return out;
}

/** Whether `typed` picks something `shown` offered: a numbered choice, its label, or "More". */
function offered(typed: string, shown: string): boolean {
  const options = [...shown.matchAll(/^\s*(\d{1,3})[.):]\s*(.+?)\s*$/gmu)];
  const key = foldForMatch(typed);
  return options.some(([, number, label]) => number === key || foldForMatch(label ?? "") === key);
}

/**
 * The service code is kept. Choices dialled after it (`*384*1*2#`) are kept
 * when they look like menu numbers and hidden otherwise.
 */
function hideInCode(code: string, service: string | undefined, hide: (typed: string) => string): string {
  const trimmed = code.trim();
  if (!/^\*[0-9*#]*#$/.test(trimmed)) return hide(code);
  const prefix = service?.slice(0, -1);
  const head = prefix !== undefined && trimmed.startsWith(`${prefix}*`) ? prefix : /^\*[^*#]*/.exec(trimmed)![0];
  if (trimmed === service || trimmed === `${head}#`) return code;
  const rest = trimmed.slice(head.length + 1, -1).split("*");
  return `${head}*${rest.map((part) => (/^\d{1,2}$/.test(part) ? part : hide(part))).join("*")}#`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
