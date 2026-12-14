import { describe, expect, it } from "vitest";
import { checkModel } from "@kalangu/core";
import { fakeNurse, type NurseModel } from "../src/nurse.js";

const invoke = (model: NurseModel, input: { question: string; locale: string }) =>
  model.answer(input.question, input.locale);

describe("clinic nurses under checkModel (docs/model-conformance.md)", () => {
  it("the fast fake nurse passes with no findings", async () => {
    const problems = await checkModel(() => fakeNurse({ delayMs: 1 }), invoke, {
      locales: [
        { locale: "en", question: "Is the clinic open on Sunday?", accept: /closed on Sundays/ },
        { locale: "fr", question: "Ouvert le dimanche ?", accept: /fermée/ },
      ],
      maxAnswerChars: 500,
      slowMs: 1000,
    });
    expect(problems).toEqual([]);
  });

  it("the slow fake nurse reports only the latency trait", async () => {
    const problems = await checkModel(() => fakeNurse({ delayMs: 60 }), invoke, { slowMs: 5 });
    expect(problems).toHaveLength(1);
    expect(problems[0]!.check).toBe("answers within the configured time");
  });
});
