import { describe, expect, it } from "vitest";
import { allowOnly, BodyTooLargeError, forwardedFor, hasSecretPrefix, readBody, rejectBeforeBody, secretPath } from "../src/callbackGuard.js";

const ok = async () => new Response("CON Clinic line");
const from = (ip?: string) => new Request("http://localhost/ussd", { method: "POST", headers: ip ? { "x-forwarded-for": ip } : {} });

describe("callback protection", () => {
  it("lets an allowed address through and refuses others without reaching the agent", async () => {
    let reached = 0;
    const handler = allowOnly(
      async () => {
        reached++;
        return ok();
      },
      { ips: ["196.201.214.10", " 196.201.214.11 "], ipOf: forwardedFor },
    );
    expect((await handler(from("196.201.214.11, 10.0.0.1"))).status).toBe(200);
    expect((await handler(from("203.0.113.9"))).status).toBe(403);
    expect((await handler(from())).status).toBe(403);
    expect(reached).toBe(1);
  });

  it("refuses an empty allowlist rather than allowing everyone", () => {
    expect(() => allowOnly(ok, { ips: [" "], ipOf: forwardedFor })).toThrow(/at least one address/);
  });

  it("puts routes under a secret, and refuses a guessable one", () => {
    expect(secretPath(undefined, "/ussd")).toBe("/ussd");
    expect(secretPath("3f9a1c0e7b2d4a6f", "/ussd")).toBe("/3f9a1c0e7b2d4a6f/ussd");
    expect(() => secretPath("short", "/ussd")).toThrow(/at least 16/);
    expect(() => secretPath("has/slash/in/it/xx", "/ussd")).toThrow();
  });

  it("matches a secret-prefixed callback path", () => {
    const secret = "3f9a1c0e7b2d4a6f";
    expect(hasSecretPrefix("/3f9a1c0e7b2d4a6f/ussd", secret)).toBe(true);
    expect(hasSecretPrefix("/3f9a1c0e7b2d4a6f/sms/delivery?x=1", secret)).toBe(true);
    expect(hasSecretPrefix("/ussd", secret)).toBe(false);
    expect(hasSecretPrefix("/3f9a1c0e7b2d4a6f-extra/ussd", secret)).toBe(false);
    expect(hasSecretPrefix(undefined, secret)).toBe(false);
  });

  it("rejects a disallowed address or missing secret before the body is read", () => {
    const secret = "3f9a1c0e7b2d4a6f";
    const allowed = rejectBeforeBody(
      { url: "/3f9a1c0e7b2d4a6f/ussd", headers: { "x-forwarded-for": "196.201.214.10" } },
      { secret, allowedIps: ["196.201.214.10"] },
    );
    expect(allowed).toBeUndefined();

    const badIp = rejectBeforeBody(
      { url: "/3f9a1c0e7b2d4a6f/ussd", headers: { "x-forwarded-for": "203.0.113.9" } },
      { secret, allowedIps: ["196.201.214.10"] },
    );
    expect(badIp?.status).toBe(403);

    const badSecret = rejectBeforeBody(
      { url: "/ussd", headers: { "x-forwarded-for": "196.201.214.10" } },
      { secret, allowedIps: ["196.201.214.10"] },
    );
    expect(badSecret?.status).toBe(404);
  });
});

describe("request body limit", () => {
  it("reads a small body within the limit", async () => {
    async function* chunks() {
      yield Buffer.from("hello ");
      yield Buffer.from("world");
    }
    const body = await readBody(chunks(), 64);
    expect(body.toString("utf8")).toBe("hello world");
  });

  it("stops reading once the limit is exceeded", async () => {
    let yielded = 0;
    async function* chunks() {
      yielded++;
      yield Buffer.alloc(8, 1);
      yielded++;
      yield Buffer.alloc(8, 2);
      yielded++;
      yield Buffer.alloc(8, 3);
    }
    await expect(readBody(chunks(), 10)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(yielded).toBe(2);
  });
});
