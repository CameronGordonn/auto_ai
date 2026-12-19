import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { openDb } from '../server/src/db';
import { attachWebSocket, NO_LINKS_NOTE } from '../server/src/net/ws';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;

/** Two visitors on one island; the first says `text`. What each saw, what the world stored, what was counted. */
async function say(text: string) {
  const world = new World(openDb(':memory:'), NOW);
  world.agent.mode = 'sleeping';
  world.agent.sleepUntil = NOW + 5 * 3600_000;
  const stored: string[] = [];
  world.on((m) => {
    if (m.kind === 'event') stored.push(m.event.type);
  });
  const counted: string[] = [];
  const httpServer = createServer();
  const net = attachWebSocket(httpServer, world, (k) => counted.push(k));
  // As app.ts does: what the world emits goes out to every page.
  world.on((m) => m.kind === 'event' && net.broadcast({ type: 'event', event: m.event }));
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = (httpServer.address() as AddressInfo).port;
  const open = () =>
    new Promise<{ ws: WebSocket; got: { type: string; text: string }[] }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const got: { type: string; text: string }[] = [];
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.type === 'event') got.push({ type: m.event.type, text: m.event.text });
      });
      ws.once('open', () => setTimeout(() => resolve({ ws, got }), 50));
      ws.once('error', reject);
    });
  const speaker = await open();
  const other = await open();
  speaker.ws.send(JSON.stringify({ type: 'chat', text }));
  await new Promise((r) => setTimeout(r, 150));
  speaker.ws.close();
  other.ws.close();
  await new Promise<void>((r) => httpServer.close(() => r()));
  const chats = (got: { type: string }[]) => got.filter((e) => e.type === 'chat');
  return { speaker: speaker.got, other: other.got, chats, stored, counted, mode: world.agent.mode };
}

describe('links and contact details in visitor chat (#383)', () => {
  it.each(['come see example.com', 'free stuff at https://x.y', 'dm me on telegram', 'mail bob (at) site [dot] com'])(
    'keeps %j with the one who typed it',
    async (text) => {
      const r = await say(text);
      expect(r.speaker).toEqual([expect.objectContaining({ type: 'system', text: NO_LINKS_NOTE })]);
      expect(r.chats(r.other)).toHaveLength(0);
      expect(r.stored).not.toContain('chat');
      expect(r.stored).not.toContain('woke');
      expect(r.mode).toBe('sleeping');
      expect(r.counted).not.toContain('chat');
    },
  );

  it('still lets an ordinary line through to everyone', async () => {
    const r = await say('what are you making today?');
    expect(r.chats(r.other)).toEqual([expect.objectContaining({ text: 'what are you making today?' })]);
    expect(r.speaker.some((e) => e.text === NO_LINKS_NOTE)).toBe(false);
    expect(r.stored).toContain('chat');
    expect(r.counted).toContain('chat');
  });
});
