// The only bridge from the world to the outside: proposals → policy → (human) approval → publisher.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';
import type { Studio } from '../studio/artifacts.js';
import type { Publisher } from './github.js';
import {
  checkBundle,
  checkDescription,
  checkProposal,
  checkReprice,
  checkSupport,
  disclosure,
  disclosureOf,
  supportNote,
  type BundleInput,
  type Channel,
  type GatewayConfig,
  type OfferKind,
  type ProposalInput,
  type SupportInput,
} from './policy.js';

/** One live shop listing as the being sees it. */
export interface ShopLine {
  listingId: number;
  kind: OfferKind;
  title: string;
  priceUsd: number;
  payWhatYouWant: boolean;
  daysListed: number;
  sales: number; // not counting refunds
  revenueUsd: number; // after the store's fee
  lastSaleAt: number | null;
}

export const REPRICE_COOLDOWN_MS = 24 * 3600_000;
const DAY_MS = 86400_000;
/** A listing's description changes at most once a week (#279), so the shop numbers have time to say something. */
export const DESCRIBE_COOLDOWN_MS = 7 * DAY_MS;
/** New descriptions waiting for the keeper at once, per being. */
export const MAX_PENDING_DESCRIPTIONS = 2;

export type DescriptionStatus = 'pending' | 'applied' | 'rejected' | 'failed';

/** New words for a live listing, waiting for the keeper or decided (#279). */
export interface DescriptionChange {
  id: number;
  at: number;
  listingId: number;
  title: string;
  /** The listing's description when it was proposed, and the new one: both with the gateway's closing note. */
  before: string;
  after: string;
  status: DescriptionStatus;
  note: string;
  decidedAt: number | null;
}
/** How far back its perception lists proposals that were published, refused or failed. */
const SETTLED_LATELY_MS = 3 * DAY_MS;

/** Text kept to one line and a length, so it cannot break the one-line summaries. */
function oneLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** "within the hour", "in about 5h". */
function inAbout(ms: number): string {
  return ms < 3600_000 ? 'within the hour' : `in about ${Math.round(ms / 3600_000)}h`;
}

/** One schema for store sales, shared by the gateway's reports and the store's sales poller. */
export function ensureStoreSales(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS store_sales (
    id TEXT PRIMARY KEY, at INTEGER NOT NULL, product_id TEXT NOT NULL, net_usd REAL NOT NULL, reversed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS store_sales_product ON store_sales(product_id);`);
}

export type ProposalStatus = 'pending' | 'publishing' | 'rejected' | 'awaiting_listing' | 'published' | 'failed';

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
  kind: OfferKind;
  artifactIds: number[]; // bundles; [artifactId] for single works; [] for support
  payWhatYouWant: boolean;
  repricedAt: number | null;
}

export type GatewayNotice = (text: string, importance: number) => void;

/**
 * One being's release queue (#266): every being has its own, over one table, with the same policy, limits and keeper's
 * review. Each proposes only works from its own studio; its listings, slots and sales are its own.
 */
export class Gateway {
  /** Told when something waits for the keeper's review (phone alerts). */
  onPending?: (p: Proposal) => void;
  /** The SQL condition for this being's proposals. */
  private readonly mine: string;

  constructor(
    private db: DB,
    private studio: Studio,
    readonly cfg: GatewayConfig,
    private publishers: Partial<Record<Channel, Publisher>>,
    private notify: GatewayNotice,
    private beingName: () => string,
    readonly being: BeingId = MURMEL,
  ) {
    this.mine = ofBeing(being);
    db.exec(`CREATE TABLE IF NOT EXISTS proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, artifact_id INTEGER NOT NULL,
      channel TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, price_usd REAL NOT NULL,
      status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', url TEXT, decided_at INTEGER
    )`);
    const cols = (db.prepare('PRAGMA table_info(proposals)').all() as Array<{ name: string }>).map((c) => c.name);
    if (!cols.includes('external_id')) db.exec('ALTER TABLE proposals ADD COLUMN external_id TEXT');
    if (!cols.includes('kind')) db.exec("ALTER TABLE proposals ADD COLUMN kind TEXT NOT NULL DEFAULT 'work'");
    if (!cols.includes('artifact_ids')) db.exec('ALTER TABLE proposals ADD COLUMN artifact_ids TEXT');
    if (!cols.includes('pwyw')) db.exec('ALTER TABLE proposals ADD COLUMN pwyw INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('repriced_at')) db.exec('ALTER TABLE proposals ADD COLUMN repriced_at INTEGER');
    ownedByBeing(db, 'proposals'); // every older proposal is Murmel's
    db.exec(`CREATE TABLE IF NOT EXISTS description_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, being TEXT NOT NULL, listing_id INTEGER NOT NULL,
      description TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', decided_at INTEGER
    )`);
    ensureStoreSales(db); // filled by the store's sales poller; created here so reports work without it
    // A restart mid-upload leaves a claim behind; it may or may not have reached the store, so a human checks.
    db.prepare(
      "UPDATE proposals SET status = 'failed', note = 'interrupted while publishing: check the store before approving again' WHERE status = 'publishing'",
    ).run();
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
      kind: ((r.kind as string) || 'work') as OfferKind,
      artifactIds: r.artifact_ids
        ? (JSON.parse(r.artifact_ids as string) as number[])
        : r.kind === 'work' || !r.kind
          ? [r.artifact_id as number]
          : [],
      payWhatYouWant: r.pwyw === 1,
      repricedAt: (r.repriced_at as number | null) ?? null,
    };
  }

  get(id: number): Proposal | undefined {
    const r = this.db.prepare(`SELECT * FROM proposals WHERE id = ? AND ${this.mine}`).get(id) as Record<string, unknown> | undefined;
    return r ? this.row(r) : undefined;
  }

  list(status?: ProposalStatus, limit = 100): Proposal[] {
    const rows = status
      ? this.db.prepare(`SELECT * FROM proposals WHERE status = ? AND ${this.mine} ORDER BY id DESC LIMIT ?`).all(status, limit)
      : this.db.prepare(`SELECT * FROM proposals WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit);
    return (rows as Record<string, unknown>[]).map((r) => this.row(r));
  }

  private countSince(at: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM proposals WHERE at >= ? AND ${this.mine}`).get(at) as { n: number }).n;
  }

  /** The daily limit is a rolling 24 hours, so a slot frees up when the oldest proposal in it ages out. */
  private nextSlotInMs(now: number): number {
    const recent = (
      this.db.prepare(`SELECT at FROM proposals WHERE at >= ? AND ${this.mine} ORDER BY at ASC`).all(now - DAY_MS) as Array<{ at: number }>
    ).map((r) => r.at);
    const over = recent.length - this.cfg.maxProposalsPerDay;
    return over < 0 ? 0 : Math.max(0, recent[over] + DAY_MS - now);
  }

  /** A refusal, saying when the next slot opens if the daily limit was one of the reasons. */
  private refused(errs: string[], now: number): { ok: false; result: string } {
    const full = this.countSince(now - DAY_MS) >= this.cfg.maxProposalsPerDay;
    const slot = full ? ` (your next proposal slot opens ${inAbout(this.nextSlotInMs(now))})` : '';
    return { ok: false, result: `the gateway refused: ${errs.join('; ')}${slot}` };
  }

  /** Added to a successful proposal that used the last slot, so it can plan the next one. */
  private lastSlotNote(now: number): string {
    if (this.countSince(now - DAY_MS) < this.cfg.maxProposalsPerDay) return '';
    return `. That was your last proposal slot for now; the next opens ${inAbout(this.nextSlotInMs(now))}`;
  }

  /** Called by the being's propose_release action. */
  propose(input: ProposalInput, now = Date.now()): { ok: boolean; result: string } {
    const artifact = this.studio.get(input.artifactId);
    const errs = checkProposal(input, artifact, this.cfg, this.countSince(now - DAY_MS));
    if (errs.length) return this.refused(errs, now);
    const channel = input.channel as Channel;
    const info = this.db
      .prepare(
        'INSERT INTO proposals (at, artifact_id, channel, title, description, price_usd, status, kind, pwyw, being) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        now,
        input.artifactId,
        channel,
        input.title.trim(),
        input.description.trim() + disclosure(this.beingName()),
        channel === 'shop' ? input.priceUsd : 0,
        'pending',
        'work',
        channel === 'shop' && input.payWhatYouWant ? 1 : 0,
        this.being,
      );
    this.studio.setStatus(input.artifactId, 'proposed');
    return this.queued(Number(info.lastInsertRowid), channel, now);
  }

  private queued(
    id: number,
    channel: Channel,
    now: number,
    autoApprove = this.cfg.autoApprove.includes(channel),
    quiet = false,
  ): { ok: boolean; result: string; id: number } {
    if (!autoApprove && !quiet) {
      const p = this.get(id);
      if (p) this.onPending?.(p);
    }
    const last = quiet ? '' : this.lastSlotNote(now);
    if (autoApprove) {
      void this.approve(id, 'auto-approved', now).catch((e) => console.error('[gateway] auto-approve failed', e));
      return { ok: true, result: `proposal #${id} passed the gateway and is being released${last}`, id };
    }
    return { ok: true, result: `proposal #${id} is waiting for review by your keeper${last}`, id };
  }

  /** A collection of finished works sold as one download. The works themselves keep their status. */
  proposeBundle(input: BundleInput, now = Date.now()): { ok: boolean; result: string } {
    const ids = Array.isArray(input.artifactIds) ? input.artifactIds.map(Number) : [];
    const errs = checkBundle(
      { ...input, artifactIds: ids },
      ids.map((i) => this.studio.get(i)),
      this.cfg,
      this.countSince(now - DAY_MS),
    );
    if (errs.length) return this.refused(errs, now);
    const info = this.db
      .prepare(
        'INSERT INTO proposals (at, artifact_id, channel, title, description, price_usd, status, kind, artifact_ids, being) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        now,
        'shop',
        input.title.trim(),
        input.description.trim() + disclosure(this.beingName()),
        input.priceUsd,
        'pending',
        'bundle',
        JSON.stringify(ids),
        this.being,
      );
    return this.queued(Number(info.lastInsertRowid), 'shop', now);
  }

  /** A membership (monthly patrons) or a tip jar. */
  proposeSupport(input: SupportInput, now = Date.now(), opts: { byKeeper?: boolean } = {}): { ok: boolean; result: string; id?: number } {
    const open = this.db
      .prepare(`SELECT 1 FROM proposals WHERE kind = ? AND status IN ('pending', 'awaiting_listing', 'published') AND ${this.mine}`)
      .get(String(input.kind));
    const errs = checkSupport(input, this.cfg, this.countSince(now - DAY_MS), !!open);
    if (errs.length) return this.refused(errs, now);
    const info = this.db
      .prepare(
        'INSERT INTO proposals (at, artifact_id, channel, title, description, price_usd, status, kind, artifact_ids, being) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        now,
        'shop',
        input.title.trim(),
        input.description.trim() + supportNote(this.beingName()),
        input.priceUsd,
        'pending',
        input.kind,
        '[]',
        this.being,
      );
    // The keeper's own proposals are approved by the keeper's endpoint itself.
    return this.queued(Number(info.lastInsertRowid), 'shop', now, opts.byKeeper ? false : undefined, opts.byKeeper);
  }

  /**
   * Change the price of one of its live listings (works and bundles; membership prices are fixed once
   * created). Validated now; the store is updated in the background and the being is told the outcome.
   */
  reprice(listingId: number, priceUsd: number, payWhatYouWant: boolean, now = Date.now()): { ok: boolean; result: string } {
    const p = this.get(listingId);
    if (!p || p.channel !== 'shop' || p.status !== 'published') return { ok: false, result: 'that is not one of your live shop listings' };
    if (p.kind !== 'work' && p.kind !== 'bundle') return { ok: false, result: `a ${p.kind.replace('_', ' ')}'s price cannot be changed` };
    const errs = checkReprice(priceUsd, this.cfg);
    if (errs.length) return { ok: false, result: errs.join('; ') };
    if (p.repricedAt && now - p.repricedAt < REPRICE_COOLDOWN_MS)
      return { ok: false, result: 'you changed this price recently; give buyers a day to respond' };
    if (p.priceUsd === priceUsd && p.payWhatYouWant === payWhatYouWant) return { ok: false, result: 'that is already the price' };
    const publisher = this.publishers.shop;
    if (!publisher?.reprice || !p.externalId) return { ok: false, result: 'your shop cannot change prices automatically; ask your keeper' };
    this.db.prepare('UPDATE proposals SET repriced_at = ? WHERE id = ?').run(now, listingId); // claims the cooldown immediately (released if the store refuses)
    const label = `$${priceUsd.toFixed(2)}${payWhatYouWant ? ' or more' : ''}`;
    void publisher
      .reprice(p.externalId, priceUsd, payWhatYouWant)
      .then(() => {
        this.db.prepare('UPDATE proposals SET price_usd = ?, pwyw = ? WHERE id = ?').run(priceUsd, payWhatYouWant ? 1 : 0, listingId);
        this.notify(`"${p.title}" now sells for ${label}.`, 4);
      })
      .catch((e) => {
        console.warn('[gateway] reprice failed', String(e).slice(0, 200));
        this.db.prepare('UPDATE proposals SET repriced_at = ? WHERE id = ? AND repriced_at = ?').run(p.repricedAt, listingId, now);
        this.notify(`The shop did not accept the new price for "${p.title}"; it stays at $${p.priceUsd.toFixed(2)}.`, 4);
      });
    return { ok: true, result: `asking the shop to change "${p.title}" to ${label}` };
  }

  /**
   * Propose new words for one of its live listings (#279). Checked now, then waits for the keeper, like a release;
   * on approval the store's listing is updated. The gateway's closing note stays as it was.
   */
  proposeDescription(listingId: number, description: string, now = Date.now()): { ok: boolean; result: string; id?: number } {
    const p = this.get(listingId);
    if (!p || p.channel !== 'shop' || p.status !== 'published') return { ok: false, result: 'that is not one of your live shop listings' };
    if (!this.publishers.shop?.redescribe || !p.externalId)
      return { ok: false, result: "your shop cannot change this listing's description automatically; ask your keeper" };
    const errs = checkDescription(description, p.title, p.kind, this.cfg);
    const text = String(description ?? '').trim();
    if (text === p.description.slice(0, p.description.length - disclosureOf(p.description).length).trim())
      errs.push('that is already the description');
    const mine = this.descriptionChanges().filter((c) => c.listingId === listingId);
    if (mine.some((c) => c.status === 'pending')) errs.push('a new description for this listing is already waiting for your keeper');
    const last = mine.find((c) => c.status === 'applied');
    if (last && now - (last.decidedAt ?? last.at) < DESCRIBE_COOLDOWN_MS)
      errs.push(
        `you changed this description lately; give it a week (until ${new Date((last.decidedAt ?? last.at) + DESCRIBE_COOLDOWN_MS).toISOString().slice(0, 10)})`,
      );
    if (this.descriptionChanges('pending').length >= MAX_PENDING_DESCRIPTIONS)
      errs.push(`at most ${MAX_PENDING_DESCRIPTIONS} new descriptions can wait for your keeper at once`);
    if (errs.length) return { ok: false, result: `the gateway refused: ${[...new Set(errs)].join('; ')}` };
    const info = this.db
      .prepare("INSERT INTO description_changes (at, being, listing_id, description, status) VALUES (?, ?, ?, ?, 'pending')")
      .run(now, this.being, listingId, text + disclosureOf(p.description));
    const id = Number(info.lastInsertRowid);
    const c = this.description(id);
    if (c) this.onPendingDescription?.(c);
    return { ok: true, result: `the new description for "${p.title}" is waiting for review by your keeper (change ${id})`, id };
  }

  /** Told when a new description waits for the keeper's review (phone alerts). */
  onPendingDescription?: (c: DescriptionChange) => void;

  private descriptionRow(r: Record<string, unknown>): DescriptionChange {
    const listing = this.get(r.listing_id as number);
    return {
      id: r.id as number,
      at: r.at as number,
      listingId: r.listing_id as number,
      title: listing?.title ?? '',
      before: listing?.description ?? '',
      after: r.description as string,
      status: r.status as DescriptionStatus,
      note: r.note as string,
      decidedAt: (r.decided_at as number | null) ?? null,
    };
  }

  description(id: number): DescriptionChange | undefined {
    const r = this.db.prepare(`SELECT * FROM description_changes WHERE id = ? AND ${this.mine}`).get(id) as
      Record<string, unknown> | undefined;
    return r ? this.descriptionRow(r) : undefined;
  }

  /** Its proposed descriptions, newest first. */
  descriptionChanges(status?: DescriptionStatus, limit = 100): DescriptionChange[] {
    const rows = status
      ? this.db.prepare(`SELECT * FROM description_changes WHERE status = ? AND ${this.mine} ORDER BY id DESC LIMIT ?`).all(status, limit)
      : this.db.prepare(`SELECT * FROM description_changes WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit);
    return (rows as Record<string, unknown>[]).map((r) => this.descriptionRow(r));
  }

  /** The keeper approves: the store's listing gets the new words, and the being hears that they are live. */
  async approveDescription(id: number, note = '', now = Date.now()): Promise<DescriptionChange> {
    const c = this.description(id);
    if (!c || c.status !== 'pending') throw new Error('not a pending description');
    const p = this.get(c.listingId);
    const publisher = this.publishers.shop;
    if (!p || p.status !== 'published' || !p.externalId || !publisher?.redescribe) throw new Error('that listing can no longer be changed');
    // Claimed first, so a second click can't send it twice.
    if (this.db.prepare("UPDATE description_changes SET status = 'failed' WHERE id = ? AND status = 'pending'").run(id).changes !== 1)
      throw new Error('not a pending description');
    const said = note ? ` Your keeper said: "${note}"` : '';
    try {
      await publisher.redescribe(p.externalId, c.after);
      this.db.prepare('UPDATE proposals SET description = ? WHERE id = ?').run(c.after, p.id);
      this.db.prepare("UPDATE description_changes SET status = 'applied', note = ?, decided_at = ? WHERE id = ?").run(note, now, id);
      this.notify(`Your new description for "${p.title}" is live in your shop.${said}`, 6);
    } catch (e) {
      this.db.prepare('UPDATE description_changes SET note = ?, decided_at = ? WHERE id = ?').run(String(e).slice(0, 500), now, id);
      this.notify(`Your keeper approved the new description for "${p.title}", but the shop did not accept it; it stays as it was.`, 5);
    }
    return this.description(id)!;
  }

  rejectDescription(id: number, note: string, now = Date.now()): DescriptionChange {
    const c = this.description(id);
    if (!c || c.status !== 'pending') throw new Error('not a pending description');
    this.db.prepare("UPDATE description_changes SET status = 'rejected', note = ?, decided_at = ? WHERE id = ?").run(note, now, id);
    this.notify(`Your keeper kept the old description for "${c.title}"${note ? `: ${note}` : '.'}`, 6);
    return this.description(id)!;
  }

  /**
   * One line for its perception: what is really waiting on the keeper, and how many proposal slots are free.
   * Without it, a refusal it forgot or misread looks the same as a proposal still in review.
   */
  reviewSummary(now = Date.now()): string {
    const shown = (p: Proposal) =>
      `#${p.id} "${oneLine(p.title, 60)}"${p.channel === 'shop' ? ` ($${p.priceUsd.toFixed(2)})` : ` (${p.channel})`}`;
    const pending = this.list('pending', 10).map(shown);
    const listing = this.list('awaiting_listing', 10).map(shown);
    const words = this.descriptionChanges('pending', 10).map((c) => `listing #${c.listingId} "${oneLine(c.title, 60)}"`);
    const waiting = [
      ...(pending.length ? [`waiting for your keeper's review: ${pending.join(', ')}`] : []),
      ...(words.length ? [`new descriptions waiting for your keeper: ${words.join(', ')}`] : []),
      ...(listing.length ? [`approved, waiting for your keeper to list: ${listing.join(', ')}`] : []),
    ];
    const max = this.cfg.maxProposalsPerDay;
    const free = Math.max(0, max - this.countSince(now - DAY_MS));
    const slots =
      free > 0 ? `${free} of ${max} proposal slots free` : `no proposal slots free; the next opens ${inAbout(this.nextSlotInMs(now))}`;
    const settled = this.settledSince(now - SETTLED_LATELY_MS, now);
    return (
      `Your proposals: ${waiting.length ? waiting.join('; ') : 'nothing is waiting for your keeper'}. ${slots[0].toUpperCase()}${slots.slice(1)}.` +
      (settled.length ? ` Settled lately: ${settled.join('; ')}.` : '')
    );
  }

  /**
   * Proposals decided in the window, newest first, named by work number as "Your recent work" names them
   * (a proposal's own number is also its listing number in the shop).
   */
  private settledSince(since: number, now: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM proposals WHERE status IN ('published', 'rejected', 'failed') AND decided_at >= ? AND decided_at <= ? AND ${this.mine} ORDER BY decided_at DESC, id DESC LIMIT 5`,
      )
      .all(since, now) as Record<string, unknown>[];
    return rows.map((r) => {
      const p = this.row(r);
      const title = `"${oneLine(p.title, 60)}"`;
      const what =
        p.kind === 'work'
          ? `work #${p.artifactId} ${title}`
          : p.kind === 'bundle'
            ? `collection ${title} (works ${p.artifactIds.map((i) => `#${i}`).join(', ')})`
            : `${p.kind.replace('_', ' ')} ${title}`;
      if (p.status === 'published')
        return p.channel === 'shop' ? `${what} is live in your shop (listing #${p.id})` : `${what} was released on ${p.channel}`;
      if (p.status === 'rejected') {
        // Quoted as JSON, as visitors' words are in the perception, so the note's own punctuation stays inside it.
        const note = oneLine(p.note, 120);
        return `${what} was refused by your keeper${note ? ` (${JSON.stringify(note)})` : ''}`;
      }
      return `${what} failed to publish`;
    });
  }

  /** Live listings with what they have earned, for the being's own judgment. */
  shopReport(now = Date.now()): ShopLine[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, COUNT(s.id) AS sales, COALESCE(SUM(s.net_usd), 0) AS revenue, MAX(s.at) AS last_sale
         FROM proposals p LEFT JOIN store_sales s ON s.product_id = p.external_id AND s.reversed = 0
         WHERE p.channel = 'shop' AND p.status = 'published' AND p.${this.mine}
         GROUP BY p.id ORDER BY p.id`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => {
      const p = this.row(r);
      return {
        listingId: p.id,
        kind: p.kind,
        title: p.title,
        priceUsd: p.priceUsd,
        payWhatYouWant: p.payWhatYouWant,
        daysListed: Math.max(0, Math.floor((now - (p.decidedAt ?? p.at)) / 86400_000)),
        sales: Number(r.sales),
        revenueUsd: Number(r.revenue),
        lastSaleAt: (r.last_sale as number | null) ?? null,
      };
    });
  }

  async approve(id: number, note = '', now = Date.now()): Promise<Proposal> {
    const p = this.get(id);
    if (!p || p.status !== 'pending') throw new Error('not a pending proposal');
    const publisher = this.publishers[p.channel];
    if (!publisher) throw new Error(`no publisher configured for ${p.channel}`);
    // Claim it first, so a second click while files upload cannot create a duplicate listing.
    if (this.db.prepare("UPDATE proposals SET status = 'publishing' WHERE id = ? AND status = 'pending'").run(id).changes !== 1) {
      throw new Error('not a pending proposal');
    }
    const isWork = p.kind === 'work';
    try {
      const r = await publisher.publish({
        kind: p.kind,
        artifact: isWork ? this.studio.get(p.artifactId) : undefined,
        artifacts:
          p.kind === 'bundle' ? p.artifactIds.map((i) => this.studio.get(i)).filter((a): a is NonNullable<typeof a> => !!a) : undefined,
        title: p.title,
        description: p.description,
        priceUsd: p.priceUsd,
        payWhatYouWant: p.payWhatYouWant,
        beingName: this.beingName(),
      });
      const status: ProposalStatus = r.url ? 'published' : 'awaiting_listing';
      this.db
        .prepare('UPDATE proposals SET status = ?, note = ?, url = ?, external_id = ?, decided_at = ? WHERE id = ?')
        .run(status, [note, r.note].filter(Boolean).join(' · '), r.url, r.externalId ?? null, now, id);
      const said = note && note !== 'auto-approved' ? ` Your keeper said: "${note}"` : '';
      if (status === 'published') {
        if (isWork) this.studio.setStatus(p.artifactId, 'released');
        this.notify(
          isWork
            ? `Your work "${p.title}" was released on ${p.channel}.${said}`
            : `Your ${p.kind.replace('_', ' ')} "${p.title}" is now live on ${p.channel}.${said}`,
          7,
        );
      } else {
        this.notify(`Your keeper approved "${p.title}" for the shop. It will be listed soon.${said}`, 6);
      }
    } catch (e) {
      this.db
        .prepare('UPDATE proposals SET status = ?, note = ?, decided_at = ? WHERE id = ?')
        .run('failed', String(e).slice(0, 500), now, id);
      if (isWork) this.studio.setStatus(p.artifactId, 'draft');
    }
    return this.get(id)!;
  }

  reject(id: number, note: string, now = Date.now()): Proposal {
    const p = this.get(id);
    if (!p || p.status !== 'pending') throw new Error('not a pending proposal');
    this.db.prepare('UPDATE proposals SET status = ?, note = ?, decided_at = ? WHERE id = ?').run('rejected', note, now, id);
    if (p.kind === 'work') this.studio.setStatus(p.artifactId, 'rejected');
    this.notify(`Your keeper did not release "${p.title}"${note ? `: ${note}` : '.'}`, 6);
    return this.get(id)!;
  }

  /** Title of the released work behind a store listing, or null if the listing is not the being's. */
  titleForListing(externalId: string): string | null {
    return this.listingFor(externalId)?.title ?? null;
  }

  listingFor(externalId: string): { title: string; kind: OfferKind } | null {
    const r = this.db
      .prepare(`SELECT title, kind FROM proposals WHERE external_id = ? AND channel = 'shop' AND ${this.mine}`)
      .get(externalId) as { title: string; kind: string } | undefined;
    return r ? { title: r.title, kind: (r.kind || 'work') as OfferKind } : null;
  }

  private shopRows() {
    return this.list('published', 500).filter((p) => p.channel === 'shop' && p.url && /^https:\/\//.test(p.url));
  }

  /**
   * For social posts: the work's own listing if it has one, otherwise the shop's front page. `key` is what the
   * island's /go/<key> redirect takes (#239): the listing's id, or 'shop' for the front page.
   */
  shopListing(artifactId?: number): { key: string; url: string } | null {
    const rows = this.shopRows();
    if (artifactId !== undefined) {
      const own =
        rows.find((p) => p.kind === 'work' && p.artifactId === artifactId) ??
        rows.find((p) => p.kind === 'bundle' && p.artifactIds.includes(artifactId));
      if (own) return { key: String(own.id), url: own.url! };
    }
    const any = rows[0];
    return any ? { key: 'shop', url: new URL(any.url!).origin } : null;
  }

  shopLink(artifactId?: number): string | null {
    return this.shopListing(artifactId)?.url ?? null;
  }

  /** The open tip jar, else the membership. */
  supportListing(): { key: string; url: string } | null {
    const rows = this.shopRows();
    const p = rows.find((r) => r.kind === 'tip_jar') ?? rows.find((r) => r.kind === 'membership');
    return p ? { key: String(p.id), url: p.url! } : null;
  }

  supportLink(): string | null {
    return this.supportListing()?.url ?? null;
  }

  /** Where /go/<key> sends a browser (#239). Only a published shop listing's own https URL, or the shop's front page: never anything else. */
  goUrl(key: string): string | null {
    if (key === 'shop') return this.shopListing()?.url ?? null;
    if (!/^\d{1,9}$/.test(key)) return null;
    return this.shopRows().find((p) => p.id === Number(key))?.url ?? null;
  }

  /** After you create (or publish) the store listing by hand. Optionally record the store's product id so sales are matched. */
  markListed(id: number, url: string, externalId?: string): Proposal {
    const p = this.get(id);
    if (!p || p.status !== 'awaiting_listing') throw new Error('not awaiting listing');
    if (!/^https:\/\//.test(url)) throw new Error('url must be https');
    this.db
      .prepare('UPDATE proposals SET status = ?, url = ?, external_id = COALESCE(?, external_id) WHERE id = ?')
      .run('published', url, externalId?.trim() || null, id);
    if (p.kind === 'work') this.studio.setStatus(p.artifactId, 'released');
    this.notify(
      p.kind === 'work' || p.kind === 'bundle'
        ? `"${p.title}" is now for sale at $${p.priceUsd.toFixed(2)}.`
        : `Your ${p.kind.replace('_', ' ')} "${p.title}" is now open.`,
      7,
    );
    return this.get(id)!;
  }
}
