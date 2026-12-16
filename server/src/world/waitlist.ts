// Phase 0 of #286, "a being of your own": a waitlist for founding keepers. The keeper makes the waitlist product on
// Gumroad by hand; the island links to it and counts, per day, the clicks through to it and the sign-ups. Never who:
// a sign-up is kept only as a hash of the store's sale id, so it is counted once and nothing else is known.
import { createHash } from 'node:crypto';
import type { DB } from '../db.js';
import { envNumber } from '../settings.js';
import { dayOf } from './digest.js';

/** Where on the island a click to the waitlist came from. Anything else is counted as `other`. */
export const ADOPT_FROM = ['welcome', 'support'] as const;
export type AdoptFrom = (typeof ADOPT_FROM)[number] | 'other';
export const adoptFrom = (v: string | null): AdoptFrom =>
  (ADOPT_FROM as readonly string[]).includes(v ?? '') ? (v as AdoptFrom) : 'other';

export interface WaitlistConfig {
  /** The waitlist's store page (https only), or null while there is none: then the island shows no offer. */
  url: string | null;
  /** The store's product id for it, to count sign-ups. */
  productId: string | null;
  /** The planned founding offer, as the island states it. */
  priceUsd: number;
  slots: number;
}

export function waitlistFromEnv(env: NodeJS.ProcessEnv = process.env): WaitlistConfig {
  const url = (env.ADOPT_URL ?? '').trim();
  return {
    url: /^https:\/\/[^\s]+$/.test(url) ? url : null,
    productId: (env.ADOPT_PRODUCT_ID ?? '').trim() || null,
    priceUsd: envNumber(env, 'ADOPT_PRICE_USD', 12),
    slots: envNumber(env, 'ADOPT_SLOTS', 5),
  };
}

export class Waitlist {
  constructor(
    private db: DB,
    readonly cfg: WaitlistConfig,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS waitlist_signups (
      key TEXT PRIMARY KEY, day TEXT NOT NULL, reversed INTEGER NOT NULL DEFAULT 0
    )`);
  }

  get open(): boolean {
    return this.cfg.url !== null;
  }

  /** Whether a store sale is a sign-up for the waitlist. */
  isSignup(productId: string): boolean {
    return this.cfg.productId !== null && productId === this.cfg.productId;
  }

  /** A sign-up, counted once by a hash of its sale id; a refunded one stops counting. True when something changed. */
  record(saleId: string, at: number, reversed: boolean): boolean {
    const key = createHash('sha256').update(`waitlist:${saleId}`).digest('hex');
    const known = this.db.prepare('SELECT reversed FROM waitlist_signups WHERE key = ?').get(key) as { reversed: number } | undefined;
    if (!known) {
      this.db.prepare('INSERT INTO waitlist_signups (key, day, reversed) VALUES (?, ?, ?)').run(key, dayOf(at), reversed ? 1 : 0);
      return !reversed;
    }
    if (reversed && !known.reversed) {
      this.db.prepare('UPDATE waitlist_signups SET reversed = 1 WHERE key = ?').run(key);
      return true;
    }
    return false;
  }

  /** Sign-ups per day, for the given days. */
  byDay(days: string[]): Record<string, number> {
    const out: Record<string, number> = Object.fromEntries(days.map((d) => [d, 0]));
    if (!days.length) return out;
    const rows = this.db
      .prepare(
        `SELECT day, COUNT(*) AS n FROM waitlist_signups WHERE reversed = 0 AND day IN (${days.map(() => '?').join(',')}) GROUP BY day`,
      )
      .all(...days) as Array<{ day: string; n: number }>;
    for (const r of rows) out[r.day] = r.n;
    return out;
  }

  total(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM waitlist_signups WHERE reversed = 0').get() as { n: number }).n;
  }
}
