import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { silentLogger } from "@kalangu/core";
import { assertTranscriptSnapshot, createPhone, recordTranscript } from "@kalangu/sim";
import { createClinic } from "../src/clinic.js";
import { fakeNurse } from "../src/nurse.js";

const snapshotsDir = fileURLToPath(new URL("__snapshots__", import.meta.url));

function clinicPhone() {
  const clinic = createClinic({
    channels: [],
    // Slow enough that the answer defers to SMS, like the demo's path.
    model: fakeNurse({ delayMs: 60 }),
    deadlineMs: 20,
    logger: silentLogger,
  });
  return createPhone(clinic, { code: "*384*1#", sender: "CLINIC" });
}

describe("clinic transcript snapshots (issue #113)", () => {
  it("records the English deferral conversation", async () => {
    const phone = clinicPhone();
    const transcript = await recordTranscript(phone, [
      { type: "dial", code: "*384*1#" },
      { type: "press", input: "2" },
      { type: "press", input: "Is the clinic open on Sunday?" },
    ]);
    await assertTranscriptSnapshot("clinic-en", transcript, { dir: snapshotsDir });
  });

  it("records the French deferral conversation", async () => {
    const phone = clinicPhone();
    const transcript = await recordTranscript(phone, [
      { type: "dial", code: "*384*1#" },
      { type: "press", input: "3" },
      { type: "press", input: "2" },
      { type: "press", input: "2" },
      { type: "press", input: "Ouvert le dimanche ?" },
    ]);
    await assertTranscriptSnapshot("clinic-fr", transcript, { dir: snapshotsDir });
  });
});
