// Push notifications to the keeper's phone through ntfy (https://ntfy.sh). Off unless NTFY_TOPIC is set.
// The topic name is the only secret (anyone who knows it can read it), so it is long and random.
// Messages carry only what is public anyway: titles, amounts, the being's posts.

export type AlertPriority = 'min' | 'low' | 'default' | 'high' | 'urgent';
const PRIORITY: Record<AlertPriority, number> = { min: 1, low: 2, default: 3, high: 4, urgent: 5 };

export interface AlertOptions {
  priority?: AlertPriority;
  /** Opened when the notification is tapped. */
  click?: string;
  tags?: string[];
  /** Skip if the same key was sent within this long (ms). */
  cooldownMs?: number;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class Alerts {
  private last = new Map<string, number>();

  constructor(
    private topic: string | undefined,
    private server = 'https://ntfy.sh',
    private fetchFn: FetchLike = fetch,
  ) {
    this.server = server.replace(/\/+$/, '');
  }

  static fromEnv(env = process.env, fetchFn: FetchLike = fetch): Alerts {
    const topic = env.NTFY_TOPIC?.trim();
    const server = env.NTFY_SERVER?.trim() || 'https://ntfy.sh';
    if (topic && !/^[A-Za-z0-9_-]{16,64}$/.test(topic))
      console.warn('[alerts] NTFY_TOPIC must be 16-64 letters, digits, - or _; alerts are off');
    // https only (http just for a local test server).
    const serverOk = /^https:\/\//.test(server) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(server);
    if (!serverOk) console.warn('[alerts] NTFY_SERVER must be https; alerts are off');
    const ok = !!topic && /^[A-Za-z0-9_-]{16,64}$/.test(topic) && serverOk;
    return new Alerts(ok ? topic : undefined, server, fetchFn);
  }

  get enabled(): boolean {
    return !!this.topic;
  }

  /** Never throws. Resolves true if ntfy accepted it. */
  async send(key: string, title: string, message: string, opts: AlertOptions = {}, now = Date.now()): Promise<boolean> {
    if (!this.topic) return false;
    const prev = this.last.get(key);
    if (opts.cooldownMs && prev !== undefined && now - prev < opts.cooldownMs) return false;
    this.last.set(key, now);
    try {
      // JSON publishing (to the server root) keeps any characters in titles; HTTP headers would not.
      const res = await this.fetchFn(`${this.server}/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          topic: this.topic,
          title: title.slice(0, 120),
          message: message.slice(0, 1000),
          priority: PRIORITY[opts.priority ?? 'default'],
          ...(opts.tags?.length ? { tags: opts.tags } : {}),
          ...(opts.click && /^https:\/\//.test(opts.click) ? { click: opts.click } : {}),
        }),
      });
      if (!res.ok) console.warn(`[alerts] ntfy said HTTP ${res.status}`);
      return res.ok;
    } catch (e) {
      console.warn('[alerts] send failed:', String(e).slice(0, 200));
      return false;
    }
  }
}
