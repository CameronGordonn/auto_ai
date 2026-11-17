import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '../../../shared/types.js';
import type { World } from '../world/world.js';

export const OFFERING_KINDS = ['note', 'flower', 'seed', 'berry', 'shell', 'trinket', 'drawing', 'nectar'] as const;
const CHAT_GAP_MS = 15_000;
const OFFERING_GAP_MS = 3 * 60_000;
const MAX_CLIENTS_PER_IP = 4;

interface Visitor {
  ws: WebSocket;
  ip: string;
  name: string;
  lastChatAt: number;
  lastOfferingAt: number;
}

const clean = (s: unknown, max: number) =>
  String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max);

export function attachWebSocket(server: Server, world: World): { broadcast: (m: ServerMessage) => void; count: () => number } {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });
  const visitors = new Set<Visitor>();
  // Rate limits are per IP so reconnecting doesn't reset them.
  const lastByIp = new Map<string, { chat: number; offering: number }>();

  const send = (ws: WebSocket, m: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  const broadcast = (m: ServerMessage) => {
    const data = JSON.stringify(m);
    for (const v of visitors) if (v.ws.readyState === v.ws.OPEN) v.ws.send(data);
  };

  // Who is here, by chosen name. Names are self-chosen and unverified: they are a courtesy, not an identity.
  const arrive = (v: Visitor, now: number) => {
    if (v.name === 'a visitor') return;
    const key = v.name.toLowerCase();
    const before = world.visitor(v.name);
    const firstTimeToday = !world.present.has(key) && (!before || now - before.lastSeen > 30 * 60_000);
    world.present.set(key, (world.present.get(key) ?? 0) + 1);
    const rec = world.touchVisitor(v.name, now, 'arrive');
    if (firstTimeToday) {
      world.emit({ type: 'system', actor: 'world', text: rec.visits > 1 ? `${v.name} has come back (visit ${rec.visits}).` : `Someone new called ${v.name} has arrived.`, data: { visitor: v.name } });
    }
  };
  const leave = (v: Visitor) => {
    const key = v.name.toLowerCase();
    const n = world.present.get(key);
    if (n === undefined) return;
    if (n <= 1) world.present.delete(key);
    else world.present.set(key, n - 1);
  };

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const ip = (req.headers['x-forwarded-for']?.toString().split(',')[0] ?? req.socket.remoteAddress ?? '?').trim();
    if ([...visitors].filter((v) => v.ip === ip).length >= MAX_CLIENTS_PER_IP) {
      ws.close(1008, 'too many connections');
      return;
    }
    const v: Visitor = { ws, ip, name: 'a visitor', lastChatAt: 0, lastOfferingAt: 0 };
    visitors.add(v);
    send(ws, { type: 'snapshot', snapshot: world.snapshot() });

    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const now = Date.now();
      const limits = lastByIp.get(ip) ?? { chat: 0, offering: 0 };
      lastByIp.set(ip, limits);

      if (msg.type === 'hello') {
        leave(v);
        v.name = clean(msg.visitorName, 24) || 'a visitor';
        arrive(v, now);
      } else if (msg.type === 'chat') {
        const text = clean(msg.text, 280);
        if (!text) return;
        if (now - limits.chat < CHAT_GAP_MS) return send(ws, systemNote('Give it a moment before speaking again.'));
        limits.chat = now;
        if (v.name !== 'a visitor') world.touchVisitor(v.name, now, 'message');
        world.emit({ type: 'chat', actor: 'visitor', text, data: { visitor: v.name } });
      } else if (msg.type === 'offering') {
        if (!world.locations.has(msg.locationId)) return;
        const kind = OFFERING_KINDS.find((k) => k === msg.kind);
        if (!kind) return;
        if (now - limits.offering < OFFERING_GAP_MS) return send(ws, systemNote('You can leave another offering in a few minutes.'));
        limits.offering = now;
        if (v.name !== 'a visitor') world.touchVisitor(v.name, now, 'offering');
        const name = clean(msg.name, 40) || kind;
        const description = clean(msg.description, 200);
        const id = `v-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        world.items.set(id, {
          id,
          kind,
          name,
          description: description || `A ${kind} someone left here.`,
          locationId: msg.locationId,
          heldByAgent: false,
          origin: 'visitor',
          fromVisitor: v.name,
          createdAt: now,
        });
        world.itemsChanged();
        world.emit({
          type: 'offering',
          actor: 'visitor',
          text: `${v.name} left a ${kind} ("${name}") at ${world.loc(msg.locationId).name}.`,
          data: { itemId: id, locationId: msg.locationId, visitor: v.name },
        });
      }
    });
    ws.on('close', () => {
      leave(v);
      visitors.delete(v);
    });
  });

  return { broadcast, count: () => visitors.size };
}

function systemNote(text: string): ServerMessage {
  return { type: 'event', event: { id: -1, at: Date.now(), type: 'system', actor: 'world', text } };
}
