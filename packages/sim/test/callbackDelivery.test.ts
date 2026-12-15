import { describe, expect, it } from "vitest";
import {
  ask,
  createAgent,
  memoryPaymentStore,
  menu,
  pay,
  say,
  silentLogger,
  smsChannel,
  ussdChannel,
  type Clock,
} from "@kalangu/core";
import { createFakeProvider, createPhone, type SimPhone } from "../src/index.js";

/**
 * Callback delivery through the simulated phone (issue #118,
 * docs/payments-design.md §6.4): a provider callback settles the payment
 * through the agent, across hang-ups and redials, exactly once.
 */

const PAY_ID = "00000000-0000-4000-8000-000000000001";
const PAID_TEXT = "Paid. See you on Monday.";
const RECEIPT_TEXT = "Receipt: 500.00 KES paid to CLINIC. Ref 00000000.";
const FAILED_TEXT = "Payment not completed: The payment was not completed. Nothing was charged.";

/** A clock whose timers fire only when the test advances time. */
function manualClock(start = 1_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
  };
  function advance(ms: number) {
    now += ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      due[1].fn();
    }
  }
  return { clock, advance };
}

async function flush() {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

function setup(options: { resumeWindowMs?: number } = {}) {
  const timers = manualClock();
  // The fake settles only on its own after an hour, and the agent polls only
  // hourly: in these tests a callback is what settles the payment.
  const provider = createFakeProvider({ settleAfterMs: 3_600_000 });
  const store = memoryPaymentStore();
  let n = 0;
  const consult = pay(
    { amount: "500", currency: "KES", reason: "Consultation" },
    {
      onPaid: say(PAID_TEXT),
      onFailed: (payment) => `Payment not completed: ${payment.failureMessage}`,
      onDeclined: say("No problem."),
    },
  );
  const start = menu("Clinic", {
    "Pay consultation": consult,
    "Ask a nurse": ask("Type your question", (q) => `You asked: ${q}`),
    "Opening hours": say("Open Monday to Saturday, 8:00 to 18:00."),
  });
  const agent = createAgent({
    start,
    channels: [ussdChannel(), smsChannel({ send: async () => {} })],
    logger: silentLogger,
    clock: timers.clock,
    resumeWindowMs: options.resumeWindowMs ?? 5 * 60_000,
    payments: {
      provider,
      store,
      payeeName: "CLINIC",
      policy: { currencies: ["KES"], maxPerPayment: { KES: "5000" } },
      pollScheduleMs: [3_600_000],
      pollRepeatMs: 3_600_000,
      giveUpAfterMs: 7 * 24 * 3_600_000,
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    },
  });
  const phone = createPhone(agent, { code: "*384*1#", fakeProvider: provider });
  return { phone, provider, store, timers };
}

/** Dials, chooses the pay step and says Yes. The session ends; initiation finishes in the background. */
async function startPayment(phone: SimPhone) {
  await phone.dial("*384*1#");
  await phone.press("1");
  const screen = await phone.press("1");
  expect(screen).toMatchObject({ text: "You will receive a prompt to enter your PIN.", end: true });
  await flush();
}

describe("deliverCallback through the simulated phone", () => {
  it("settles a payment while another live session is open; the outcome takes that session's place", async () => {
    const t = setup();
    await startPayment(t.phone);
    expect((await t.store.get(PAY_ID))?.status).toBe("ACCEPTED");

    await t.phone.dial("*384*1#");
    expect(await t.phone.press("2")).toMatchObject({ text: "Type your question", end: false });

    await t.phone.deliverCallback(PAY_ID, "COMPLETED");
    expect(t.phone.inSession).toBe(true);
    expect(t.phone.inbox.map((m) => m.text)).toEqual([PAID_TEXT, RECEIPT_TEXT]);
    expect((await t.store.get(PAY_ID))?.status).toBe("COMPLETED");

    // The outcome (a `say` onPaid) ended that conversation, as a poll-settled
    // outcome would: the next input shows the start, and the flow works from there.
    expect(await t.phone.press("Is it open on Sunday?")).toEqual({
      text: "Clinic\n1. Pay consultation\n2. Ask a nurse\n3. Opening hours",
      end: false,
    });
    expect(await t.phone.press("2")).toMatchObject({ text: "Type your question", end: false });
    expect(await t.phone.press("Is it open on Sunday?")).toMatchObject({
      text: "You asked: Is it open on Sunday?",
      end: true,
    });
    expect(t.phone.inbox).toHaveLength(2);
  });

  it("settles after a hang-up when the user redials within the resume window", async () => {
    const t = setup();
    await startPayment(t.phone);

    await t.phone.dial("*384*1#");
    await t.phone.press("2"); // at the ask step
    t.phone.hangUp();
    t.timers.advance(60_000); // still inside the resume window

    expect(await t.phone.dial("*384*1#")).toMatchObject({ text: "Type your question", end: false });
    t.phone.hangUp();

    await t.phone.deliverCallback(PAY_ID, "COMPLETED");
    expect(t.phone.inbox.map((m) => m.text)).toEqual([PAID_TEXT, RECEIPT_TEXT]);
    expect((await t.store.get(PAY_ID))?.status).toBe("COMPLETED");

    // Redialling after the callback landed shows the start: the outcome ended
    // the resumed conversation, and the flow works from the menu again.
    expect(await t.phone.dial("*384*1#")).toEqual({
      text: "Clinic\n1. Pay consultation\n2. Ask a nurse\n3. Opening hours",
      end: false,
    });
    expect(await t.phone.press("2")).toMatchObject({ text: "Type your question", end: false });
    expect(await t.phone.press("Is it open on Sunday?")).toMatchObject({
      text: "You asked: Is it open on Sunday?",
      end: true,
    });
  });

  it("after the resume window lapses, the callback still notifies once but the session starts at the top", async () => {
    const t = setup({ resumeWindowMs: 5_000 });
    await startPayment(t.phone);

    await t.phone.dial("*384*1#");
    await t.phone.press("2"); // at the ask step
    t.phone.hangUp();
    t.timers.advance(6_000); // past the resume window

    await t.phone.deliverCallback(PAY_ID, "COMPLETED");
    expect(t.phone.inbox.map((m) => m.text)).toEqual([PAID_TEXT, RECEIPT_TEXT]);
    expect((await t.store.get(PAY_ID))?.status).toBe("COMPLETED");

    // No resurrection of the dropped ask: a redial starts from the menu.
    expect(await t.phone.dial("*384*1#")).toEqual({
      text: "Clinic\n1. Pay consultation\n2. Ask a nurse\n3. Opening hours",
      end: false,
    });
    expect(await t.phone.press("2")).toMatchObject({ text: "Type your question", end: false });
  });

  it("sends no second notification for a duplicate callback", async () => {
    const t = setup();
    await startPayment(t.phone);
    t.phone.hangUp();

    await t.phone.deliverCallback(PAY_ID, "COMPLETED");
    await t.phone.deliverCallback(PAY_ID, "COMPLETED");
    // Even a late callback disagreeing with the outcome changes nothing.
    await t.phone.deliverCallback(PAY_ID, "FAILED");

    expect(t.phone.inbox.map((m) => m.text)).toEqual([PAID_TEXT, RECEIPT_TEXT]);
    expect((await t.store.get(PAY_ID))?.status).toBe("COMPLETED");
  });

  it("a failure callback marks the payment FAILED and tells the user once, with no receipt", async () => {
    const t = setup();
    await startPayment(t.phone);
    t.phone.hangUp();

    await t.phone.deliverCallback(PAY_ID, "FAILED");
    expect(t.phone.inbox.map((m) => m.text)).toEqual([FAILED_TEXT]);
    expect((await t.store.get(PAY_ID))?.status).toBe("FAILED");

    await t.phone.deliverCallback(PAY_ID, "FAILED");
    expect(t.phone.inbox.map((m) => m.text)).toEqual([FAILED_TEXT]);
  });

  it("a callback for an unknown reference changes no screen and no store record", async () => {
    const t = setup();
    await startPayment(t.phone);

    await t.phone.dial("*384*1#");
    await t.phone.press("2"); // at the ask step

    await t.phone.deliverCallback("ffffffff-0000-4000-8000-000000000099", "COMPLETED");

    expect(t.phone.inbox).toHaveLength(0);
    expect(t.store.size).toBe(1);
    expect((await t.store.get(PAY_ID))?.status).toBe("ACCEPTED");
    expect(await t.provider.status("ffffffff-0000-4000-8000-000000000099")).toEqual({ found: false });
    // The waiting question is untouched.
    expect(await t.phone.press("Is it open on Sunday?")).toMatchObject({
      text: "You asked: Is it open on Sunday?",
      end: true,
    });

    // And the real payment still settles afterwards.
    await t.phone.deliverCallback(PAY_ID, "COMPLETED");
    expect(t.phone.inbox.map((m) => m.text)).toEqual([PAID_TEXT, RECEIPT_TEXT]);
  });

  it("needs the fake provider on the phone, and payments on the agent", async () => {
    const t = setup();
    const bare = createAgent({
      start: menu("Clinic", { Hours: say("8 to 18") }),
      channels: [ussdChannel()],
      logger: silentLogger,
      clock: t.timers.clock,
    });
    const noProvider = createPhone(bare, { code: "*384*1#" });
    await expect(noProvider.deliverCallback(PAY_ID, "COMPLETED")).rejects.toThrow(/fakeProvider/);

    const noPayments = createPhone(bare, { code: "*384*1#", fakeProvider: t.provider });
    await expect(noPayments.deliverCallback(PAY_ID, "COMPLETED")).rejects.toThrow(/payments/);
    expect(t.store.size).toBe(0);
  });
});
