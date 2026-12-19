import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { attachWebSocket, failingNote, restingNote } from '../server/src/net/ws';
import { callsFailing, CALLS_FAILING_MS } from '../server/src/brain/loop';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;
const GAP = 60 * 60_000;

function sleeper() {
  const world = new World(openDb(':memory:'), NOW);
  world.agent.mode = 'sleeping';
  world.agent.sleepUntil = NOW + 5 * 3600_000;
  const heard: string[] = [];
  world.on((m) => {
    if (m.kind === 'event') heard.push(m.event.type);
  });
  return { world, heard };
}

describe('a visitor waking the sleeping being (#219)', () => {
  it('wakes it once, emits woke, and not again within the gap', () => {
    const { world, heard } = sleeper();
    expect(world.wakeForVisitor(NOW, GAP, true)).toBe(true);
    expect(world.agent.mode).toBe('awake');
    expect(heard).toContain('woke');
    world.agent.mode = 'sleeping';
    expect(world.wakeForVisitor(NOW + GAP - 1, GAP, true)).toBe(false);
    expect(world.agent.mode).toBe('sleeping');
    expect(world.wakeForVisitor(NOW + GAP, GAP, true)).toBe(true);
  });

  it('does not wake it when it may not think (hibernating or over the cap)', () => {
    const { world, heard } = sleeper();
    expect(world.wakeForVisitor(NOW, GAP, false)).toBe(false);
    expect(world.agent.mode).toBe('sleeping');
    expect(heard).not.toContain('woke');
    world.agent.mode = 'hibernating';
    expect(world.wakeForVisitor(NOW, GAP, true)).toBe(false);
    expect(world.agent.mode).toBe('hibernating');
  });

  it('wakes on a chat over the socket, but a visit alone does not', async () => {
    const { world, heard } = sleeper();
    const httpServer = createServer();
    attachWebSocket(httpServer, world);
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
    const port = (httpServer.address() as AddressInfo).port;
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const s = new WebSocket(`ws://127.0.0.1:${port}/ws?keeper=1`);
      s.once('message', () => resolve(s));
      s.once('error', reject);
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(world.agent.mode).toBe('sleeping');
    ws.send(JSON.stringify({ type: 'chat', text: 'hello there' }));
    await new Promise((r) => setTimeout(r, 150));
    expect(world.agent.mode).toBe('awake');
    expect(heard).toEqual(expect.arrayContaining(['woke', 'chat']));
    ws.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });
});

describe("telling a visitor why a being can't answer today", () => {
  const midnight = NOW + Ledger.msUntilTomorrow(NOW);
  const being = (mode: 'sleeping' | 'hibernating') => {
    const { world } = sleeper();
    world.agent.identity.name = 'Murmel';
    world.agent.mode = mode;
    return world.agent;
  };

  it('says its allowance is used up, and when it can answer again', () => {
    expect(restingNote(being('sleeping'), midnight - 5 * 3600_000)).toBe(
      "Murmel has used up today's thinking allowance, so it can't answer until midnight on the island, in about 5 hours. Your words will be waiting.",
    );
    expect(restingNote(being('sleeping'), midnight - 3600_000)).toContain('in about 1 hour.');
    expect(restingNote(being('sleeping'), midnight - 20 * 60_000)).toContain('in under an hour.');
  });

  it('says a hibernating being needs its wallet filled, not a new day', () => {
    const note = restingNote(being('hibernating'), NOW);
    expect(note).toContain('Murmel is hibernating: its wallet is empty');
    expect(note).not.toContain('midnight');
  });

  async function chatOver(mayThink: boolean, callsFail = false) {
    const { world } = sleeper();
    const httpServer = createServer();
    attachWebSocket(
      httpServer,
      world,
      () => {},
      () => mayThink,
      () => callsFail,
    );
    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
    const port = (httpServer.address() as AddressInfo).port;
    const open = () =>
      new Promise<{ ws: WebSocket; got: string[] }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?keeper=1`);
        const got: string[] = [];
        ws.on('message', (raw) => {
          const m = JSON.parse(String(raw));
          if (m.type === 'event' && m.event.type === 'system') got.push(m.event.text);
        });
        ws.once('open', () => setTimeout(() => resolve({ ws, got }), 50));
        ws.once('error', reject);
      });
    const speaker = await open();
    const other = await open();
    speaker.ws.send(JSON.stringify({ type: 'chat', text: 'hello there' }));
    await new Promise((r) => setTimeout(r, 150));
    speaker.ws.close();
    other.ws.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
    return { speaker: speaker.got, other: other.got, mode: world.agent.mode };
  }

  it('over the socket, tells only the visitor who spoke, and only when it may not think', async () => {
    const capped = await chatOver(false);
    expect(capped.mode).toBe('sleeping');
    expect(capped.speaker).toHaveLength(1);
    expect(capped.speaker[0]).toContain("used up today's thinking allowance");
    expect(capped.other).toHaveLength(0);
    const free = await chatOver(true);
    expect(free.mode).toBe('awake');
    expect(free.speaker).toHaveLength(0);
  });

  // #392: while its model calls fail (#390) it can't answer, though its wallet would let it.
  it("tells only the visitor who spoke when the being's model calls keep failing, and still keeps their words", async () => {
    const failing = await chatOver(true, true);
    expect(failing.speaker).toHaveLength(1);
    expect(failing.speaker[0]).toMatch(/can't think right now: its calls to its model are failing, and its keeper has been told\./);
    expect(failingNote(being('sleeping'))).toBe(
      "Murmel can't think right now: its calls to its model are failing, and its keeper has been told. Your words will be waiting.",
    );
    expect(failing.other).toHaveLength(0);
    // Out of allowance says that instead: one note, the one that is true first.
    const capped = await chatOver(false, true);
    expect(capped.speaker).toHaveLength(1);
    expect(capped.speaker[0]).toContain("used up today's thinking allowance");
  });

  it('counts a being as failing only once its failures span 15 minutes', () => {
    expect(callsFailing({ failingSince: null, lastFailedAt: null })).toBe(false);
    expect(callsFailing({ failingSince: NOW, lastFailedAt: NOW + CALLS_FAILING_MS - 1 })).toBe(false);
    expect(callsFailing({ failingSince: NOW, lastFailedAt: NOW + CALLS_FAILING_MS })).toBe(true);
    expect(callsFailing({ failingSince: NOW, lastFailedAt: NOW })).toBe(false); // one failure, then quiet
    expect(callsFailing({})).toBe(false);
  });
});

describe('on the page', () => {
  it("the island's note replaces the page's own toast instead of piling on it", () => {
    const dom = readFileSync(new URL('../client/src/ui/dom.ts', import.meta.url), 'utf8');
    const toast = dom.match(/export function toast\(text: string\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(toast.indexOf("querySelectorAll('.toast')")).toBeGreaterThanOrEqual(0);
    expect(toast.indexOf('.remove()')).toBeLessThan(toast.indexOf('appendChild'));
  });
});
