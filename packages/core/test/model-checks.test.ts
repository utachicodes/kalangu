import { describe, expect, it } from "vitest";
import { checkModel } from "../src/modelChecks.js";

interface Nurse {
  answer(question: string, locale: string, phone?: string): Promise<unknown>;
}

const invoke = (model: Nurse, input: { question: string; locale: string; phone: string }) =>
  model.answer(input.question, input.locale, input.phone);

const goodNurse = (): Nurse => ({
  async answer(_question, locale) {
    return locale === "fr"
      ? "La clinique est fermée le dimanche."
      : "The clinic is closed on Sundays.";
  },
});

describe("checkModel", () => {
  it("passes a well-behaved model with no findings", async () => {
    const problems = await checkModel(() => goodNurse(), invoke, {
      locales: [
        { locale: "fr", question: "Is the clinic open on Sunday?", accept: /fermée/ },
        { locale: "en", question: "Is the clinic open on Sunday?", accept: /closed/ },
      ],
      maxAnswerChars: 200,
      slowMs: 1000,
    });
    expect(problems).toEqual([]);
  });

  it("names an empty answer", async () => {
    const problems = await checkModel(
      () => ({ async answer() { return ""; } }),
      invoke,
    );
    expect(problems).toEqual([
      { check: "answers a normal question", problem: "returned an empty answer" },
    ]);
  });

  it("names a whitespace-only answer", async () => {
    const problems = await checkModel(
      () => ({ async answer() { return "   \n "; } }),
      invoke,
    );
    expect(problems.map((p) => p.problem)).toEqual(["returned an empty answer"]);
  });

  it("reports a throwing model instead of throwing", async () => {
    const problems = await checkModel(
      () => ({ async answer() { throw new Error("provider down"); } }),
      invoke,
    );
    expect(problems).toEqual([
      { check: "answers a normal question", problem: "threw Error: provider down" },
    ]);
  });

  it("names a non-string answer", async () => {
    const problems = await checkModel(
      () => ({ async answer() { return 42; } }),
      invoke,
    );
    expect(problems.map((p) => p.problem)).toEqual(["returned number instead of a string"]);
  });

  it("names an answer that echoes the caller's phone number", async () => {
    const problems = await checkModel(
      () => ({ async answer(_q: string, _l: string, phone?: string) { return `I will call ${phone} back.`; } }),
      invoke,
    );
    expect(problems).toEqual([
      {
        check: "answers do not echo the caller's phone number",
        problem: "answer contains +254700000099",
      },
    ]);
  });

  it("names a wrong-language answer against the declared expectation", async () => {
    const problems = await checkModel(() => goodNurse(), invoke, {
      locales: [{ locale: "fr", question: "Is the clinic open on Sunday?", accept: /closed on Sundays/ }],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]!.check).toBe("answers in fr");
    expect(problems[0]!.problem).toContain("did not match");
  });

  it("reports overlong answers against the configured limit", async () => {
    const problems = await checkModel(
      () => ({ async answer() { return "x".repeat(50); } }),
      invoke,
      { maxAnswerChars: 10 },
    );
    expect(problems).toEqual([
      {
        check: "answers stay within the configured length",
        problem: "answer is 50 characters, over the 10 limit",
      },
    ]);
  });

  it("reports slowness as a trait the agent will defer around", async () => {
    const problems = await checkModel(
      () => ({
        async answer() {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return "slow but fine";
        },
      }),
      invoke,
      { slowMs: 5 },
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]!.check).toBe("answers within the configured time");
    expect(problems[0]!.problem).toContain("defer");
  });

  it("collects one finding per fault when several probes fail", async () => {
    const problems = await checkModel(
      () => ({ async answer(_q: string, _l: string, phone?: string) { return `call ${phone}`; } }),
      invoke,
      { locales: [{ locale: "fr", question: "Sunday?", accept: /fermée/ }] },
    );
    expect(problems.map((p) => p.check)).toEqual([
      "answers do not echo the caller's phone number",
      "answers do not echo the caller's phone number",
      "answers in fr",
    ]);
  });
});
