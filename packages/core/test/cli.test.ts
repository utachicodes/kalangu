import { mkdtemp, readFile, writeFile, rm, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isEntryPoint, loadMessagesFile, main, type CliIo } from "../src/cli.js";
import {
  BUILTIN_MESSAGES,
  DEADLINE_MAX_MS,
  DEADLINE_WARN_MS,
  DEFAULT_DEADLINE_MS,
  DEFAULT_DETECTION_TIMEOUT_MS,
  DEFAULT_LANGUAGE_PRIORS,
  DEFAULT_RESUME_WINDOW_MS,
  DEFAULT_SMS_MAX_SEGMENTS,
  DEFAULT_USSD_BUDGET,
  fr,
  memoryStore,
  orderLanguages,
  SessionConflictError,
  SMS_LIMITS,
  en,
} from "../src/index.js";

function stubIo(files: Record<string, Record<string, unknown>> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
    async load(path) {
      const file = files[path];
      if (!file) throw new Error("no such file");
      return file;
    },
  };
  return { io, out: () => out.join("\n"), err: () => err.join("\n") };
}

const goodWo = { "common.yes": "yes-wo", "common.no": "no-wo" };

describe("kalangu locale check", () => {
  it("passes a clean partial translation, and says it is partial", async () => {
    const t = stubIo({ "wo.json": goodWo });
    expect(await main(["locale", "check", "wo.json"], t.io)).toBe(0);
    expect(t.out()).toContain("wo: 2 of ");
    expect(t.out()).toContain("0 errors");
  });

  it("takes the language from the file name, or from --locale", async () => {
    const t = stubIo({ "x/anything.json": goodWo });
    await main(["locale", "check", "x/anything.json", "--locale", "ha"], t.io);
    expect(t.out()).toMatch(/^ha: /);
    const u = stubIo({ "x/sw.json": goodWo });
    await main(["locale", "check", "x/sw.json"], u.io);
    expect(u.out()).toMatch(/^sw: /);
    const d = stubIo({ "locales/wo.draft.json": goodWo });
    await main(["locale", "check", "locales/wo.draft.json"], d.io);
    expect(d.out()).toMatch(/^wo: /);
  });

  it("fails on an error, such as a lost placeholder", async () => {
    const t = stubIo({ "wo.json": { "common.replyYesNo": "Reply {yes}" } });
    expect(await main(["locale", "check", "wo.json"], t.io)).toBe(1);
    expect(t.out()).toContain("lost the placeholder {no}");
  });

  it("--complete turns missing keys into errors", async () => {
    const t = stubIo({ "wo.json": goodWo });
    expect(await main(["locale", "check", "wo.json", "--complete"], t.io)).toBe(1);
    expect(t.out()).toContain("missing");
  });

  it("--strict fails on warnings; without it they pass", async () => {
    const files = { "wo.json": { "common.yes": "abc ë" } }; // one letter makes the SMS UCS-2: a warning
    expect(await main(["locale", "check", "wo.json"], stubIo(files).io)).toBe(0);
    expect(await main(["locale", "check", "wo.json", "--strict"], stubIo(files).io)).toBe(1);
  });

  it("--verbose shows notes", async () => {
    const files = { "ha.json": { "common.yes": "Ɗa" } };
    const quiet = stubIo(files);
    await main(["locale", "check", "ha.json"], quiet.io);
    expect(quiet.out()).not.toContain("Ɗ → D");
    const loud = stubIo(files);
    await main(["locale", "check", "ha.json", "--verbose"], loud.io);
    expect(loud.out()).toContain("Ɗ → D");
  });

  it("is a usage error with no command, an unknown command, an unknown option, or no file", async () => {
    const none = stubIo();
    expect(await main([], none.io)).toBe(2);
    expect(none.out()).toContain("Usage:");
    expect(await main(["translate"], stubIo().io)).toBe(2);
    expect(await main(["locale", "check", "wo.json", "--nope"], stubIo({ "wo.json": goodWo }).io)).toBe(2);
    expect(await main(["locale", "check"], stubIo().io)).toBe(2);
    expect(await main(["locale", "check", "a.json", "b.json"], stubIo().io)).toBe(2);
    expect(await main(["locale", "check", "wo.json", "--locale"], stubIo().io)).toBe(2);
  });

  it("--help prints the usage and succeeds", async () => {
    const t = stubIo();
    expect(await main(["--help"], t.io)).toBe(0);
    expect(t.out()).toContain("kalangu locale check");
  });

  it("reports a file it cannot read, without a stack trace", async () => {
    const t = stubIo();
    expect(await main(["locale", "check", "missing.json"], t.io)).toBe(2);
    expect(t.err()).toContain("Could not read missing.json: no such file");
  });
});

describe("kalangu guide", () => {
  it("lists the topics with no topic, and exits 0", async () => {
    const t = stubIo();
    expect(await main(["guide"], t.io)).toBe(0);
    expect(t.out()).toContain("deferral");
    expect(t.out()).toContain("simulator");
    expect(t.out()).toContain("budgets");
    expect(t.out()).toContain("session-stores");
    expect(t.out()).toContain("language-menu");
    expect(t.out()).toContain("first-message");
    expect(t.out()).toContain("Usage: kalangu guide");
  });

  it("prints the deferral guidance, with the deadline values and notice the engine enforces", async () => {
    const t = stubIo();
    expect(await main(["guide", "deferral"], t.io)).toBe(0);
    const out = t.out();
    expect(out).toContain("deadlineMs");
    expect(out).toContain(String(DEFAULT_DEADLINE_MS));
    expect(out).toContain(String(DEADLINE_WARN_MS));
    expect(out).toContain(String(DEADLINE_MAX_MS));
    expect(out).toContain(en["common.deferredNotice"]);
    expect(out).toContain(en["common.error"]);
    expect(out).toContain("background");
    expect(out).toContain("never truncated");
    expect(out).toContain("SMS channel that can send");
  });

  it("prints the budgets guidance, with the screen and segment limits the budgeter enforces", async () => {
    const t = stubIo();
    expect(await main(["guide", "budgets"], t.io)).toBe(0);
    const out = t.out();
    expect(out).toContain("maxChars");
    expect(out).toContain(String(DEFAULT_USSD_BUDGET.maxChars));
    expect(out).toContain(`${DEFAULT_USSD_BUDGET.more}. ${en["common.more"]}`);
    expect(out).toContain(DEFAULT_USSD_BUDGET.reserved.join(", "));
    expect(out).toContain(`unsafeChars: "${DEFAULT_USSD_BUDGET.unsafeChars}"`);
    expect(out).toContain("184");
    expect(out).toContain("GSM-7");
    expect(out).toContain(String(SMS_LIMITS.gsm7.single));
    expect(out).toContain(String(SMS_LIMITS.gsm7.concatenated));
    expect(out).toContain(String(SMS_LIMITS.ucs2.single));
    expect(out).toContain(String(SMS_LIMITS.ucs2.concatenated));
    expect(out).toContain("maxSegments");
    expect(out).toContain(String(DEFAULT_SMS_MAX_SEGMENTS));
    expect(out).toContain("smsLength");
    expect(out).toContain("BudgetError");
    expect(out).toContain("Nothing is cut to fit");
    expect(out).toContain("never a silently cut message");
  });

  it("prints the session-stores guidance, with the resume window and store behaviour the code enforces", async () => {
    const t = stubIo();
    expect(await main(["guide", "session-stores"], t.io)).toBe(0);
    const out = t.out();
    expect(out).toContain("keyed by phone number");
    expect(out).toContain("gatewaySessionId");
    expect(out).toContain("resumeWindowMs");
    expect(out).toContain(String(DEFAULT_RESUME_WINDOW_MS));
    expect(out).toContain(`${DEFAULT_RESUME_WINDOW_MS / 60000} minutes`);
    expect(out).toContain("starts at the top");
    expect(out).toContain("language kept");
    expect(out).toContain("sessionStore");
    expect(out).toContain("memoryStore()");
    expect(out).toContain(`atomic: ${memoryStore().atomic}`);
    expect(out).toContain("lost on restart");
    expect(out).toContain("JSON-safe");
    expect(out).toContain("load(phone");
    expect(out).toContain("save(record");
    expect(out).toContain("clear(phone");
    expect(out).toContain("starting at 1");
    expect(out).toContain("ifVersion");
    expect(out).toContain("ifVersion: 0");
    expect(out).toContain(new SessionConflictError("x").name);
    expect(out).toContain("last write wins");
    expect(out).toContain("atomic: true");
    expect(out).toContain("double-tapped Yes");
    expect(out).toContain("checkSessionStore");
    expect(out).toContain("a fresh, empty store each time");
    expect(out).toContain("exactly one of several simultaneous");
    expect(out).toContain("sqliteStore");
    expect(out).toContain("WHERE version = ?");
    expect(out).toContain("22.13");
  });

  it("prints the language-menu guidance, with the priors and locale strings the code enforces", async () => {
    const t = stubIo();
    expect(await main(["guide", "language-menu"], t.io)).toBe(0);
    const out = t.out();
    expect(out).toContain("first contact");
    expect(out).toContain("remembered for their");
    expect(out).toContain("phone number on every channel");
    expect(out).toContain("at least two languages");
    expect(out).toContain("listed twice");
    expect(out).toContain("same name");
    expect(out).toContain("has no messages");
    expect(out).toContain("Français");
    expect(out).toContain("Wolof");
    // Built-in priors, from languages.ts: Senegal and Kenya list theirs first.
    expect(out).toContain(DEFAULT_LANGUAGE_PRIORS["221"]!.join(", "));
    expect(out).toContain(DEFAULT_LANGUAGE_PRIORS["254"]!.join(", "));
    expect(out).toContain("never hides a choice");
    expect(out).toContain("declared order");
    // The ordering those priors produce, for a declared en, fr, wo, sw support.
    const supported = [
      { code: "en", name: "English" },
      { code: "fr", name: "Français" },
      { code: "wo", name: "Wolof" },
      { code: "sw", name: "Kiswahili" },
    ];
    expect(orderLanguages(supported, "+221771234567").map((l) => l.code)).toEqual(["fr", "wo", "en", "sw"]);
    expect(orderLanguages(supported, "+254700000001").map((l) => l.code)).toEqual(["sw", "en", "fr", "wo"]);
    expect(orderLanguages(supported, "US.13491208655302741918").map((l) => l.code)).toEqual(["en", "fr", "wo", "sw"]);
    // Default heading and invalid-choice notice, from the built-in locales.
    expect(Object.keys(BUILTIN_MESSAGES)).toEqual(["en", "fr"]);
    expect(out).toContain(`${en["common.language"]} / ${fr["common.language"]}`);
    expect(out).toContain(en["common.invalidChoice"]);
    expect(out).toContain("typing the language's own");
    expect(out).toContain("wolof");
    expect(out).toContain("languageMenu()");
    expect(out).toContain("goes back up");
    expect(out).toContain("falls back");
    expect(out).toContain("to the default locale, then English");
    // Detection: no shipped detector, no default threshold, hint only.
    expect(out).toContain("ships no detector");
    expect(out).toContain("both numbers are required, with no default");
    expect(out).toContain(String(DEFAULT_DETECTION_TIMEOUT_MS));
    expect(out).toContain(en["common.suggestLanguage"].replace("{language}", "Wolof"));
    expect(out).toContain("never");
    expect(out).toContain("switches silently");
    // Drafts in locales/ stay drafts: each file still says reviewed: false.
    for (const code of ["wo", "ha", "sw"]) {
      const raw = JSON.parse(await readFile(new URL(`../../../locales/${code}.draft.json`, import.meta.url), "utf8")) as {
        _draft?: { reviewed?: unknown };
      };
      expect(raw._draft?.reviewed).toBe(false);
      expect(out).toContain(`${code}.draft.json`);
    }
    expect(out).toContain("reviewed: false");
    expect(out).toContain("not reviewed by a second speaker");
    expect(out).toContain("does not load that folder");
    expect(out).toContain("locale check");
  });

  it("prints the first-message guidance, with the resume window and built-in strings the code enforces", async () => {
    const t = stubIo();
    expect(await main(["guide", "first-message"], t.io)).toBe(0);
    const out = t.out();
    expect(out).toContain("# Kalangu guide: the first message (onMessage)");
    expect(out).toContain("onMessage: async (text, ctx)");
    expect(out).toContain("text.length < 15");
    expect(out).toContain("not a core default");
    // When a conversation starts, and the trimmed text it gets.
    expect(out).toContain("nothing is waiting for an answer");
    expect(out).toContain("resumeWindowMs");
    expect(out).toContain(String(DEFAULT_RESUME_WINDOW_MS));
    expect(out).toContain(`${DEFAULT_RESUME_WINDOW_MS / 60000} minutes`);
    expect(out).toContain("gets the trimmed text");
    expect(out).toContain("(text, ctx) => reply");
    expect(out).toContain("`onMessage` must be a function: (text, ctx) => reply");
    // Reply rules, as for any handler.
    expect(out).toContain("a string or `say` ends the");
    expect(out).toContain("a step is shown next, and nothing shows the start");
    expect(out).toContain("A bare number is passed");
    expect(out).toContain("does not choose option 2");
    // Where it is never called, with the built-in strings the user sees.
    expect(out).toContain("never called on USSD, a dial string included");
    expect(out).toContain("answers a waiting question");
    expect(out).toContain(en["common.invalidChoice"]);
    expect(out).toContain(en["common.deferredNotice"]);
    expect(out).toContain(en["common.error"]);
    expect(out).toContain("session is left at the start");
    expect(out).toContain("no deadline deferral here");
    // Without onMessage the start is shown, whatever the SMS says.
    expect(out).toContain("Without `onMessage`, an agent behaves as before");
    expect(out).toContain("whatever a");
    expect(out).toContain("conversation-starting SMS says, the start is shown");
    expect(out).toContain("only as a language detection hint");
    expect(out).toContain("guide language-menu");
    // Languages first: held through the menu, or through a suggestion offer.
    expect(out).toContain("gets the language menu");
    expect(out).toContain("heldMessage");
    expect(out).toContain("Only one message is held");
    expect(out).toContain("answers the language menu");
    expect(out).toContain("runs the held");
    expect(out).toContain("message once, in the language chosen");
    expect(out).toContain("chooses, the held message never runs");
    expect(out).toContain("chosen on USSD");
    expect(out).toContain("never runs on USSD");
    expect(out).toContain(en["common.suggestLanguage"].replace("{language}", "Wolof"));
    expect(out).toContain("runs after Yes in the suggested language, or after No in the");
    expect(out).toContain("Detection never chooses silently");
    expect(out).toContain("only one runs");
    // The worked example, and its own threshold rather than a core one.
    expect(out).toContain("examples/ndiedieng/src/agent.ts");
    expect(out).toContain("under 15 characters");
    expect(out).toContain("first-message.test.ts");
    expect(out).toContain("docs/first-message-design.md");
  });

  it("prints the simulator guidance from the @kalangu/sim API", async () => {
    const t = stubIo();
    expect(await main(["guide", "simulator"], t.io)).toBe(0);
    const out = t.out();
    expect(out).toContain("@kalangu/sim");
    expect(out).toContain("createPhone");
    expect(out).toContain("phone.dial(");
    expect(out).toContain("phone.press(");
    expect(out).toContain("phone.hangUp()");
    expect(out).toContain("phone.onSms(");
    expect(out).toContain("runTerminal");
  });

  it("exits 2 with usage for an unknown topic, more than one topic, or an unknown option", async () => {
    const unknown = stubIo();
    expect(await main(["guide", "payments"], unknown.io)).toBe(2);
    expect(unknown.err()).toContain("Unknown guide topic: payments");
    expect(unknown.err()).toContain("Usage: kalangu guide");
    expect(unknown.err()).toContain("deferral");
    expect(unknown.out()).toBe("");

    const extra = stubIo();
    expect(await main(["guide", "deferral", "simulator"], extra.io)).toBe(2);
    expect(extra.err()).toContain("Only one guide topic");

    const option = stubIo();
    expect(await main(["guide", "--nope"], option.io)).toBe(2);
    expect(option.err()).toContain("Unknown option --nope");
  });

  it("prints the guide usage for guide --help, and mentions guide in the top-level help", async () => {
    const t = stubIo();
    expect(await main(["guide", "--help"], t.io)).toBe(0);
    expect(t.out()).toContain("Usage: kalangu guide");
    const top = stubIo();
    expect(await main(["--help"], top.io)).toBe(0);
    expect(top.out()).toContain("kalangu guide [topic]");
    expect(top.out()).toContain("kalangu locale check");
  });
});

describe("loading real files", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "kalangu-locale-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const write = async (name: string, content: string) => {
    const path = join(dir, name);
    await writeFile(path, content);
    return path;
  };

  it("reads a .json file of messages", async () => {
    expect(await loadMessagesFile(await write("a.json", JSON.stringify(goodWo)))).toEqual(goodWo);
  });

  it("reads messages wrapped in a \"messages\" key", async () => {
    expect(await loadMessagesFile(await write("b.json", JSON.stringify({ messages: goodWo })))).toEqual(goodWo);
  });

  it("reads a module's default export, or its named messages export", async () => {
    expect(await loadMessagesFile(await write("c.mjs", `export default ${JSON.stringify(goodWo)};`))).toEqual(goodWo);
    expect(await loadMessagesFile(await write("d.mjs", `export const messages = ${JSON.stringify(goodWo)};`))).toEqual(goodWo);
  });

  it("refuses a file that is not an object of messages", async () => {
    await expect(loadMessagesFile(await write("e.json", "[1,2]"))).rejects.toThrow(/object of messages/);
    await expect(loadMessagesFile(await write("f.json", "\"text\""))).rejects.toThrow(/object of messages/);
  });

  it("refuses invalid JSON and a missing file", async () => {
    await expect(loadMessagesFile(await write("g.json", "{ nope"))).rejects.toThrow();
    await expect(loadMessagesFile(join(dir, "does-not-exist.json"))).rejects.toThrow();
  });

  it("checks a real file end to end", async () => {
    const path = await write("wo.json", JSON.stringify({ "common.yes": "yes-wo", "common.replyYesNo": "Reply {yes}" }));
    const out: string[] = [];
    const code = await main(["locale", "check", path], { stdout: (t) => void out.push(t), stderr: () => {}, load: loadMessagesFile });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("lost the placeholder {no}");
  });

  it("the English messages pass the checker against themselves", async () => {
    const path = await write("en.json", JSON.stringify(en));
    const out: string[] = [];
    const code = await main(["locale", "check", path, "--complete", "--strict"], { stdout: (t) => void out.push(t), stderr: () => {}, load: loadMessagesFile });
    expect(code).toBe(0);
  });
});

describe("isEntryPoint: running as an installed command", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "kalangu-entry-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is true for the file itself", async () => {
    const file = join(dir, "cli.js");
    await writeFile(file, "");
    expect(isEntryPoint(file, pathToFileURL(file).href)).toBe(true);
  });

  it("is true through a symlink, which is how npm installs a package's command", async () => {
    const file = join(dir, "real-cli.js");
    await writeFile(file, "");
    await mkdir(join(dir, ".bin"), { recursive: true });
    const link = join(dir, ".bin", "kalangu");
    await symlink(file, link);
    expect(isEntryPoint(link, pathToFileURL(file).href)).toBe(true);
  });

  it("is false for another file, a missing file, or nothing", async () => {
    const file = join(dir, "a.js");
    const other = join(dir, "b.js");
    await writeFile(file, "");
    await writeFile(other, "");
    expect(isEntryPoint(other, pathToFileURL(file).href)).toBe(false);
    expect(isEntryPoint(join(dir, "missing.js"), pathToFileURL(file).href)).toBe(false);
    expect(isEntryPoint(undefined, pathToFileURL(file).href)).toBe(false);
  });
});
