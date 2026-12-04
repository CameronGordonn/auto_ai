import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { openDb } from '../server/src/db';
import { attachWebSocket } from '../server/src/net/ws';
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
