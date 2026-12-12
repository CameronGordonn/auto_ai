import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../server/src/app';
import { ISLAND_FULL, TOO_MANY_HERE, retryDelay, waitingNote } from '../client/src/ui/retry';

// A page the island turns away (full, or too many windows from one network) used to sit on "Waking the island…" for
// good, asking again every 2 s.
describe('a page the island turns away', () => {
  it('says why, for the two ways the server turns a page away, and nothing new for any other close', () => {
    expect(waitingNote(ISLAND_FULL)).toMatch(/full/);
    expect(waitingNote(TOO_MANY_HERE)).toMatch(/windows/);
    expect(waitingNote(1006)).toBeNull(); // the connection dropped
    expect(waitingNote(1000)).toBeNull();
  });

  it('waits longer each time, up to half a minute, and never the same for every page', () => {
    const low = (a: number) => retryDelay(a, () => 0);
    const high = (a: number) => retryDelay(a, () => 1);
    expect([low(0), high(0)]).toEqual([1000, 2000]);
    expect([low(1), high(1)]).toEqual([2000, 4000]);
    expect(high(3)).toBe(16_000);
    expect([low(10), high(10)]).toEqual([15_000, 30_000]);
    expect(retryDelay(2, () => 0.5)).toBe(6000);
  });

  it('both pages use it, and start counting again once let in', () => {
    for (const file of ['client/src/main.ts', 'client/src/plain.ts']) {
      const src = readFileSync(file, 'utf8');
      expect(src).toContain('setTimeout(connect, retryDelay(attempts++))');
      expect(src).not.toContain('setTimeout(connect, 2000)');
      expect(src).toMatch(/m\.type === 'snapshot'\) \{\s*attempts = 0;/);
      expect(src).toContain('waitingNote(e.code)');
    }
  });
});

describe('the codes are the ones the server sends', () => {
  const apps: App[] = [];
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.stop();
  });

  it('a fifth window from one address is turned away with TOO_MANY_HERE', async () => {
    const a = createApp({ DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', ADMIN_TOKEN: 'a-long-enough-keeper-token' });
    apps.push(a);
    const port = await a.start(0);
    const { default: WS } = await import('ws');
    const open = () =>
      new Promise<{ ws: InstanceType<typeof WS>; closed: Promise<number> }>((resolve) => {
        const ws = new WS(`ws://127.0.0.1:${port}/ws`);
        const closed = new Promise<number>((done) => ws.on('close', (code) => done(code)));
        ws.once('open', () => resolve({ ws, closed }));
      });
    const first = await Promise.all([open(), open(), open(), open()]);
    const fifth = await open();
    expect(await fifth.closed).toBe(TOO_MANY_HERE);
    for (const c of first) c.ws.close();
    // ISLAND_FULL is the code ws.ts closes with when MAX_WS_CLIENTS are in.
    expect(readFileSync('server/src/net/ws.ts', 'utf8')).toContain(`ws.close(${ISLAND_FULL}, 'the world is full`);
  }, 15_000);
});
