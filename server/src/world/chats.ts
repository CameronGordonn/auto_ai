// Visitors' chat lines for the keeper (split from world.ts, #180): the desk's list, and leaving out what the keeper hid.
import type { WorldEvent } from '../../../shared/types.js';
import { MURMEL } from '../../../shared/beings.js';
import type { DB } from '../db.js';

export type ChatLine = { id: number; at: number; visitor: string; text: string; being?: string; hidden: boolean };
/** Visitors' recent chat lines, newest first, for the keeper's desk: who, what, and whether it is hidden. */
export function visitorChats(db: DB, limit = 60): ChatLine[] {
  const rows = db
    .prepare(
      `SELECT e.id, e.at, e.text, e.data, e.being, h.id IS NOT NULL AS hidden FROM events e LEFT JOIN hidden_events h ON h.id = e.id
       WHERE e.type = 'chat' AND e.actor = 'visitor' ORDER BY e.id DESC LIMIT ?`,
    )
    .all(limit) as { id: number; at: number; text: string; data: string | null; being: string | null; hidden: number }[];
  return rows.map((r) => {
    let visitor = 'a visitor';
    try {
      visitor = String((JSON.parse(r.data ?? '{}') as { visitor?: unknown }).visitor ?? visitor);
    } catch {
      // an unreadable row keeps the anonymous name
    }
    return {
      id: r.id,
      at: r.at,
      visitor,
      text: r.text,
      ...(r.being && r.being !== MURMEL ? { being: r.being } : {}),
      hidden: !!r.hidden,
    };
  });
}

/** Events less the chat lines the keeper hid, unless it's the keeper looking (`all`). */
export function withoutHidden(db: DB, events: WorldEvent[], all: boolean): WorldEvent[] {
  if (all || !events.length) return events;
  const hidden = new Set((db.prepare('SELECT id FROM hidden_events WHERE id >= ?').all(events[0].id) as { id: number }[]).map((r) => r.id));
  return hidden.size ? events.filter((e) => !hidden.has(e.id)) : events;
}
