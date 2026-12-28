import { describe, expect, it } from "vitest";
import { silentLogger } from "@kalangu/core";
import { createPhone, parseSessionBundle, recordSession, replay } from "@kalangu/sim";
import { createClinic } from "../src/clinic.js";
import { fakeNurse } from "../src/nurse.js";

const clinic = () =>
  createClinic({
    channels: [],
    // Slow enough that the answer defers to SMS, like the demo's path.
    model: fakeNurse({ delayMs: 60 }),
    deadlineMs: 20,
    logger: silentLogger,
  });

const conversation = [
  { type: "dial", code: "*384*1#" },
  { type: "press", input: "2" },
  { type: "press", input: "Is the clinic open on Sunday?" },
] as const;

const record = (freeText: "mask" | "keep") =>
  recordSession(createPhone(clinic(), { code: "*384*1#", sender: "CLINIC" }), conversation, { freeText });

describe("clinic session bundles (issue #117)", () => {
  it("replays a saved conversation, late SMS included, with identical screens", async () => {
    const json = JSON.stringify(await record("keep"));
    expect(json).not.toContain("+254700000001");
    expect(json).toContain("closed on Sundays");
    expect(await replay(parseSessionBundle(json), clinic())).toEqual({ ok: true, diff: "", maskedSteps: 0 });
  });

  it("by default leaves the question out, and says a step was masked", async () => {
    const bundle = await record("mask");
    expect(JSON.stringify(bundle)).not.toContain("Is the clinic open");
    const result = await replay(bundle, clinic());
    expect(result.maskedSteps).toBe(1);
  });
});
