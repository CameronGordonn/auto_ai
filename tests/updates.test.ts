import { describe, expect, it } from 'vitest';
import { applyMoves } from '../client/src/beings';
import { AgentUpdates, KEYFRAME_MS, moveOf } from '../server/src/net/updates';
import type { BeingBody } from '../shared/types';

const body = (id: string, over: Partial<BeingBody> = {}): BeingBody =>
  ({
    id,
    identity: { name: id, selfDescription: 'a long description of itself '.repeat(10), form: null } as unknown as BeingBody['identity'],
    mode: 'awake',
    locationId: 'burrow',
    position: [1.23456, 0.5, -7.891011],
    heading: 0.123456,
    travel: null,
    needs: { energy: 0.81234, satiety: 0.5, mood: 0.1 },
    goal: 'make something',
    sleepUntil: 0,
    thinkingMode: 'quick',
    lastSaid: null,
    ...over,
  }) as BeingBody;

// Sending both whole beings on every step cost each visitor about 1.2 MB a minute (measured on the live site).
describe('what goes out when the beings change', () => {
  it('sends the whole of them first, then only how they moved', () => {
    const u = new AgentUpdates();
    const a = [body('murmel'), body('ilo')];
    expect(u.next(a, 0)).toBe('full');
    const moved = [
      body('murmel', { position: [2, 0.5, -7], heading: 1 }),
      body('ilo', { needs: { energy: 0.7, satiety: 0.5, mood: 0.1 } }),
    ];
    const update = u.next(moved, 200);
    expect(update).not.toBe('full');
    expect(update).toEqual(moved.map(moveOf));
    // A small fraction of the whole: an update is about a tenth of a kilobyte a being, not a few kilobytes.
    expect(JSON.stringify(update).length).toBeLessThan(JSON.stringify(moved).length / 5);
  });

  it('sends the whole of them again as soon as anything besides movement changes', () => {
    const u = new AgentUpdates();
    u.next([body('murmel')], 0);
    expect(u.next([body('murmel', { lastSaid: { text: 'hello', at: 1 } })], 200)).toBe('full');
    expect(u.next([body('murmel', { lastSaid: { text: 'hello', at: 1 }, mode: 'sleeping' })], 400)).toBe('full');
    expect(u.next([body('murmel', { lastSaid: { text: 'hello', at: 1 }, mode: 'sleeping' }), body('ilo')], 600)).toBe('full');
  });

  it('counts going along a leg of a journey as moving, but setting off or a new leg as news', () => {
    const u = new AgentUpdates();
    const on = (leg: number, legProgress: number) => body('ilo', { travel: { path: ['a', 'b', 'c'], leg, legProgress } });
    expect(u.next([on(0, 0.1)], 0)).toBe('full');
    const step = u.next([on(0, 0.4)], 200);
    expect(step).not.toBe('full');
    expect((step as ReturnType<typeof moveOf>[])[0].legProgress).toBe(0.4);
    expect(u.next([on(1, 0)], 400)).toBe('full');
    expect(u.next([body('ilo')], 600)).toBe('full'); // arrived
    // The page moves it along the same leg.
    const shown = applyMoves([on(0, 0.1)], [moveOf(on(0, 0.4))]);
    expect(shown[0].travel).toEqual({ path: ['a', 'b', 'c'], leg: 0, legProgress: 0.4 });
  });

  it('sends the whole of them at least every ten seconds, so a page never drifts for long', () => {
    const u = new AgentUpdates();
    u.next([body('murmel')], 0);
    expect(u.next([body('murmel')], KEYFRAME_MS - 1)).not.toBe('full');
    expect(u.next([body('murmel')], KEYFRAME_MS)).toBe('full');
  });

  it('rounds the moves to what the page can show', () => {
    const m = moveOf(body('murmel'));
    expect(m.position).toEqual([1.23, 0.5, -7.89]);
    expect(m.heading).toBe(0.123);
    expect(m.needs.energy).toBe(0.812);
  });
});

describe('the page laying the moves over the last whole update', () => {
  it('moves each being it hears about, and keeps everything else as it was', () => {
    const full = [body('murmel'), body('ilo')];
    const next = applyMoves(full, [moveOf(body('ilo', { position: [5, 1, 5], heading: 2 }))]);
    expect(next[0]).toBe(full[0]); // not mentioned: unchanged
    expect(next[1].position).toEqual([5, 1, 5]);
    expect(next[1].heading).toBe(2);
    expect(next[1].identity).toBe(full[1].identity);
    expect(next[1].goal).toBe('make something');
  });
});

describe('on the wire', () => {
  it('a being kept off the public site (NEIGHBOUR_PUBLIC=false) is never in the moves, nor the full updates', async () => {
    const { createApp } = await import('../server/src/app');
    const { MURMEL, NEIGHBOUR } = await import('../shared/beings');
    const { default: WS } = await import('ws');
    const a = createApp({
      DB_PATH: ':memory:',
      BRAIN_ALL: 'mock',
      STATIC_DIR: 'no-such-dir',
      ADMIN_TOKEN: 'a-long-enough-keeper-token',
      NEIGHBOUR_PUBLIC: 'false',
    });
    for (const [id, name] of [
      [MURMEL, 'Murmel'],
      [NEIGHBOUR, 'Wren'],
    ] as const) {
      const b = a.world.body(id);
      b.identity = { ...b.identity, name, bornAt: 1 };
      b.mode = 'awake';
    }
    const port = await a.start(0);
    try {
      for (const query of ['', '?keeper=1']) {
        const ws = new WS(`ws://127.0.0.1:${port}/ws${query}`);
        const got: Array<{ type: string; beings?: Array<{ id: string }> }> = [];
        ws.on('message', (raw) => got.push(JSON.parse(raw.toString())));
        await new Promise((r) => ws.once('open', r));
        // Both beings move several times; the first change goes out whole, the rest as moves.
        for (let i = 0; i < 4; i++) {
          for (const id of [MURMEL, NEIGHBOUR]) a.world.body(id).position[0] += 0.5;
          a.world.agentChanged();
          await new Promise((r) => setTimeout(r, 260));
        }
        ws.close();
        const updates = got.filter((m) => m.type === 'moves' || m.type === 'agent');
        expect(updates.some((m) => m.type === 'moves')).toBe(true);
        for (const m of updates) expect(m.beings!.map((b) => b.id)).toEqual([MURMEL]);
      }
    } finally {
      await a.stop();
    }
  }, 15_000); // real time: the server sends updates on a 200 ms timer
});
