// Who to draw (#218): the server sends every being on the island in a `beings` list. The page follows Murmel, with
// its camera, name tag, shadow and replay, and draws any others as plain creatures where they are. A server from
// before the list sends only `agent`, which is Murmel.
import { MURMEL } from '../../shared/beings';
import type { AgentState, BeingBody } from '../../shared/types';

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

/** A drawn creature's key: rebuilt only when its body's form changes. */
export const formKey = (a: AgentState): string => JSON.stringify(a.identity.form);
