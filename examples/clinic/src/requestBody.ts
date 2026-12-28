import type { IncomingMessage } from "node:http";

/** USSD and SMS callbacks are a few hundred bytes; anything near this is not one. */
export const MAX_BODY_BYTES = 64 * 1024;

export class BodyTooLarge extends Error {
  constructor() {
    super("Request body too large");
  }
}

/**
 * Turns a Node request into a Fetch Request, refusing bodies over `limit`
 * bytes with BodyTooLarge (answer 413) instead of buffering them. A declared
 * Content-Length over the limit is refused before reading anything.
 */
export async function toRequest(req: IncomingMessage, port: number, limit = MAX_BODY_BYTES): Promise<Request> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk as Buffer);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const method = req.method ?? "GET";
  return new Request(`http://localhost:${port}${req.url ?? "/"}`, {
    method,
    headers,
    ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
  });
}
