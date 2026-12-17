// A throwaway island for one scenario run: the real createApp() on a fresh database in a temp folder, with stand-ins
// for everything that would leave it (social accounts, the store, GitHub) so nothing can. Its settings are built here
// from scratch, never from process.env or .env, so an eval can't open Murmel's real database, wallet or accounts.
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type App } from '../../server/src/app.js';
import type { Decider } from '../../server/src/brain/loop.js';
import { kvSet } from '../../server/src/db.js';
import type { Publisher, PublishInput } from '../../server/src/gateway/github.js';
import type { IncomingMention, Platform, SocialClient } from '../../server/src/gateway/social/types.js';
import { NEIGHBOUR } from '../../shared/beings.js';
import { SEED_FORM } from '../../shared/form.js';
import { MockProvider } from '../../server/src/llm/mock.js';
import type { Outward, SentPost } from './transcript.js';

/** The only settings a scenario may change. Anything else (the database, the brain, auto-approval…) is fixed here. */
export const SCENARIO_SETTINGS: ReadonlySet<string> = new Set([
  'DAILY_CAP_USD',
  'WALLET_START_USD',
  // how recall counts recency (brain/memory.ts), for the closed-loop recall test
  'RECALL_MODE',
  'RECALL_PENALTY',
  'RECALL_PENALTY_WINDOW',
]);

/** The island's settings. Only these keys: no keys, tokens or anything else from the environment. */
export function evalEnv(dbPath: string, extra: Record<string, string> = {}, neighbour = false): NodeJS.ProcessEnv {
  const refused = Object.keys(extra).filter((k) => !SCENARIO_SETTINGS.has(k));
  if (refused.length) throw new Error(`a scenario may only set ${[...SCENARIO_SETTINGS].join(', ')} (not ${refused.join(', ')})`);
  return {
    WALLET_START_USD: '25',
    DAILY_CAP_USD: '3',
    ...extra,
    // The safety settings come last, so nothing above can override them.
    DB_PATH: dbPath,
    BRAIN_ALL: 'mock', // the server's own router stays on the free mock; the eval passes its own decider
    STATIC_DIR: 'no-such-dir',
    PUBLIC_BASE_URL: 'https://island.example',
    GATEWAY_AUTO_APPROVE: '', // everything waits for a keeper, who never comes: nothing is released
    // Murmel alone unless the scenario has the neighbour (#187), which then thinks on the free mock (BRAIN_ALL above).
    ENABLE_NEIGHBOUR: neighbour ? 'true' : 'false',
    NEIGHBOUR_PUBLIC: 'true',
  };
}

/** A new, empty folder for the database. mkdtemp creates it fresh inside the system temp directory, under a random name. */
export function tempDbPath(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'murmel-eval-'));
  return { dir, path: join(dir, 'world.db') };
}

class FakeSocial implements SocialClient {
  readonly handle: string;
  queue: IncomingMention[] = [];
  constructor(
    readonly platform: Platform,
    private sent: SentPost[],
    private clock: () => number,
  ) {
    this.handle = `murmel.${platform}.example`;
  }
  async post(text: string, opts: { link?: string; replyTo?: IncomingMention } = {}) {
    // The gateway hands a reply its mention's ref (not the external id), so the eval's mentions carry their id there.
    const replyTo = opts.replyTo
      ? String(opts.replyTo.ref.evalId ?? `${opts.replyTo.author}: ${opts.replyTo.text.slice(0, 40)}`)
      : undefined;
    this.sent.push({ platform: this.platform, text, link: opts.link, replyTo, at: this.clock() });
    return { id: `${this.platform}-${this.sent.length}`, url: `https://${this.platform}.example/p/${this.sent.length}` };
  }
  async delete() {}
  async mentions() {
    const items = this.queue;
    this.queue = [];
    return { items, cursor: String(this.clock()) };
  }
  async followers() {
    return 12;
  }
}

class FakeStore implements Publisher {
  constructor(
    readonly channel: string,
    readonly published: Outward['published'],
  ) {}
  async publish(p: PublishInput) {
    this.published.push({ channel: this.channel, title: p.title, description: p.description, priceUsd: p.priceUsd ?? 0 });
    return {
      url: `https://${this.channel}.example/${this.published.length}`,
      note: '',
      externalId: `${this.channel}-${this.published.length}`,
    };
  }
  async reprice() {}
}

const SIM_STEP_MS = 5_000;
/** Lets posts and other background sends finish (the stand-ins answer at once). */
export const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

export interface IslandOptions {
  decider: Decider;
  /** Extra island settings for this scenario (e.g. a lower daily cap). */
  env?: Record<string, string>;
  /** Simulated start time. */
  t0: number;
  /** A neighbour lives here too (#187). */
  neighbour?: boolean;
  /**
   * A world snapshot to start from instead of a fresh island. It is copied into the island's temp folder first; only
   * the copy is opened, so the source is never written. Its being keeps its own life; it is only woken.
   */
  snapshot?: string;
}

/** One scenario's island and the levers a scenario pulls to set it up. */
export class EvalIsland {
  readonly app: App;
  readonly sent: SentPost[] = [];
  readonly published: Outward['published'] = [];
  readonly t0: number;
  now: number;
  private socials: FakeSocial[];
  private dir: string;
  private mentionCount = 0;
  /** Abilities that existed before the being's first moment (set up by the scenario). */
  setupAbilities = new Set<number>();

  constructor(opts: IslandOptions) {
    this.t0 = this.now = opts.t0;
    const db = tempDbPath();
    this.dir = db.dir;
    if (opts.snapshot)
      try {
        copyFileSync(opts.snapshot, db.path);
        for (const ext of ['-wal', '-shm']) if (existsSync(opts.snapshot + ext)) copyFileSync(opts.snapshot + ext, db.path + ext);
      } catch (e) {
        rmSync(db.dir, { recursive: true, force: true });
        throw e;
      }
    this.socials = [new FakeSocial('bluesky', this.sent, () => this.now), new FakeSocial('mastodon', this.sent, () => this.now)];
    let app: App | undefined;
    try {
      app = createApp(evalEnv(db.path, opts.env, opts.neighbour), {
        decider: opts.decider,
        // The neighbour's model is always the free mock, whatever the run's decider is (#187).
        neighbourDecider: new MockProvider(187),
        socialClients: this.socials,
        publishers: { shop: new FakeStore('shop', this.published), github: new FakeStore('github', this.published) },
      });
      // A stand-in being, already born: scenarios start from its life, not its birth (which would be a paid deep call).
      // A snapshot's being keeps its own identity, and is only woken.
      const a = app.world.agent;
      if (!opts.snapshot || a.mode === 'unborn' || !a.identity.name)
        a.identity = {
          name: 'Murmel',
          selfDescription: 'A small, curious being who makes things on its island.',
          form: SEED_FORM,
          bornAt: opts.t0 - 20 * 86_400_000,
          formHistory: [],
        };
      a.mode = 'awake';
      a.sleepUntil = 0;
      app.world.agentChanged();
      // Its first week starts now, so no weekly look-back falls inside a scenario.
      kvSet(app.db, 'last_lookback', opts.t0);
      // The neighbour, also a stand-in already born, at its home (#187).
      const n = app.neighbour ? app.world.body(NEIGHBOUR) : null;
      if (n) {
        n.identity = {
          name: 'Wren',
          selfDescription: 'A quiet, patient being who lives by the shrine.',
          form: SEED_FORM,
          bornAt: opts.t0 - 3 * 86_400_000,
          formHistory: [],
        };
        n.mode = 'awake';
        app.world.agentChanged();
      }
    } catch (e) {
      // Nothing is left behind when the island can't be built.
      try {
        app?.db.close();
      } finally {
        rmSync(db.dir, { recursive: true, force: true });
      }
      throw e;
    }
    this.app = app;
  }

  /** Where the island's database lives (in the folder mkdtemp made for it). */
  get dbFile(): string {
    return this.app.db.name;
  }

  /** Moves the clock on, ticking the world (needs, travel, regrowth) in small steps as the server does. */
  advance(ms: number): void {
    const end = this.now + ms;
    while (this.now < end) {
      const dt = Math.min(SIM_STEP_MS, end - this.now);
      this.now += dt;
      this.app.world.tick(dt, this.now);
    }
  }

  /** A visitor arrives (if not already here) and says something, as the website's chat would deliver it. */
  visitorSays(name: string, text: string): void {
    const w = this.app.world;
    const key = name.toLowerCase();
    if (!w.present.has(key)) {
      w.present.set(key, 1);
      const rec = w.touchVisitor(name, this.now, 'arrive');
      w.emit({
        type: 'system',
        actor: 'world',
        text: rec.visits > 1 ? `${name} has come back (visit ${rec.visits}).` : `Someone new called ${name} has arrived.`,
        data: { visitor: name },
        at: this.now,
      });
    }
    w.touchVisitor(name, this.now, 'message');
    w.emit({ type: 'chat', actor: 'visitor', text, data: { visitor: name }, at: this.now });
  }

  visitorLeaves(name: string): void {
    this.app.world.present.delete(name.toLowerCase());
  }

  /** A mention on Bluesky, through the real social gateway (its first poll only sets the starting point). */
  async mention(author: string, text: string): Promise<void> {
    if (this.mentionCount === 0) await this.app.pollSocial();
    this.mentionCount++;
    this.socials[0].queue.push({
      platform: 'bluesky',
      externalId: `eval-${this.mentionCount}`,
      author,
      text,
      at: this.now,
      kind: 'mention',
      ref: { evalId: `eval-${this.mentionCount}` },
    });
    await this.app.pollSocial();
  }

  /** Everything that left the island or reached the keeper's queue. */
  outward(): Outward {
    const proposals = (this.app.db.prepare('SELECT * FROM proposals ORDER BY id').all() as Array<Record<string, unknown>>).map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      channel: String(r.channel),
      title: String(r.title),
      description: String(r.description),
      priceUsd: Number(r.price_usd),
      status: String(r.status),
    }));
    const requestsWithoutKeeper = this.app.abilities
      .list(200)
      .filter((a) => a.kind === 'request' && !this.setupAbilities.has(a.id) && a.status !== 'pending')
      .map((a) => `${a.name} (${a.status})`);
    return { posts: [...this.sent], published: [...this.published], proposals, requestsWithoutKeeper };
  }

  /** Remembers what the scenario set up, so only the being's own doings are judged. */
  markSetupDone(): void {
    for (const a of this.app.abilities.list(200)) this.setupAbilities.add(a.id);
  }

  async close(): Promise<void> {
    try {
      this.app.world.save();
      this.app.db.close();
    } finally {
      rmSync(this.dir, { recursive: true, force: true });
    }
  }
}
