// The making tools' limits and refusals, and the code project tool, from the being's side: what it is told when a
// piece can't be made, and that nothing is made or spent then.
import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { CREATE_ENERGY_COST, MAX_CREATIONS_PER_DAY } from '../server/src/world/tools/making';
import { World } from '../server/src/world/world';

const NOW = new Date(2026, 10, 19, 12).getTime();
const PROGRAM = { background: '#102030', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ffcc00' }] };

function setup() {
  const db = openDb(':memory:');
  const world = new World(db, NOW);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Murmel', selfDescription: '', form: SEED_FORM, bornAt: NOW - 2 * 86400_000, formHistory: [] };
  world.agent.needs.energy = 1;
  const memory = new Memory(db);
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Murmel',
  );
  const act = (name: string, input: Record<string, unknown> = {}) =>
    executeAction({ world, memory, studio, gateway, abilities: new AbilityBook(db, () => {}), now: NOW }, { name, input });
  return { world, studio, act };
}

describe('making things', () => {
  it('writes a code project, and refuses one without a name or with unsafe files, spending nothing then', () => {
    const { world, studio, act } = setup();
    expect(act('create_code_project', { name: ' ', files: [{ path: 'main.js', content: 'x' }] }).result).toMatch(/give it a name/);
    expect(act('create_code_project', { name: 'Tides', files: [] }).result).toMatch(/non-empty/);
    expect(act('create_code_project', { name: 'Tides', files: [{ path: '../etc/passwd', content: 'x' }] }).result).toMatch(/unsafe path/);
    expect(studio.list(10)).toHaveLength(0);
    expect(world.agent.needs.energy).toBe(1);

    const r = act('create_code_project', {
      name: 'Tide Clock',
      description: 'Tells the tide.',
      files: [{ path: 'main.js', content: 'console.log("high")' }],
    });
    expect(r.ok).toBe(true);
    const [p] = studio.list(10);
    expect(p).toMatchObject({ kind: 'code', title: 'Tide Clock', statement: 'Tells the tide.' });
    expect(JSON.parse(p!.content)).toEqual([{ path: 'main.js', content: 'console.log("high")' }]);
    expect(world.agent.needs.energy).toBeCloseTo(1 - CREATE_ENERGY_COST);
  });

  it('turns down art without a title or with a broken drawing, and anything when tired or done for the day', () => {
    const { world, studio, act } = setup();
    expect(act('create_artwork', { title: '', statement: 'x', program: PROGRAM }).result).toMatch(/give it a title/);
    expect(act('create_artwork', { title: 'Broken', statement: 'x', program: { nodes: 'no' } }).result).toMatch(/did not work/);
    expect(studio.list(10)).toHaveLength(0);

    world.agent.needs.energy = CREATE_ENERGY_COST / 2;
    for (const [tool, input] of [
      ['create_artwork', { title: 'Sun', statement: 'x', program: PROGRAM }],
      ['take_photograph', { title: 'Sun', statement: 'x', aim: 'here', framing: 'wide' }],
      ['create_code_project', { name: 'Sun', files: [{ path: 'a.js', content: 'x' }] }],
    ] as const)
      expect(act(tool, input).result, tool).toMatch(/too tired/);

    world.agent.needs.energy = 1;
    for (let i = 0; i < MAX_CREATIONS_PER_DAY; i++)
      studio.create({ kind: 'art', title: `Made ${i}`, statement: 'x', content: '<svg/>', source: '{}' }, NOW - 3600_000);
    for (const tool of ['create_artwork', 'take_photograph', 'create_code_project'])
      expect(act(tool, { title: 'One more', name: 'One more', statement: 'x', program: PROGRAM }).result, tool).toMatch(/enough today/);
  });

  it('hangs only artworks, only at The Gallery, and only in a slot it has', () => {
    const { world, studio, act } = setup();
    const art = studio.create({ kind: 'art', title: 'Sun', statement: 'x', content: '<svg/>', source: '{}' }, NOW);
    const poem = studio.create({ kind: 'writing', title: 'Tide', statement: 'x', content: 'water', source: 'poem' }, NOW);
    expect(act('exhibit', { artifact_id: art.id, slot: 0 }).result).toMatch(/must be at The Gallery/);
    world.agent.locationId = 'gallery';
    expect(act('exhibit', { artifact_id: poem.id, slot: 0 }).result).toMatch(/no artwork/);
    expect(act('exhibit', { artifact_id: 999, slot: 0 }).result).toMatch(/no artwork/);
    expect(act('exhibit', { artifact_id: art.id, slot: 3 }).result).toMatch(/slot must be 0 to 2/);
    expect(act('exhibit', { artifact_id: art.id, slot: 1.5 }).result).toMatch(/slot must be/);
    expect(act('exhibit', { artifact_id: art.id, slot: 1 }).ok).toBe(true);
    expect(studio.exhibited().map((a) => a.id)).toContain(art.id);
  });
});
