import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { MURMEL, isBeingId, type BeingId } from '../../../shared/beings.js';
import type { AgentState, ClientMessage, ServerMessage } from '../../../shared/types.js';
import { Ledger } from '../economy/ledger.js';
import type { World } from '../world/world.js';
import { blockedTerms } from '../gateway/policy.js';
import { cleanInput, cleanVisitorName, hasLinkOrContact, readWordList } from '../safety/text.js';
import { clientIp, RateLimiter } from './limits.js';
import { envNumber } from '../settings.js';

/** Moved to safety/text.ts (#188), where another being's name is cleaned the same way. */
export { cleanVisitorName };

export const OFFERING_KINDS = ['note', 'flower', 'seed', 'berry', 'shell', 'trinket', 'drawing', 'nectar'] as const;
const CHAT_GAP_MS = 15_000;
const OFFERING_GAP_MS = 3 * 60_000;
const MAX_CLIENTS_PER_IP = 4;
/** Told to whoever typed a line no one else may see (#383, #386). */
export const CHAT_HELD_NOTE = "Links, contact details and some words can't be shared in the island's chat, so nobody else saw that line.";
export const NAME_HELD_NOTE = 'That name can\'t be used here, so you\'re still "a visitor".';
export const OFFERING_HELD_NOTE = "Offerings can't carry links, contact details or some words, so nothing was left.";
/** Any message, per connection: a burst allowance, then the socket is closed. */
const MSG_BURST = 30;
const MSG_WINDOW_MS = 10_000;
/** Name changes (hello), per IP: each new name can announce an arrival, which the being perceives and pays to think about. */
const HELLOS_PER_IP = 6;
const HELLO_WINDOW_MS = 10 * 60_000;
interface Visitor {
  ws: WebSocket;
  /** The keeper's own browser (?keeper=1): only left out of the visit counts. It opens nothing. */
  keeper: boolean;
  ip: string;
  name: string;
  lastChatAt: number;
  lastOfferingAt: number;
}

/** One line of visitor text: NFKC, no control/invisible/bidi characters, no line separators. */
const clean = (s: unknown, max: number) => cleanInput(s, max);

export function attachWebSocket(
  server: Server,
  world: World,
  count?: (key: 'visits' | 'chat' | 'offering') => void,
  /** Whether a being may think right now (its ledger's gate); a visitor's chat only wakes it when this is true. */
  mayThink: (being: BeingId) => boolean = () => true,
  /** Whether a being's model calls keep failing (#392): it can't answer, though its wallet would let it. */
  callsFail: (being: BeingId) => boolean = () => false,
): { broadcast: (m: Broadcast) => void; count: () => number; close: () => void } {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });
  const maxClients = envNumber(process.env, 'MAX_WS_CLIENTS', 500);
  const visitorWakeGapMs = envNumber(process.env, 'VISITOR_WAKE_MIN_GAP_MIN', 60) * 60_000;
  // The keeper's own list of words never shown to visitors (#386); kept on the server, never in the repo.
  const shownWords = readWordList(process.env.CHAT_BLOCKLIST_FILE);
  /** Whether a stranger's text may not be shown to other visitors: a link or contact details, or a listed word. */
  // Also read with punctuation as spaces: leetspeak folding reads "!" as "i", which would glue "word!" into "wordi".
  const unshowable = (text: string) =>
    hasLinkOrContact(text) ||
    (shownWords.length > 0 && [text, text.replace(/[!?.,;:]+/g, ' ')].some((t) => blockedTerms(t, shownWords).length > 0));
  const visitors = new Set<Visitor>();
  // Rate limits are per IP so reconnecting doesn't reset them.
  const lastByIp = new Map<string, { chat: number; offering: number }>();
  const hellos = new RateLimiter(HELLOS_PER_IP, HELLO_WINDOW_MS);
  // Forget per-IP timestamps once they no longer limit anything, so the map cannot grow forever.
  const pruner = setInterval(() => {
    const now = Date.now();
    for (const [ip, l] of lastByIp) if (now - l.chat > CHAT_GAP_MS && now - l.offering > OFFERING_GAP_MS) lastByIp.delete(ip);
    hellos.prune(now);
  }, 60_000);
  pruner.unref();
  wss.on('close', () => clearInterval(pruner));

  const send = (ws: WebSocket, m: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  /** One message for everyone, or one per audience (#187): the keeper's browser, and visitors (null sends them nothing). */
  const broadcast = (m: Broadcast) => {
    // Every socket gets the public view: ?keeper=1 is only a counting flag, so it can't unlock a hidden being.
    // The keeper sees a hidden being on the desk, through the token-protected /api/admin/neighbour.
    const msg = typeof m === 'function' ? m(false) : m;
    const d = msg && JSON.stringify(msg);
    if (!d) return;
    for (const v of visitors) if (v.ws.readyState === v.ws.OPEN) v.ws.send(d);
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
      world.emit({
        type: 'system',
        actor: 'world',
        text: rec.visits > 1 ? `${v.name} has come back (visit ${rec.visits}).` : `Someone new called ${v.name} has arrived.`,
        data: { visitor: v.name },
      });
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
    const ip = clientIp(req);
    if (visitors.size >= maxClients) {
      ws.close(1013, 'the world is full, try again soon');
      return;
    }
    if ([...visitors].filter((v) => v.ip === ip).length >= MAX_CLIENTS_PER_IP) {
      ws.close(1008, 'too many connections');
      return;
    }
    // The keeper's own browser (signed in to the desk) connects with ?keeper=1 and isn't counted. Anyone can
    // send it, and all it does is leave their own visit out of the counts; it opens nothing. A being the keeper
    // keeps off the public site (NEIGHBOUR_PUBLIC=false, #187) is shown to nobody here, and no chat reaches it.
    const keeper = new URL(req.url ?? '/ws', 'http://island').searchParams.has('keeper');
    const v: Visitor = { ws, keeper, ip, name: 'a visitor', lastChatAt: 0, lastOfferingAt: 0 };
    visitors.add(v);
    const counted = !keeper;
    const tally = (key: 'visits' | 'chat' | 'offering') => counted && count?.(key);
    tally('visits');
    send(ws, { type: 'snapshot', snapshot: world.snapshot(Date.now(), false) });

    let burst = 0;
    let burstStart = Date.now();
    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - burstStart > MSG_WINDOW_MS) {
        burst = 0;
        burstStart = now;
      }
      if (++burst > MSG_BURST) {
        ws.close(1008, 'too many messages');
        return;
      }
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      // JSON.parse happily returns null, numbers or arrays; touching .type on null would throw inside the listener.
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') return;
      try {
        handle(msg, now);
      } catch (e) {
        console.warn('[ws] bad message ignored:', String(e).slice(0, 200));
      }
    });
    const handle = (msg: ClientMessage, now: number) => {
      const limits = lastByIp.get(ip) ?? { chat: 0, offering: 0 };
      lastByIp.set(ip, limits);

      if (msg.type === 'hello') {
        let name = cleanVisitorName(msg.visitorName, world.agent.identity.name);
        if (unshowable(name)) {
          send(ws, systemNote(NAME_HELD_NOTE));
          name = 'a visitor';
        }
        if (name === v.name) return;
        if (!hellos.hit(ip, now)) return send(ws, systemNote('You have changed your name a lot. Try again later.'));
        leave(v);
        v.name = name;
        arrive(v, now);
      } else if (msg.type === 'chat') {
        const text = clean(msg.text, 280);
        if (!text) return;
        if (now - limits.chat < CHAT_GAP_MS) return send(ws, systemNote('Give it a moment before speaking again.'));
        limits.chat = now;
        // Every line is shown to every visitor and heard by a being, so links, contact details and the keeper's listed
        // words stay with the one who typed them: nothing is broadcast, stored, counted or woken (#383, #386).
        if (unshowable(text)) return send(ws, systemNote(CHAT_HELD_NOTE));
        // Who hears it (#187): the being the visitor is following or nearest, if it is awake to visitors; else Murmel.
        const to = hearer(msg.to);
        // Visitor records are Murmel's (its memory of who came by); a chat the neighbour hears doesn't touch them.
        if (v.name !== 'a visitor' && to === MURMEL) world.touchVisitor(v.name, now, 'message');
        const canThink = mayThink(to);
        world.wakeForVisitor(now, visitorWakeGapMs, canThink, to);
        world.emit({ type: 'chat', actor: 'visitor', text, data: { visitor: v.name }, ...(to === MURMEL ? {} : { being: to }) });
        // It can't think today (its allowance is used up, or its wallet is empty): tell this visitor why, and when.
        if (!canThink) send(ws, systemNote(restingNote(world.body(to), now)));
        else if (callsFail(to)) send(ws, systemNote(failingNote(world.body(to))));
        world.feelMet(0.02, now, to);
        tally('chat');
      } else if (msg.type === 'offering') {
        if (typeof msg.locationId !== 'string' || !world.locations.has(msg.locationId)) return;
        const kind = OFFERING_KINDS.find((k) => k === msg.kind);
        if (!kind) return;
        if (now - limits.offering < OFFERING_GAP_MS) return send(ws, systemNote('You can leave another offering in a few minutes.'));
        limits.offering = now;
        const name = clean(msg.name, 40) || kind;
        const description = clean(msg.description, 200);
        // Its name and description are shown to every visitor, on the island and in the feed (#386).
        if (unshowable(name) || unshowable(description)) return send(ws, systemNote(OFFERING_HELD_NOTE));
        if (v.name !== 'a visitor') world.touchVisitor(v.name, now, 'offering');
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
        world.feelMet(0.06, now);
        tally('offering');
      }
    };
    ws.on('close', () => {
      leave(v);
      visitors.delete(v);
    });
  });

  /** The being a visitor's words go to: one that lives here, isn't switched off, and that this visitor can see. */
  const hearer = (to: unknown): BeingId =>
    isBeingId(to) && world.beings.has(to) && !world.dormant.has(to) && !world.hidden.has(to) ? to : MURMEL;

  return {
    broadcast,
    count: () => visitors.size,
    /** Disconnects every visitor and stops accepting new ones. */
    close: () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
    },
  };
}

/** A message for every client, or a function giving each audience its own (`keeper`: the keeper's browser). */
export type Broadcast = ServerMessage | ((keeper: boolean) => ServerMessage | null);

/**
 * Why a being can't answer today, for the visitor who just spoke to it (sent to them only; nothing is kept). Without
 * it, a visitor in a busy hour is told speaking may wake it, and then hears nothing until the island's midnight.
 */
export function restingNote(a: AgentState, now: number): string {
  const name = a.identity.name || 'It';
  if (a.mode === 'hibernating')
    return `${name} is hibernating: its wallet is empty, so it can't think until someone supports it. Your words will be waiting.`;
  const hours = Math.round(Ledger.msUntilTomorrow(now) / 3_600_000);
  const when = hours < 1 ? 'in under an hour' : `in about ${hours} hour${hours === 1 ? '' : 's'}`;
  return `${name} has used up today's thinking allowance, so it can't answer until midnight on the island, ${when}. Your words will be waiting.`;
}

/** Why a being that may think can't answer now (#392): its calls to its model keep failing. Told to the visitor who spoke. */
export function failingNote(a: AgentState): string {
  const name = a.identity.name || 'It';
  return `${name} can't think right now: its calls to its model are failing, and its keeper has been told. Your words will be waiting.`;
}

function systemNote(text: string): ServerMessage {
  return { type: 'event', event: { id: -1, at: Date.now(), type: 'system', actor: 'world', text } };
}
