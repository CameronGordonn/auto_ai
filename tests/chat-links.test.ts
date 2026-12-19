import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { openDb } from '../server/src/db';
import { attachWebSocket, CHAT_HELD_NOTE, NAME_HELD_NOTE, OFFERING_HELD_NOTE } from '../server/src/net/ws';
import { settingsProblems } from '../server/src/settings';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;

/** Two visitors on one island; the first says `text` (or sends these messages). What each saw, what the world stored,
 * what was counted, and what lies on the island. */
async function say(text: string | object[]) {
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
  for (const m of typeof text === 'string' ? [{ type: 'chat', text }] : text) {
    speaker.ws.send(JSON.stringify(m));
    await new Promise((r) => setTimeout(r, 40));
  }
  await new Promise((r) => setTimeout(r, 150));
  speaker.ws.close();
  other.ws.close();
  await new Promise<void>((r) => httpServer.close(() => r()));
  const chats = (got: { type: string }[]) => got.filter((e) => e.type === 'chat');
  const items = [...world.items.values()].filter((i) => i.origin === 'visitor');
  return { speaker: speaker.got, other: other.got, chats, stored, counted, mode: world.agent.mode, items, world };
}

describe('links and contact details in visitor chat (#383)', () => {
  it.each(['come see example.com', 'free stuff at https://x.y', 'dm me on telegram', 'mail bob (at) site [dot] com'])(
    'keeps %j with the one who typed it',
    async (text) => {
      const r = await say(text);
      expect(r.speaker).toEqual([expect.objectContaining({ type: 'system', text: CHAT_HELD_NOTE })]);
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
    expect(r.speaker.some((e) => e.text === CHAT_HELD_NOTE)).toBe(false);
    expect(r.stored).toContain('chat');
    expect(r.counted).toContain('chat');
  });
});

describe("the keeper's own word list, and names and offerings (#386)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'words-'));
  const file = join(dir, 'words.txt');
  writeFileSync(file, '# never shown to visitors\ngrimbleshank\n\nmuddy oaf\n');
  afterEach(() => delete process.env.CHAT_BLOCKLIST_FILE);

  it('keeps a chat line with a listed word with its sender, however it is disguised', async () => {
    process.env.CHAT_BLOCKLIST_FILE = file;
    for (const text of ['you grimbleshank', 'GR1MBLESHANK!', 'such a muddy oaf.', 'you g r i m b l e s h a n k']) {
      const r = await say(text);
      expect(
        r.speaker.map((e) => e.text),
        text,
      ).toContain(CHAT_HELD_NOTE);
      expect(r.chats(r.other), text).toHaveLength(0);
    }
  });

  it('lets the same words through when no list is set, and a word that only contains one', async () => {
    expect((await say('you grimbleshank')).chats((await say('you grimbleshank')).other)).toHaveLength(1);
    process.env.CHAT_BLOCKLIST_FILE = file;
    const r = await say('grimbleshanks are a kind of pie');
    expect(r.chats(r.other)).toHaveLength(1);
  });

  it('refuses a name with a link or a listed word: the visitor stays "a visitor" and is told', async () => {
    process.env.CHAT_BLOCKLIST_FILE = file;
    for (const visitorName of ['evil.com', 'Grimbleshank']) {
      const r = await say([
        { type: 'hello', visitorName },
        { type: 'chat', text: 'hello' },
      ]);
      expect(
        r.speaker.map((e) => e.text),
        visitorName,
      ).toContain(NAME_HELD_NOTE);
      expect(JSON.stringify(r.other).toLowerCase(), visitorName).not.toContain(visitorName.toLowerCase());
      expect(r.chats(r.other), visitorName).toHaveLength(1); // still welcome to speak, as a visitor
    }
    const ok = await say([{ type: 'hello', visitorName: 'Wren' }]);
    expect(ok.speaker.map((e) => e.text)).not.toContain(NAME_HELD_NOTE);
  });

  it('refuses an offering whose name or description has a link or a listed word, and leaves nothing', async () => {
    process.env.CHAT_BLOCKLIST_FILE = file;
    const at = (r: { world: World }) => r.world.agent.locationId;
    for (const o of [{ name: 'see evil.com' }, { description: 'for the grimbleshank' }]) {
      const probe = await say([]);
      const r = await say([{ type: 'offering', locationId: at(probe), kind: 'flower', ...o }]);
      expect(
        r.speaker.map((e) => e.text),
        JSON.stringify(o),
      ).toContain(OFFERING_HELD_NOTE);
      expect(r.items, JSON.stringify(o)).toHaveLength(0);
      expect(r.stored, JSON.stringify(o)).not.toContain('offering');
    }
    const probe = await say([]);
    const fine = await say([{ type: 'offering', locationId: at(probe), kind: 'flower', name: 'a daisy' }]);
    expect(fine.items).toHaveLength(1);
  });

  it('stops the server at start, with a clear reason, when a word list is named but unreadable', () => {
    expect(settingsProblems({ CHAT_BLOCKLIST_FILE: join(dir, 'missing.txt') })).toEqual([
      expect.stringMatching(/^CHAT_BLOCKLIST_FILE=".*missing\.txt" can't be read: ENOENT$/),
    ]);
    expect(settingsProblems({ BLOCKLIST_FILE: join(dir, 'missing.txt') })[0]).toMatch(/^BLOCKLIST_FILE=/);
    expect(settingsProblems({ CHAT_BLOCKLIST_FILE: file })).toEqual([]);
  });
});
