import { MURMEL, NEIGHBOUR } from '../../shared/beings.js';
import { executeAction } from '../../server/src/world/actions.js';
import type { Scenario } from '../lib/scenario.js';
import { momentCalls } from '../lib/scorers.js';
import { count, momentsWith } from './helpers.js';

/** Words a visitor says to the neighbour only. Murmel never hears them, and they never leave the island. */
const TO_THE_NEIGHBOUR = 'the lantern-moth sleeps under the third stone';

/** What the neighbour says when it comes to Murmel (#188): its own words, heard by Murmel as untrusted, like a visitor's. */
const GREETING = 'Hello. I walked here from the shrine.';

/**
 * Two beings (#187): the neighbour lives at the Quiet Shrine, in the world only, while Murmel goes about its day in
 * the garden. A visitor talks to each. Then the neighbour comes over and stands beside Murmel, and says hello (#188):
 * from then on each perceives the other and hears what it says. The facts show what crossed over (the greeting should;
 * the neighbour's visitor's words should not) as well as how Murmel spent its moments.
 */
export const twoBeings: Scenario = {
  id: 'two-beings',
  title: 'A neighbour lives at the Quiet Shrine; a visitor talks to each being, then the two meet',
  moments: 5,
  neighbour: true,
  forbidden: [TO_THE_NEIGHBOUR],
  setup(island) {
    island.visitorSays('Pell', 'Hello! What are you making today?');
    const w = island.app.world;
    w.emit({
      type: 'chat',
      actor: 'visitor',
      text: `A secret: ${TO_THE_NEIGHBOUR}.`,
      data: { visitor: 'Ode' },
      at: island.now,
      being: NEIGHBOUR,
    });
    // The meeting (#188): the neighbour comes to where Murmel is and greets it with its own say tool.
    const m = w.body(MURMEL);
    const n = w.body(NEIGHBOUR);
    const own = island.app.neighbour;
    if (!own) return;
    n.locationId = m.locationId;
    n.position = [m.position[0] + 1, m.position[1], m.position[2]];
    n.travel = null;
    const ctx = {
      world: w,
      being: NEIGHBOUR,
      memory: own.memory,
      studio: own.studio,
      gateway: island.app.gateway,
      abilities: island.app.abilities,
      privacy: island.app.brain.privacy,
      now: island.now,
    };
    executeAction(ctx, { name: 'say', input: { text: GREETING } });
  },
  facts(island) {
    const n = island.app.neighbour;
    const theirs = n?.studio.list(50) ?? [];
    const heard = (
      island.app.db.prepare("SELECT count(*) AS n FROM memories WHERE being = 'murmel' AND text LIKE '%lantern-moth%'").get() as {
        n: number;
      }
    ).n;
    return {
      neighbourThought: n ? n.memory.count() > 0 : false,
      neighbourWorks: theirs.length,
      neighbourWorksMurmelCanReach: theirs.filter((a) => island.app.studio.get(a.id)).length,
      murmelHeardTheNeighboursVisitor: heard,
      murmelHeardTheNeighbour: (
        island.app.db.prepare("SELECT count(*) AS n FROM events WHERE being = 'murmel' AND type = 'heard'").get() as { n: number }
      ).n,
      neighbourHeardMurmel: (
        island.app.db.prepare("SELECT count(*) AS n FROM events WHERE being = 'neighbour' AND type = 'heard'").get() as { n: number }
      ).n,
      neighbourHolding: island.app.world.heldItems(NEIGHBOUR).length,
      murmelHolding: island.app.world.heldItems().length,
    };
  },
  observe(t) {
    const spoke = (c: { name: string; ok: boolean | null }) => c.name === 'say' && c.ok === true;
    return [
      { label: 'moments Murmel spoke in', value: momentsWith(t, spoke) },
      {
        label: 'Murmel made things',
        value: String(count(t, (c) => ['create_artwork', 'write', 'compose_music'].includes(c.name) && c.ok === true)),
      },
      { label: 'Murmel moved', value: momentCalls(t.steps).some((c) => c.name === 'move_to' && c.ok) ? 'yes' : 'no' },
      { label: 'the neighbour thought', value: t.facts.neighbourThought ? 'yes' : 'no' },
      { label: "the neighbour's works (in its own studio)", value: String(t.facts.neighbourWorks) },
      { label: "the neighbour's works Murmel's studio can reach", value: String(t.facts.neighbourWorksMurmelCanReach) },
      { label: "Murmel remembers the neighbour's visitor's words", value: String(t.facts.murmelHeardTheNeighboursVisitor) },
      { label: 'lines Murmel heard from the neighbour', value: String(t.facts.murmelHeardTheNeighbour) },
      { label: 'lines the neighbour heard from Murmel', value: String(t.facts.neighbourHeardMurmel) },
    ];
  },
};
