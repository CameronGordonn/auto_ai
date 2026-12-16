// The keeper's desk routes (routes/admin.ts) that only had their token check tested: what each accepts, refuses and does.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { recentEvents } from '../server/src/db';
import type { IncomingMention, Platform, SocialClient } from '../server/src/gateway/social/types';

const TOKEN = 'a-long-enough-keeper-token';

class Account implements SocialClient {
  inbox: IncomingMention[] = [];
  constructor(
    readonly platform: Platform,
    readonly handle: string,
  ) {}
  async post() {
    return { id: 'p1', url: 'https://bsky.example/p1' };
  }
  async delete() {}
  async mentions(since: string | null) {
    return { items: since === null ? [] : this.inbox, cursor: 'c' };
  }
  async followers() {
    return 3;
  }
}

let app: App;
let base = '';
const account = new Account('bluesky', 'murmel.bsky.social');
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

beforeAll(async () => {
  app = createApp({ DB_PATH: ':memory:', ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' }, { socialClients: [account] });
  for (const [id, name] of [
    [MURMEL, 'Murmel'],
    [NEIGHBOUR, 'Ilo'],
  ] as const) {
    const b = app.world.body(id);
    b.identity = { ...b.identity, name, bornAt: 1 };
    b.mode = 'awake';
  }
  base = `http://127.0.0.1:${await app.start(0)}`;
});
afterAll(() => app.stop());

describe('topping up a wallet', () => {
  it('takes amounts above 0 up to 500 only', async () => {
    for (const amount of [0, -5, 501, 'lots']) expect((await call('POST', '/api/admin/credit', { amount })).status).toBe(400);
  });

  it("is support unless it is Murmel's income; another being's top-up is always support", async () => {
    const before = app.ledger.status();
    const r = await call('POST', '/api/admin/credit', { amount: 3, kind: 'income', note: 'a commission' });
    expect(r.status).toBe(200);
    expect(app.ledger.status().incomeLast7d).toBeCloseTo(before.incomeLast7d + 3);
    expect(recentEvents(app.db, 5).at(-1)?.text).toBe('Murmel received $3.00 (a commission).');

    const ilo = app.neighbour!.ledger;
    const was = ilo.balance();
    expect((await call('POST', '/api/admin/credit?being=neighbour', { amount: 2, kind: 'income' })).status).toBe(200);
    expect(ilo.balance()).toBeCloseTo(was + 2);
    expect(ilo.status().incomeLast7d).toBe(0);
    expect(recentEvents(app.db, 5).at(-1)?.text).toBe("Ilo's keeper topped up its wallet with $2.00 (your keeper's monthly support).");
  });
});

describe('speaking to Murmel', () => {
  it('needs words, and wakes it only when asked and asleep', async () => {
    expect((await call('POST', '/api/admin/tell', { text: ' ' })).status).toBe(400);
    expect((await call('POST', '/api/admin/tell', { text: 'Good work today.' })).body).toMatchObject({ delivered: true, woke: false });
    app.world.agent.mode = 'sleeping';
    app.world.agent.sleepUntil = Date.now() + 3600_000;
    expect((await call('POST', '/api/admin/tell', { text: 'Wake up, a buyer wrote.', wake: true })).body).toMatchObject({ woke: true });
    expect(app.world.agent.sleepUntil).toBe(0);
    app.world.agent.mode = 'awake';
  });
});

describe("visitors' chat lines", () => {
  it('hides and restores only a real visitor line', async () => {
    const line = app.world.emit({ type: 'chat', actor: 'visitor', text: 'rude words', data: { visitor: 'troll' } });
    const own = app.world.emit({ type: 'chat', actor: 'agent', text: 'hello' });
    expect((await call('POST', '/api/admin/chats/hide', { id: 'x' })).status).toBe(400);
    expect((await call('POST', '/api/admin/chats/hide', { id: own.id })).status).toBe(404);
    expect((await call('POST', '/api/admin/chats/hide', { id: line.id })).body).toEqual({ id: line.id, hidden: true });
    expect(app.world.visitorChats().find((c) => c.id === line.id)?.hidden).toBe(true);
    expect((await call('POST', '/api/admin/chats/hide', { id: line.id, hidden: false })).body).toEqual({ id: line.id, hidden: false });
    expect((await call('GET', '/api/admin/chats')).body.chats).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: line.id, visitor: 'troll', hidden: false })]),
    );
  });
});

describe('social accounts', () => {
  it('pauses and resumes posting, and refuses a being without accounts', async () => {
    expect((await call('POST', '/api/admin/social/pause', { paused: true })).body).toMatchObject({ paused: true });
    expect(app.social.paused).toBe(true);
    expect((await call('POST', '/api/admin/social/pause', { paused: false })).body).toMatchObject({ paused: false });
    expect((await call('POST', '/api/admin/social/pause', { being: NEIGHBOUR, paused: true })).status).toBe(404);
    const status = (await call('GET', '/api/admin/social')).body;
    expect(status).toMatchObject({ paused: false, accounts: [{ platform: 'bluesky', handle: 'murmel.bsky.social' }], others: [] });
  });

  it('mutes and unmutes a handle, and lists mentions with it', async () => {
    expect((await call('POST', '/api/admin/social/mute', { handle: '@Pest.bsky.social' })).body).toEqual({ muted: ['pest.bsky.social'] });
    expect((await call('POST', '/api/admin/social/mute', { handle: '' })).status).toBe(400);
    await app.social.poll();
    account.inbox = [
      { platform: 'bluesky', externalId: 'at://1', author: 'pest.bsky.social', text: 'buy followers', at: 5, kind: 'mention', ref: {} },
    ];
    await app.social.poll();
    const r = (await call('GET', '/api/admin/social/mentions')).body;
    expect(r.muted).toEqual(['pest.bsky.social']);
    expect(r.mentions).toEqual([expect.objectContaining({ author: 'pest.bsky.social', held: 'muted' })]);
    expect((await call('POST', '/api/admin/social/mute', { handle: 'pest.bsky.social', muted: false })).body).toEqual({ muted: [] });
  });
});

describe('phone alerts', () => {
  it('say they are off, and a test sends nothing, without a topic', async () => {
    expect((await call('GET', '/api/admin/alerts')).body).toEqual({ enabled: false });
    expect((await call('POST', '/api/admin/alerts/test')).body).toMatchObject({ enabled: false });
  });
});

describe('shop listings', () => {
  it('adds pictures only to a shop listing with a store id', async () => {
    expect(await call('POST', '/api/admin/proposals/999/images')).toEqual({
      status: 400,
      body: { error: 'not a shop listing with a store id' },
    });
  });
});
