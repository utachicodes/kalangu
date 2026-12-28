import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { BodyTooLarge, MAX_BODY_BYTES, toRequest } from "../src/requestBody.js";

const incoming = (body: Buffer, headers: Record<string, string> = {}, method = "POST") =>
  Object.assign(Readable.from([body]), { headers, method, url: "/ussd" }) as unknown as IncomingMessage;

describe("request body cap", () => {
  it("passes a normal callback body through", async () => {
    const body = "sessionId=1&text=1";
    const request = await toRequest(incoming(Buffer.from(body)), 3000);
    expect(await request.text()).toBe(body);
  });

  it("refuses a body over the limit while reading, even without a Content-Length", async () => {
    await expect(toRequest(incoming(Buffer.alloc(MAX_BODY_BYTES + 1)), 3000)).rejects.toBeInstanceOf(BodyTooLarge);
  });

  it("refuses a declared Content-Length over the limit without reading the body", async () => {
    const req = incoming(Buffer.from("x"), { "content-length": String(MAX_BODY_BYTES + 1) });
    await expect(toRequest(req, 3000)).rejects.toBeInstanceOf(BodyTooLarge);
    expect(req.readableFlowing).toBeNull();
  });
});
