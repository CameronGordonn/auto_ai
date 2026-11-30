// Small, dependency-free abuse limits shared by the HTTP API and the WebSocket.
import type { IncomingMessage } from 'node:http';

/**
 * The client's address. X-Forwarded-For is only believed when TRUST_PROXY=1 (i.e. the server sits
 * behind your own reverse proxy); otherwise anyone could pick a fresh "IP" per request and dodge limits.
 * With a trusted proxy we take the right-most entry, which is the one the proxy itself appended.
 */
export function clientIp(req: IncomingMessage, trustProxy = process.env.TRUST_PROXY === '1'): string {
  if (trustProxy) {
    const fwd = req.headers['x-forwarded-for'];
    const list = (Array.isArray(fwd) ? fwd.join(',') : (fwd ?? ''))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.length) return list[list.length - 1].slice(0, 64);
  }
  return (req.socket.remoteAddress ?? '?').slice(0, 64);
}

/** Fixed-window counter per key, with a hard cap on how many keys it remembers. */
export class RateLimiter {
  private hits = new Map<string, { n: number; resetAt: number }>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private maxKeys = 20_000,
  ) {}

  /** Counts one hit. Returns false when the key is over its limit for this window. */
  hit(key: string, now = Date.now()): boolean {
    let h = this.hits.get(key);
    if (!h || now >= h.resetAt) {
      if (!h && this.hits.size >= this.maxKeys) this.prune(now);
      if (!h && this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value!); // drop the oldest key
      h = { n: 0, resetAt: now + this.windowMs };
      this.hits.set(key, h);
    }
    h.n++;
    return h.n <= this.limit;
  }

  /** Over the limit right now, without counting a hit. */
  blocked(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    return !!h && now < h.resetAt && h.n >= this.limit;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  prune(now = Date.now()): void {
    for (const [k, h] of this.hits) if (now >= h.resetAt) this.hits.delete(k);
  }

  get size(): number {
    return this.hits.size;
  }
}
