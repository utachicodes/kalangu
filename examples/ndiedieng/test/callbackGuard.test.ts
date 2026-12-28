import { describe, expect, it } from "vitest";
import { BodyTooLargeError, hasSecretPrefix, readBody, rejectBeforeBody } from "../src/callbackGuard.js";

describe("ndiedieng callback protection", () => {
  it("matches a secret-prefixed callback path", () => {
    const secret = "3f9a1c0e7b2d4a6f";
    expect(hasSecretPrefix("/3f9a1c0e7b2d4a6f/ussd", secret)).toBe(true);
    expect(hasSecretPrefix("/3f9a1c0e7b2d4a6f/sms", secret)).toBe(true);
    expect(hasSecretPrefix("/ussd", secret)).toBe(false);
  });

  it("rejects a missing secret before the body is read", () => {
    const secret = "3f9a1c0e7b2d4a6f";
    expect(rejectBeforeBody({ url: "/3f9a1c0e7b2d4a6f/ussd", headers: {} }, { secret })).toBeUndefined();
    expect(rejectBeforeBody({ url: "/ussd", headers: {} }, { secret })?.status).toBe(404);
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
