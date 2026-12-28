/** Maximum callback body size. USSD and SMS payloads are small; anything larger is dropped. */
export const MAX_CALLBACK_BODY_BYTES = 64 * 1024;

export class BodyTooLargeError extends Error {
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`);
    this.name = "BodyTooLargeError";
    this.maxBytes = maxBytes;
  }
}

/** Read a request body, stopping as soon as the byte limit is exceeded. */
export async function readBody(req: AsyncIterable<Uint8Array>, maxBytes = MAX_CALLBACK_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const destroy = (req as { destroy?: () => void }).destroy;
      if (typeof destroy === "function") destroy.call(req);
      throw new BodyTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** True when the request path is the secret callback path or sits under it. */
export function hasSecretPrefix(url: string | undefined, secret: string): boolean {
  const path = (url ?? "/").split("?")[0] ?? "/";
  return path === `/${secret}` || path.startsWith(`/${secret}/`);
}

/** The client address from an X-Forwarded-For header value. Trust it only behind your own proxy. */
export function forwardedForHeader(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.split(",")[0]?.trim() || undefined;
}

/**
 * Check callback guards before reading the body. Returns a rejection response,
 * or undefined when the request may proceed.
 */
export function rejectBeforeBody(
  req: { url?: string | undefined; headers: { [key: string]: string | string[] | undefined } },
  options: { secret?: string; allowedIps?: readonly string[] },
): Response | undefined {
  const allowedIps = (options.allowedIps ?? []).map((ip) => ip.trim()).filter(Boolean);
  if (allowedIps.length > 0) {
    const allowed = new Set(allowedIps);
    const ip = forwardedForHeader(req.headers["x-forwarded-for"]);
    if (!ip || !allowed.has(ip)) {
      return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain" } });
    }
  }
  if (options.secret && !hasSecretPrefix(req.url, options.secret)) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  }
  return undefined;
}
