import { describe, expect, it } from "vitest";
import { ask, createAgent, menu, say, silentLogger, type Channel, type Step } from "@kalangu/core";
import { createPhone, parseSessionBundle, recordSession, replay, type SessionBundle } from "../src/index.js";

const PHONE = "+254700000123";
const CODE = "*384*1#";

function agent(start: Step, channels: readonly Channel[] = []) {
  return createAgent({ start, channels, logger: silentLogger });
}

const greeting = (text = "Open 8 to 18.") =>
  menu("Clinic", [
    { label: "Hours", to: say(text) },
    { label: "Name", to: ask("Your name?", (name: string) => `Thank you ${name.toUpperCase()}`) },
  ]);

const phoneFor = (start: Step) => createPhone(agent(start), { phone: PHONE, code: CODE, sender: "CLINIC" });

const press = (input: string) => ({ type: "press" as const, input });
const dial = { type: "dial" as const, code: CODE };

const stepTexts = (bundle: SessionBundle) =>
  bundle.events.map((e) => ("screen" in e ? e.screen.text : "text" in e ? e.text : ""));

describe("session bundles (issue #117)", () => {
  it("replays identically after a save and a load", async () => {
    const bundle = await recordSession(phoneFor(greeting()), [dial, press("1")]);
    const loaded = parseSessionBundle(JSON.stringify(bundle, null, 2));
    expect(await replay(loaded, agent(greeting()))).toEqual({ ok: true, diff: "", maskedSteps: 0 });
  });

  it("reports the screen a changed string differs on", async () => {
    const bundle = await recordSession(phoneFor(greeting()), [dial, press("1")]);
    const result = await replay(bundle, agent(greeting("Open 9 to 17.")));
    expect(result.ok).toBe(false);
    expect(result.diff).toContain("-Open 8 to 18. [END]");
    expect(result.diff).toContain("+Open 9 to 17. [END]");
  });

  it("masks the caller's number and typed text, and where a screen repeats it", async () => {
    const bundle = await recordSession(phoneFor(greeting()), [dial, press("2"), press("Awa Ndéye")]);
    const json = JSON.stringify(bundle);
    expect(json).not.toContain(PHONE);
    expect(json).not.toMatch(/awa|ndeye|ndéye/i);
    // The agent shouted it back; the shape survives.
    expect(stepTexts(bundle).at(-1)).toBe("Thank you XXX XXXXX");
    // The menu choice is kept, so the replay reaches the same screens.
    expect(bundle.events[1]).toMatchObject({ input: "2" });
    expect(await replay(bundle, agent(greeting()))).toEqual({ ok: true, diff: "", maskedSteps: 1 });
  });

  it("keeps a choice typed as its label", async () => {
    const bundle = await recordSession(phoneFor(greeting()), [dial, press("hours")]);
    expect(bundle.events[1]).toMatchObject({ input: "hours" });
  });

  it("masks a digit answer that is not a menu choice", async () => {
    const start = ask("PIN or age?", () => "Noted");
    const bundle = await recordSession(phoneFor(start), [dial, press("47")]);
    expect(bundle.events[1]).toMatchObject({ input: "00", masked: true });
  });

  it("masks numbers in screens, dial codes and typed text even when free text is kept", async () => {
    const start = say("Call 0712 345 678 or +254 733 111 222. You are +254700000123, 0700000123. Since 2026-12-28.");
    const phone = createPhone(agent(start), { phone: PHONE, code: CODE });
    const bundle = await recordSession(
      phone,
      [
        { type: "dial", code: "*384*1*0712345678#" },
        { type: "sms", text: "call me on 0712-345-678 please" },
      ],
      { freeText: "keep" },
    );
    const json = JSON.stringify(bundle);
    expect(json).not.toMatch(/712[ -]?345|733 ?111|700000123/);
    expect(json).toContain("please");
    expect(json).toContain("<caller>");
    expect(json).toContain("2026-12-28");
  });

  it("hides what the mask list names, and replays with the same list", async () => {
    const start = say("Hello Fatou, your visit is Monday.");
    const bundle = await recordSession(phoneFor(start), [dial], { mask: ["fatou"] });
    expect(stepTexts(bundle)).toEqual(["Hello [masked], your visit is Monday."]);
    expect((await replay(bundle, agent(start), { mask: ["fatou"] })).ok).toBe(true);
    expect((await replay(bundle, agent(start))).ok).toBe(false);
  });

  it("reports a conversation that now ends early instead of throwing", async () => {
    const bundle = await recordSession(phoneFor(greeting()), [dial, press("2"), press("Awa")]);
    const result = await replay(bundle, agent(say("Closed today.")));
    expect(result.ok).toBe(false);
    expect(result.diff).toContain("no USSD session");
  });

  it("masks text sent by SMS and the reply that repeats it", async () => {
    const start = ask("Your name?", (name: string) => `Hello ${name}`);
    const bundle = await recordSession(phoneFor(start), [
      { type: "sms", text: "hi" },
      { type: "sms", text: "Mariama" },
    ]);
    expect(JSON.stringify(bundle)).not.toContain("Mariama");
    expect(bundle.events.map((e) => e.kind)).toEqual(["sms-out", "sms-in", "sms-out", "sms-in"]);
    expect((await replay(bundle, agent(start))).ok).toBe(true);
  });

  it("hides typed text that pagination cuts across screens", async () => {
    const start = ask("Story?", (story: string) => `You said: ${story}`);
    const story = "Ousmane has had a fever since monday ".repeat(10).trim();
    const bundle = await recordSession(phoneFor(start), [dial, press(story), press("98")]);
    expect(stepTexts(bundle).join("\n")).not.toMatch(/ousmane|fever|since|monday/i);
    expect((await replay(bundle, agent(start))).ok).toBe(true);
  });

  it("hides part of typed text that a screen repeats", async () => {
    const start = ask("Full name?", (name: string) => `Thanks ${name.split(" ").slice(0, 2).join(" ")}`);
    const bundle = await recordSession(phoneFor(start), [dial, press("Awa Ndiaye Diop")]);
    expect(stepTexts(bundle).at(-1)).toBe("Thanks Xxx Xxxxxx");
  });

  it.each([
    ["without its punctuation", "Aminata!", (t: string) => t.replace("!", ""), "Aminata"],
    ["with thousands separators", "250000", (t: string) => Number(t).toLocaleString("en-US"), "250,000"],
    ["with its spaces removed", "12 34 56", (t: string) => t.replaceAll(" ", ""), "123456"],
  ])("hides typed text repeated %s", async (_name, typed, echo, leak) => {
    const start = ask("Value?", (value: string) => `Got ${echo(value)} now`);
    const bundle = await recordSession(phoneFor(start), [dial, press(typed)]);
    expect(stepTexts(bundle).at(-1)).not.toContain(leak);
  });

  it("applies the mask list and number masking to a choice typed as its label", async () => {
    const start = menu("Who?", [
      { label: "Fatou Sow", to: say("ok") },
      { label: "0771112233", to: say("ok") },
    ]);
    const named = await recordSession(phoneFor(start), [dial, press("fatou sow")], { mask: ["fatou"] });
    expect(named.events[1]).toMatchObject({ input: "[masked] sow", masked: true });
    const numbered = await recordSession(phoneFor(start), [dial, press("0771112233")]);
    expect(JSON.stringify(numbered)).not.toContain("0771112233");
  });

  it("hides a masked name as a USSD screen spells it", async () => {
    const start = say("Hello Ndiogou Ka.");
    const bundle = await recordSession(phoneFor(start), [dial], { mask: ["Ndiogou Kâ"] });
    expect(stepTexts(bundle)).toEqual(["Hello [masked]."]);
  });

  it("hides pieces of a typed word that is cut mid-word across screens", async () => {
    const start = ask("Email?", (email: string) => `Your email is ${email} ok`);
    const phone = createPhone(agent(start), { phone: PHONE, code: CODE, maxScreenChars: 40 });
    const email = "aminata.ndiaye.diallo@example-company.sn";
    const bundle = await recordSession(phone, [dial, press(email), press("98"), press("98")]);
    expect(stepTexts(bundle).join("\n")).not.toMatch(/aminata|diallo|ompany/);
  });

  it("still hides a single word on the last page when it is shown again", async () => {
    // A long question, not a final answer: its last page can be shown again.
    const next = ask(`${"and then ".repeat(8)}Coumba. Again?`, () => "ok");
    const start = ask("Name?", () => next);
    const app = createAgent({ start, steps: [next], channels: [], logger: silentLogger });
    const phone = createPhone(app, { phone: PHONE, code: CODE, maxScreenChars: 60 });
    const bundle = await recordSession(phone, [dial, press("Coumba Sarr"), press("98"), { type: "hangUp" }, dial]);
    expect(bundle.events.at(-1)).not.toMatchObject({ screen: { end: true } });
    expect(stepTexts(bundle).join("\n")).not.toContain("Coumba");
  });

  it("replays with the masked number's digits as zeros", async () => {
    const start = say("ok");
    const bundle = await recordSession(phoneFor(start), [dial]);
    let seen = "";
    const spy = agent(ask("?", () => "ok"));
    const handle = spy.withChannels.bind(spy);
    spy.withChannels = (channels) => {
      const wired = handle(channels);
      const run = wired.handle.bind(wired);
      wired.handle = (request) => {
        seen = request.phone;
        return run(request);
      };
      return wired;
    };
    await replay(bundle, spy);
    expect(seen).toBe("+254000000000");
  });

  it("refuses text that is not a bundle", () => {
    const phone = '"version":1,"phone":{"number":"a","sender":"b"}';
    expect(() => parseSessionBundle(`{${phone},"events":[{"kind":"toString"}]}`)).toThrow(/no known kind/);
    expect(() => parseSessionBundle('{"version":1,"phone":{"number":"a","sender":"b","code":1},"events":[]}')).toThrow(
      /phone.code/,
    );
    expect(() => parseSessionBundle("{}")).toThrow(/version 1/);
    expect(() => parseSessionBundle('{"version":1,"phone":{"number":"a","sender":"b"},"events":[{"kind":"x"}]}')).toThrow(
      /no known kind/,
    );
    expect(() =>
      parseSessionBundle('{"version":1,"phone":{"number":"a","sender":"b"},"events":[{"kind":"press","input":"1"}]}'),
    ).toThrow(/needs a screen/);
    expect(() => parseSessionBundle("not json")).toThrow(SyntaxError);
  });
});
