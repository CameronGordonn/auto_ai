// Who to draw (#218): the server sends every being on the island in a `beings` list. The page follows Murmel, with
// its camera, name tag, shadow and replay, and draws any others as plain creatures where they are. A server from
// before the list sends only `agent`, which is Murmel.
import { MURMEL } from '../../shared/beings';
import type { AgentState, BeingBody, BeingMove } from '../../shared/types';

export interface Cast {
  /** The being the page follows. */
  main: AgentState;
  /** Every other being, to draw beside it. */
  others: BeingBody[];
}

export function castOf(m: { beings?: BeingBody[]; agent: AgentState }): Cast {
  const list = m.beings ?? [];
  const main = list.find((b) => b.id === MURMEL) ?? m.agent;
  return { main, others: list.filter((b) => b.id !== MURMEL) };
}

/** The beings as last fully sent, with how each has moved since (a 'moves' message) laid over them. */
export function applyMoves(beings: BeingBody[], moves: BeingMove[]): BeingBody[] {
  const by = new Map(moves.map((m) => [m.id, m]));
  return beings.map((b) => {
    const m = by.get(b.id);
    if (!m) return b;
    const travel = b.travel && m.legProgress !== undefined ? { ...b.travel, legProgress: m.legProgress } : b.travel;
    return { ...b, position: m.position, heading: m.heading, needs: m.needs, travel };
  });
}

/** A drawn creature's key: rebuilt only when its body's form changes. */
export const formKey = (a: AgentState): string => JSON.stringify(a.identity.form);

/** How near (in world units) the view must be to another being for a visitor's words to go to it (#187). */
export const HEARING_RANGE = 18;

/**
 * Who hears a visitor's words (#187): Murmel while the camera follows it; otherwise the nearest being to what the
 * visitor is looking at, if one is within HEARING_RANGE and awake to the world (born); else Murmel. The server
 * checks the answer again.
 */
export function hearerOf(
  following: boolean,
  looking: { x: number; z: number },
  murmel: { x: number; z: number } | null,
  others: Array<{ id: string; x: number; z: number; born: boolean }>,
): string {
  if (following) return MURMEL;
  const dist = (p: { x: number; z: number }) => Math.hypot(p.x - looking.x, p.z - looking.z);
  let best = { id: MURMEL, d: murmel ? dist(murmel) : Infinity };
  for (const o of others) if (o.born && dist(o) < best.d) best = { id: o.id, d: dist(o) };
  return best.id !== MURMEL && best.d <= HEARING_RANGE ? best.id : MURMEL;
}
