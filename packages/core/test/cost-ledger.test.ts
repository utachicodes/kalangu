import { setImmediate as flushIO } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  ask,
  createAgent,
  memoryStore,
  menu,
  say,
  smsChannel,
  ussdChannel,
  type AgentConfig,
  type BackgroundWork,
  type Clock,
  type Logger,
  type Step,
  type TurnContext,
} from "../src/index.js";

const PHONE = "+254700000001";
const CAP_TEXT =
  "This conversation has reached its message limit. Please dial again later or visit the clinic.";

/** A clock whose timers only fire when the test advances it. */
function fakeClock() {
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock & { advance(ms: number): void } = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => void timers.delete(id as number),
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.fn();
        }
      }
    },
  };
  return clock;
}

function controllable<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function trackedBackground(): BackgroundWork & { settle(): Promise<void> } {
  const tasks: Promise<void>[] = [];
  return {
    run(task) {
      tasks.push(task());
    },
    async settle() {
      await Promise.allSettled(tasks);
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await flushIO();
};

function setup(options: {
  cost?: AgentConfig["cost"];
  modelAnswer?: (ctx: TurnContext) => Promise<string>;
} = {}) {
  const clock = fakeClock();
  const background = trackedBackground();
  const lines: Array<{ level: string; message: string; fields?: unknown }> = [];
  const at = (level: string) => (message: string, fields?: unknown) =>
    lines.push({ level, message, fields });
  const logger: Logger = { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
  const sent: Array<{ to: string; text: string }> = [];
  const store = memoryStore();
  const gated = controllable<string>();

  const start: Step = menu("Clinic line", {
    "Opening hours": say("Open Monday to Saturday."),
    "Loop": (_input: string, _ctx: TurnContext): Step => start,
    "Ask a nurse": ask("Type your question", async (q: string, ctx: TurnContext) => {
      ctx.session["lastQuestion"] = q;
      if (options.modelAnswer) return options.modelAnswer(ctx);
      return gated.promise;
    }),
  });

  const agent = createAgent({
    start,
    clock,
    background,
    logger,
    sessionStore: store,
    ...(options.cost ? { cost: options.cost } : {}),
    channels: [ussdChannel(), smsChannel({ send: async (out) => void sent.push(out) })],
  });

  const sms = (input: string) => agent.handle({ channel: "sms", phone: PHONE, input });
  const ussd = (input: string, newSession = false) =>
    agent.handle({ channel: "ussd", phone: PHONE, input, newSession, gatewaySessionId: "gw-1" });

  return { agent, clock, background, gated, sent, store, lines, sms, ussd };
}

describe("cost ledger counting", () => {
  it("counts SMS sends by encoding on the outcome and the stored record", async () => {
    const t = setup();
    const menu = await t.sms("hi");
    expect(menu.cost).toMatchObject({ smsSent: 1, segmentsGsm7: 1, segmentsUcs2: 0 });
    const done = await t.sms("1");
    expect(done.end).toBe(true);
    expect(done.cost).toMatchObject({ smsSent: 2, segmentsGsm7: 2, segmentsUcs2: 0 });
    const record = await t.store.load(PHONE);
    expect(record?.cost).toMatchObject({ smsSent: 2, segmentsGsm7: 2 });
  });

  it("counts UCS-2 segments separately (Wolof ë forces UCS-2)", async () => {
    const t = setup({
      modelAnswer: async () => "Jërëjëf, jàmm rekk. " + "x".repeat(80),
    });
    await t.sms("hi");
    await t.sms("3");
    const done = await t.sms("question");
    expect(done.cost?.segmentsUcs2).toBeGreaterThanOrEqual(2);
    expect(done.cost?.segmentsGsm7).toBe(2); // menu + ask screens only
    expect(done.cost?.handlerCalls).toBe(1);
  });

  it("does not count USSD screens, only SMS", async () => {
    const t = setup();
    const menu = await t.ussd("", true);
    expect(menu.cost?.smsSent).toBe(0);
  });

  it("resets at a new conversation, not at the final screen", async () => {
    const t = setup();
    await t.sms("hi");
    const done = await t.sms("1");
    expect(done.cost?.smsSent).toBe(2);
    const again = await t.sms("hi");
    expect(again.cost?.smsSent).toBe(1);
  });

  it("resets after the resume window, and not inside it", async () => {
    const t = setup();
    await t.sms("hi");
    const pressed = await t.sms("1");
    expect(pressed.text).toBe("Open Monday to Saturday.");

    const u = setup();
    await u.sms("hi");
    u.clock.advance(6 * 60_000); // past the default 5 minute resume window
    const restarted = await u.sms("1");
    // Position reset too: "1" no longer answers the hours option, the
    // conversation starts over at the menu and the ledger is fresh.
    expect(restarted.text).toContain("Clinic line");
    expect(restarted.cost?.smsSent).toBe(1);
  });
});

describe("caps", () => {
  it("ends a looping SMS conversation with the cap screen and sends nothing after it", async () => {
    const t = setup({ cost: { maxSegmentsPerConversation: 3 } });
    await t.sms("hi"); // menu: 1 segment
    await t.sms("2"); // loop back to menu: 2
    await t.sms("2"); // loop back to menu: 3
    const capped = await t.sms("2"); // would be 4: withheld, cap screen instead
    expect(capped.text).toBe(CAP_TEXT);
    expect(capped.end).toBe(true);
    // The notice itself is counted (exempt from the cap check, §7.1).
    expect(capped.cost?.segmentsGsm7).toBe(4);
    const fresh = await t.sms("hi");
    expect(fresh.text).toContain("Clinic line");
    expect(fresh.cost?.smsSent).toBe(1);
  });

  it("turns a model call over the cap into the cap screen", async () => {
    const t = setup({
      cost: { maxModelCallsPerConversation: 1 },
      modelAnswer: async (ctx) => {
        await ctx.modelCall(async () => "first");
        return ctx.modelCall(async () => "second");
      },
    });
    await t.sms("hi");
    await t.sms("3");
    const done = await t.sms("question");
    expect(done.text).toBe(CAP_TEXT);
    expect(done.end).toBe(true);
    expect(done.cost?.modelCalls).toBe(1);
    expect(done.cost?.handlerCalls).toBe(1);
  });

  it("rejects invalid caps at startup", () => {
    expect(() => setup({ cost: { maxSegmentsPerConversation: -1 } })).toThrow(TypeError);
    expect(() => setup({ cost: { maxModelCallsPerConversation: 1.5 } })).toThrow(TypeError);
  });
});

describe("deferred sends", () => {
  it("counts the deferred SMS against the conversation that produced it", async () => {
    const t = setup();
    await t.ussd("", true);
    await t.ussd("3");
    const pending = t.ussd("Open on Sunday?");
    await flush();
    t.clock.advance(4000); // past the deadline: deferral notice on USSD
    const out = await pending;
    expect(out.deferred).toBe(true);
    expect(out.cost?.smsSent).toBe(0); // USSD screens are not SMS

    t.gated.resolve("Closed on Sundays.");
    await t.background.settle();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]?.text).toBe("Closed on Sundays.");
    const record = await t.store.load(PHONE);
    expect(record?.cost).toMatchObject({ deferredSent: 1, smsSent: 1, segmentsGsm7: 1 });
    expect(record?.cost?.handlerMs).toBeGreaterThan(0);
  });

  it("withholds a deferred answer that would cross the segment cap", async () => {
    const t = setup({ cost: { maxSegmentsPerConversation: 1 } });
    await t.ussd("", true);
    await t.ussd("3");
    const pending = t.ussd("Open on Sunday?");
    await flush();
    t.clock.advance(4000);
    await pending;
    t.gated.resolve("x".repeat(200)); // two GSM-7 segments, over a cap of 1
    await t.background.settle();
    expect(t.sent).toHaveLength(0);
    const record = await t.store.load(PHONE);
    expect(record?.cost).toMatchObject({ deferredSent: 0, smsSent: 0 });
    expect(
      t.lines.some((l) => l.level === "warn" && l.message.includes("segment cap")),
    ).toBe(true);
  });
});
