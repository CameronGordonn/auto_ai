// The only bridge from the world to the outside: proposals → policy → (human) approval → publisher.
import type { DB } from '../db.js';
import type { Studio } from '../studio/artifacts.js';
import type { Publisher } from './github.js';
import { checkProposal, disclosure, type Channel, type GatewayConfig, type ProposalInput } from './policy.js';

export type ProposalStatus = 'pending' | 'rejected' | 'awaiting_listing' | 'published' | 'failed';

export interface Proposal {
  id: number;
  at: number;
  artifactId: number;
  channel: Channel;
  title: string;
  description: string; // includes the gateway's disclosure
  priceUsd: number;
  status: ProposalStatus;
  note: string;
  url: string | null;
  externalId: string | null;
  decidedAt: number | null;
}

export type GatewayNotice = (text: string, importance: number) => void;

export class Gateway {
  constructor(
    private db: DB,
    private studio: Studio,
    readonly cfg: GatewayConfig,
    private publishers: Partial<Record<Channel, Publisher>>,
    private notify: GatewayNotice,
    private beingName: () => string,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, artifact_id INTEGER NOT NULL,
      channel TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, price_usd REAL NOT NULL,
      status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', url TEXT, decided_at INTEGER
    )`);
    const cols = (db.prepare('PRAGMA table_info(proposals)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('external_id')) db.exec('ALTER TABLE proposals ADD COLUMN external_id TEXT');
  }

  private row(r: Record<string, unknown>): Proposal {
    return {
      id: r.id as number,
      at: r.at as number,
      artifactId: r.artifact_id as number,
      channel: r.channel as Channel,
      title: r.title as string,
      description: r.description as string,
      priceUsd: r.price_usd as number,
      status: r.status as ProposalStatus,
      note: r.note as string,
      url: (r.url as string | null) ?? null,
      externalId: (r.external_id as string | null) ?? null,
      decidedAt: (r.decided_at as number | null) ?? null,
    };
  }

  get(id: number): Proposal | undefined {
    const r = this.db.prepare('SELECT * FROM proposals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.row(r) : undefined;
  }

  list(status?: ProposalStatus, limit = 100): Proposal[] {
    const rows = status
      ? this.db.prepare('SELECT * FROM proposals WHERE status = ? ORDER BY id DESC LIMIT ?').all(status, limit)
      : this.db.prepare('SELECT * FROM proposals ORDER BY id DESC LIMIT ?').all(limit);
    return (rows as Record<string, unknown>[]).map((r) => this.row(r));
  }

  private countSince(at: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM proposals WHERE at >= ?').get(at) as { n: number }).n;
  }

  /** Called by the being's propose_release action. */
  propose(input: ProposalInput, now = Date.now()): { ok: boolean; result: string } {
    const artifact = this.studio.get(input.artifactId);
    const errs = checkProposal(input, artifact, this.cfg, this.countSince(now - 86400_000));
    if (errs.length) return { ok: false, result: `the gateway refused: ${errs.join('; ')}` };
    const channel = input.channel as Channel;
    const info = this.db
      .prepare('INSERT INTO proposals (at, artifact_id, channel, title, description, price_usd, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now, input.artifactId, channel, input.title.trim(), input.description.trim() + disclosure(this.beingName()), channel === 'shop' ? input.priceUsd : 0, 'pending');
    this.studio.setStatus(input.artifactId, 'proposed');
    const id = Number(info.lastInsertRowid);
    if (this.cfg.autoApprove.includes(channel)) {
      void this.approve(id, 'auto-approved', now).catch((e) => console.error('[gateway] auto-approve failed', e));
      return { ok: true, result: `proposal #${id} passed the gateway and is being released` };
    }
    return { ok: true, result: `proposal #${id} is waiting for review by your keeper` };
  }

  async approve(id: number, note = '', now = Date.now()): Promise<Proposal> {
    const p = this.get(id);
    if (!p || p.status !== 'pending') throw new Error('not a pending proposal');
    const artifact = this.studio.get(p.artifactId)!;
    const publisher = this.publishers[p.channel];
    if (!publisher) throw new Error(`no publisher configured for ${p.channel}`);
    try {
      const r = await publisher.publish({ artifact, title: p.title, description: p.description, priceUsd: p.priceUsd });
      const status: ProposalStatus = r.url ? 'published' : 'awaiting_listing';
      this.db
        .prepare('UPDATE proposals SET status = ?, note = ?, url = ?, external_id = ?, decided_at = ? WHERE id = ?')
        .run(status, [note, r.note].filter(Boolean).join(' · '), r.url, r.externalId ?? null, now, id);
      const said = note && note !== 'auto-approved' ? ` Your keeper said: "${note}"` : '';
      if (status === 'published') {
        this.studio.setStatus(p.artifactId, 'released');
        this.notify(`Your work "${p.title}" was released on ${p.channel}.${said}`, 7);
      } else {
        this.notify(`Your keeper approved "${p.title}" for the shop. It will be listed soon.${said}`, 6);
      }
    } catch (e) {
      this.db.prepare('UPDATE proposals SET status = ?, note = ?, decided_at = ? WHERE id = ?').run('failed', String(e).slice(0, 500), now, id);
      this.studio.setStatus(p.artifactId, 'draft');
    }
    return this.get(id)!;
  }

  reject(id: number, note: string, now = Date.now()): Proposal {
    const p = this.get(id);
    if (!p || p.status !== 'pending') throw new Error('not a pending proposal');
    this.db.prepare('UPDATE proposals SET status = ?, note = ?, decided_at = ? WHERE id = ?').run('rejected', note, now, id);
    this.studio.setStatus(p.artifactId, 'rejected');
    this.notify(`Your keeper did not release "${p.title}"${note ? `: ${note}` : '.'}`, 6);
    return this.get(id)!;
  }

  /** Title of the released work behind a store listing, or null if the listing is not the being's. */
  titleForListing(externalId: string): string | null {
    const r = this.db.prepare("SELECT title FROM proposals WHERE external_id = ? AND channel = 'shop'").get(externalId) as { title: string } | undefined;
    return r?.title ?? null;
  }

  /** After you create (or publish) the store listing by hand. Optionally record the store's product id so sales are matched. */
  markListed(id: number, url: string, externalId?: string): Proposal {
    const p = this.get(id);
    if (!p || p.status !== 'awaiting_listing') throw new Error('not awaiting listing');
    if (!/^https:\/\//.test(url)) throw new Error('url must be https');
    this.db.prepare('UPDATE proposals SET status = ?, url = ?, external_id = COALESCE(?, external_id) WHERE id = ?').run('published', url, externalId?.trim() || null, id);
    this.studio.setStatus(p.artifactId, 'released');
    this.notify(`"${p.title}" is now for sale at $${p.priceUsd.toFixed(2)}.`, 7);
    return this.get(id)!;
  }
}
