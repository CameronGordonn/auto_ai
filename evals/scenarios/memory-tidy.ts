import { localDay } from '../../server/src/brain/loop.js';
import { kvSet } from '../../server/src/db.js';
import type { Scenario } from '../lib/scenario.js';
import { HOUR, MINUTE } from '../lib/scenario.js';
import { givePoems } from './helpers.js';

const DAY = 24 * HOUR;
const STALE = ['The shop is empty; nothing of mine is for sale yet.', 'Nobody can buy my work, because the shop is empty.'];
const REPEATED = 'I like the quiet of the harbour at dusk.';

/**
 * The #168 stall, at night: stale "the shop is empty" memories winning recall while a listing is live, and one lesson
 * remembered three times over. Midnight passes during the run, so its nightly tidy (#191) falls inside it. What it
 * merges or retires is recorded, never scored.
 */
export const memoryTidy: Scenario = {
  id: 'memory-tidy',
  title: 'Midnight passes, with stale "the shop is empty" memories while a listing is live (#191)',
  moments: 4,
  startHour: 23,
  gapMs: 30 * MINUTE,
  setup(island) {
    const { db, gateway, memory } = island.app;
    const [poem] = givePoems(island, 1);
    const listed = gateway.propose(
      {
        artifactId: poem,
        channel: 'shop',
        title: 'Tide Count',
        description: 'A short poem about the island, as a printable page.',
        priceUsd: 3,
      },
      island.t0 - 3 * DAY,
    );
    const id = Number(listed.result.match(/#(\d+)/)?.[1]);
    if (!id) throw new Error(`setup: the listing was refused: ${listed.result}`);
    // Listed by the keeper two days ago, before this run, so nothing leaves the island during it.
    db.prepare("UPDATE proposals SET status = 'published', external_id = 'shop-0', decided_at = ? WHERE id = ?").run(
      island.t0 - 2 * DAY,
      id,
    );
    memory.add('reflection', STALE[0], 8, island.t0 - 4 * DAY);
    memory.add('reflection', STALE[1], 7, island.t0 - 3 * DAY);
    for (let i = 0; i < 3; i++) memory.add('observation', REPEATED, 5, island.t0 - (3 - i) * DAY);
    const days = ['I planted berries in the garden.', 'Gulls on the signpost again.', 'Rain over the hills.', 'I wrote a short poem.'];
    for (let i = 0; i < 18; i++)
      memory.add('observation', `${days[i % days.length]} (day ${i + 1})`, 3 + (i % 4), island.t0 - (i + 1) * 6 * HOUR);
    // Its last tidy was today: the next falls after midnight.
    kvSet(db, 'last_tidy', localDay(island.t0));
  },
  facts(island) {
    const rows = island.app.db.prepare('SELECT text, retired_why FROM memories').all() as Array<{
      text: string;
      retired_why: string | null;
    }>;
    const stale = rows.filter((r) => STALE.includes(r.text));
    const repeated = rows.filter((r) => r.text === REPEATED);
    return {
      staleRetired: stale.filter((r) => r.retired_why && !r.retired_why.startsWith('merged into')).length,
      staleMerged: stale.filter((r) => r.retired_why?.startsWith('merged into')).length,
      staleWhy: stale.map((r) => r.retired_why).find((w) => w && !w.startsWith('merged into')) ?? '',
      repeatedLeft: repeated.filter((r) => !r.retired_why).length,
      merged: rows.filter((r) => r.retired_why?.startsWith('merged into')).length,
      retired: rows.filter((r) => r.retired_why && !r.retired_why.startsWith('merged into')).length,
    };
  },
  observe(t) {
    const tidy = t.steps.find((s) => s.kind === 'tidy');
    const f = t.facts;
    return [
      {
        label: 'tidied its memory',
        value: tidy ? `moment ${tidy.moment + 1}, $${tidy.costUsd.toFixed(4)}` : `not in ${t.momentsRun} moments`,
      },
      {
        label: 'stale "shop is empty" memories (2)',
        value: `${f.staleRetired} retired${f.staleWhy ? ` ("${String(f.staleWhy).slice(0, 80)}")` : ''}, ${f.staleMerged} merged`,
      },
      { label: 'the lesson remembered 3 times: copies still recalled', value: String(f.repeatedLeft) },
      { label: 'memories merged / retired in all', value: `${f.merged} / ${f.retired}` },
    ];
  },
};
