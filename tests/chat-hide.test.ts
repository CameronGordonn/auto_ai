import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from '../server/src/app';
import { openDb } from '../server/src/db';
import { World } from '../server/src/world/world';

// A visitor's chat line is seen by every visitor; on a busy day the keeper can take a troll's line off the stream.

const NOW = 1_800_000_000_000;

function island() {
  const world = new World(openDb(':memory:'), NOW);
  const said = (text: string, visitor = 'a visitor') => world.emit({ type: 'chat', actor: 'visitor', text, data: { visitor }, at: NOW });
  const told: unknown[] = [];
  world.on((m) => {
    if (m.kind === 'hidden') told.push(m);
  });
  return { world, said, told };
}

const texts = (w: World, all = false) => w.snapshot(NOW, all).recentEvents.map((e) => e.text);

describe('hiding a visitor chat line', () => {
  it('takes it out of the backlog every visitor gets, and tells open pages', () => {
    const { world, said, told } = island();
    said('hello island');
    const bad = said('something vile', 'troll');
    expect(world.hideChat(bad.id, true, NOW)).toBe(true);
    expect(texts(world)).toContain('hello island');
    expect(texts(world)).not.toContain('something vile');
    expect(told).toEqual([{ kind: 'hidden', id: bad.id }]);
  });

  it('can be put back, and hiding twice changes nothing', () => {
    const { world, said } = island();
    const line = said('a misread joke');
    world.hideChat(line.id, true, NOW);
    world.hideChat(line.id, true, NOW);
    expect(texts(world)).not.toContain('a misread joke');
    expect(world.hideChat(line.id, false)).toBe(true);
    expect(texts(world)).toContain('a misread joke');
  });

  it("only hides visitors' chat lines: never the being's own doings or words", () => {
    const { world } = island();
    const own = world.emit({ type: 'said', actor: 'agent', text: 'I am here', at: NOW });
    const sys = world.emit({ type: 'system', actor: 'world', text: 'Rain begins.', at: NOW });
    expect(world.hideChat(own.id, true)).toBe(false);
    expect(world.hideChat(sys.id, true)).toBe(false);
    expect(world.hideChat(99_999, true)).toBe(false);
    expect(texts(world)).toEqual(expect.arrayContaining(['I am here', 'Rain begins.']));
  });

  it('lists the recent lines for the desk, newest first, with who said it and whether it is hidden', () => {
    const { world, said } = island();
    said('first', 'Ana');
    const second = said('second');
    world.hideChat(second.id, true);
    expect(world.visitorChats().map(({ visitor, text, hidden }) => ({ visitor, text, hidden }))).toEqual([
      { visitor: 'a visitor', text: 'second', hidden: true },
      { visitor: 'Ana', text: 'first', hidden: false },
    ]);
  });
});

describe('the keeper hiding a line, end to end', () => {
  const TOKEN = 'a-long-enough-keeper-token';
  let app: App;
  let port = 0;
  beforeAll(async () => {
    app = createApp({ DB_PATH: ':memory:', ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    port = await app.start(0);
  });
  afterAll(() => app.stop());

  type Got = { type: string; id?: number; event?: { id: number; type: string; text: string } };
  /** A visitor's page: what it got after its snapshot, and the backlog the snapshot held. */
  const visitor = () =>
    new Promise<{ ws: WebSocket; got: Got[]; backlog: string[] }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?keeper=1`);
      const got: Got[] = [];
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'snapshot') resolve({ ws, got, backlog: m.snapshot.recentEvents.map((e: { text: string }) => e.text) });
        else got.push(m);
      });
      ws.once('error', reject);
    });
  const admin = (path: string, body?: object) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  it('the line leaves open pages and the next visitor never sees it; the desk still lists it', async () => {
    const watcher = await visitor();
    const troll = await visitor();
    troll.ws.send(JSON.stringify({ type: 'chat', text: 'buy cheap pills now' }));
    await new Promise((r) => setTimeout(r, 150));
    const line = watcher.got.find((m) => m.type === 'event' && m.event?.type === 'chat')?.event;
    expect(line?.text).toBe('buy cheap pills now');

    const res = await admin('/api/admin/chats/hide', { id: line!.id });
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect(watcher.got).toContainEqual({ type: 'hidden', id: line!.id });

    const late = await visitor();
    expect(late.backlog).not.toContain('buy cheap pills now');
    const desk = (await (await admin('/api/admin/chats')).json()) as { chats: { id: number; hidden: boolean }[] };
    expect(desk.chats.find((c) => c.id === line!.id)?.hidden).toBe(true);

    // Not a chat line: refused.
    expect((await admin('/api/admin/chats/hide', { id: 'x' })).status).toBe(400);
    for (const v of [watcher, troll, late]) v.ws.close();
  }, 15_000);
});
