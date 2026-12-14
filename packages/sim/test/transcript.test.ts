import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ask, createAgent, menu, say, silentLogger, ussdChannel } from "@kalangu/core";
import {
  assertTranscriptSnapshot,
  createPhone,
  diffTranscript,
  formatTranscript,
  recordTranscript,
} from "../src/index.js";

const clinic = menu("Clinic line", {
  "Opening hours": say("Open Monday to Saturday, 8:00 to 18:00."),
  "Ask a nurse": ask("Type your question", (q) => `You asked: ${q}`),
});

const agent = () => createAgent({ start: clinic, channels: [ussdChannel()], logger: silentLogger });

describe("formatTranscript", () => {
  it("marks the screen that ended the session", () => {
    const text = formatTranscript([
      { kind: "dial", code: "*384#", screen: { text: "Menu\n1. One", end: false } },
      { kind: "press", input: "1", screen: { text: "Done.", end: true } },
    ]);
    expect(text).toBe("$ dial *384#\nMenu\n1. One\n$ press 1\nDone. [END]\n");
  });

  it("shows SMS encoding and segment count", () => {
    const text = formatTranscript([
      {
        kind: "sms-in",
        sms: { from: "CLINIC", text: "Fermée le dimanche ë", at: new Date(0) },
      },
    ]);
    expect(text).toContain("SMS from CLINIC (1 segment, UCS-2 because of ë): Fermée le dimanche ë\n");
  });
});

describe("diffTranscript", () => {
  it("is empty when the texts match", () => {
    expect(diffTranscript("a\nb\n", "a\nb\n")).toBe("");
  });

  it("shows removed and added lines around the common ones", () => {
    const diff = diffTranscript("one\ntwo\nthree\n", "one\nTWO\nthree\n");
    expect(diff).toContain(" one");
    expect(diff).toContain("-two");
    expect(diff).toContain("+TWO");
    expect(diff).toContain(" three");
  });
});

describe("recordTranscript", () => {
  it("records dial, presses and the closing screen", async () => {
    const phone = createPhone(agent(), { code: "*384*1#" });
    const text = await recordTranscript(phone, [
      { type: "dial", code: "*384*1#" },
      { type: "press", input: "2" },
      { type: "press", input: "hello" },
    ]);
    expect(text).toBe(
      "$ dial *384*1#\n" +
        "Clinic line\n1. Opening hours\n2. Ask a nurse\n" +
        "$ press 2\nType your question\n" +
        "$ press hello\nYou asked: hello [END]\n",
    );
  });

  it("records SMS sent and received", async () => {
    const phone = createPhone(agent(), { sender: "CLINIC" });
    const text = await recordTranscript(phone, [
      { type: "sms", text: "hi" },
      { type: "sms", text: "1" },
    ]);
    expect(text).toContain("SMS to agent: hi\n");
    expect(text).toContain("SMS from CLINIC (1 segment): Clinic line\n");
    expect(text).toContain("SMS from CLINIC (1 segment): Open Monday to Saturday, 8:00 to 18:00.\n");
  });
});

describe("assertTranscriptSnapshot", () => {
  it("writes on update, passes on match, and fails with a diff on mismatch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kalangu-transcript-"));
    try {
      await expect(assertTranscriptSnapshot("sample", "one\n", { dir })).rejects.toThrow(
        /No transcript snapshot/,
      );
      await assertTranscriptSnapshot("sample", "one\n", { dir, update: true });
      expect(await readFile(join(dir, "sample.txt"), "utf8")).toBe("one\n");
      await expect(assertTranscriptSnapshot("sample", "one\n", { dir })).resolves.toBeUndefined();
      await expect(assertTranscriptSnapshot("sample", "two\n", { dir })).rejects.toThrow(/-one/);
      await expect(assertTranscriptSnapshot("sample", "two\n", { dir })).rejects.toThrow(/\+two/);
      await expect(assertTranscriptSnapshot("../escape", "x\n", { dir })).rejects.toThrow(
        /Invalid snapshot name/,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
