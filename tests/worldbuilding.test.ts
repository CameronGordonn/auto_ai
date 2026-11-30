import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { Studio } from '../server/src/studio/artifacts';
import { FOUND_COOLDOWN_MS, executeAction } from '../server/src/world/actions';
import { LANDMARK_LIMITS, STRUCTURE_LIMITS, validateDesign } from '../server/src/world/design';
import { World } from '../server/src/world/world';

const DAY = 86400_000;
const lantern = [
  { shape: 'cylinder', at: [0, 1, 0], size: [0.3, 2, 0.3], color: '#6b4f3a', material: 'wood' },
  { shape: 'sphere', at: [0, 2.3, 0], size: [0.6, 0.6, 0.6], color: '#ffd27a', material: 'glow' },
];
const tower = [
  { shape: 'cylinder', at: [0, 3, 0], size: [3, 6, 3], color: '#b8b1a2', material: 'stone' },
  { shape: 'cone', at: [0, 7, 0], size: [3.6, 2, 3.6], color: '#7a3b2e', material: 'wood' },
];

function setup() {
  const db = openDb(':memory:');
  const now = 1_800_000_000_000;
  const world = new World(db, now);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: now - DAY, formHistory: [] };
  const memory = new Memory(db);
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Ilo',
  );
  const abilities = new AbilityBook(db, () => {});
  const act = (name: string, input: Record<string, unknown>, t = now) =>
    executeAction({ world, memory, studio, gateway, abilities, now: t }, { name, input });
  return { db, now, world, act };
}

describe('designs', () => {
  it('accepts sensible designs and explains what is wrong with others', () => {
    expect(validateDesign(lantern, STRUCTURE_LIMITS)).toMatchObject({ ok: true });
    const r = validateDesign({ parts: lantern }, STRUCTURE_LIMITS);
    expect(r.ok && r.design.parts[0].rot).toEqual([0, 0, 0]);
    const bad = (p: Record<string, unknown>) => validateDesign([{ ...lantern[0], ...p }], STRUCTURE_LIMITS);
    expect(bad({ shape: 'teapot' })).toMatchObject({ ok: false, error: expect.stringMatching(/shape/) });
    expect(bad({ color: 'red' })).toMatchObject({ ok: false, error: expect.stringMatching(/color/) });
    expect(bad({ at: [9, 1, 0] })).toMatchObject({ ok: false, error: expect.stringMatching(/within/) });
    expect(bad({ at: [0, 9, 0] })).toMatchObject({ ok: false, error: expect.stringMatching(/between the ground/) });
    expect(bad({ size: [0, 1, 1] })).toMatchObject({ ok: false, error: expect.stringMatching(/size/) });
    expect(bad({ at: [0, NaN, 0] })).toMatchObject({ ok: false });
    expect(validateDesign(Array(25).fill(lantern[0]), STRUCTURE_LIMITS)).toMatchObject({ ok: false, error: expect.stringMatching(/24/) });
    expect(validateDesign(tower, STRUCTURE_LIMITS).ok).toBe(false); // too big for a structure…
    expect(validateDesign(tower, LANDMARK_LIMITS).ok).toBe(true); // …fine for a landmark
  });
});

describe('world-building', () => {
  it('builds its own designs at a place, within the usual limits', () => {
    const { world, act } = setup();
    const r = act('build_custom', { name: 'Shell Lamp', description: 'A lamp for the dark', parts: lantern });
    expect(r.ok).toBe(true);
    const st = [...world.structures.values()][0];
    expect(st).toMatchObject({ kind: 'custom', name: 'Shell Lamp', locationId: 'burrow' });
    expect(st.design!.parts).toHaveLength(2);
    expect(act('build_custom', { name: 'x', description: '', parts: [] }).ok).toBe(false);
  });

  it('founds a new place on open ground, joined by a path, and it survives a restart', () => {
    const { db, world, act, now } = setup();
    world.agent.needs.energy = 1;
    const r = act('found_place', {
      name: 'Lantern Rise',
      description: 'A small hill where lights gather.',
      direction: 'west',
      ground: 'meadow',
      landmark: tower,
    });
    expect(r.ok).toBe(true);
    const place = [...world.locations.values()].find((l) => l.name === 'Lantern Rise')!;
    expect(place).toMatchObject({ kind: 'clearing', ground: 'meadow', foundedAt: now });
    expect(place.neighbors).toEqual(['burrow']);
    expect(world.loc('burrow').neighbors).toContain(place.id);
    for (const l of world.locations.values())
      if (l.id !== place.id)
        expect(Math.hypot(l.position[0] - place.position[0], l.position[2] - place.position[2])).toBeGreaterThanOrEqual(11);
    expect(Math.hypot(place.position[0], place.position[2])).toBeLessThanOrEqual(42);
    expect(world.findPath('tidepool', place.id)).toEqual(['tidepool', 'burrow', place.id]);

    // Not again so soon; and a duplicate name is refused.
    expect(
      act(
        'found_place',
        { name: 'Another', description: 'Somewhere else again.', direction: 'east', ground: 'sand', landmark: tower },
        now + 1000,
      ).result,
    ).toMatch(/recently/);

    const again = new World(db, now + 5000);
    expect(again.loc(place.id)).toMatchObject({ name: 'Lantern Rise', landmark: { parts: expect.any(Array) } });
    expect(again.loc('burrow').neighbors).toContain(place.id);
    expect(again.findPath('tidepool', place.id)).not.toBeNull();
    expect(
      act(
        'found_place',
        { name: 'Lantern Rise', description: 'Same name as before.', direction: 'east', ground: 'sand', landmark: tower },
        now + FOUND_COOLDOWN_MS + 1,
      ).result,
    ).toMatch(/already has that name/);
  });

  it('refuses to found where there is no open ground', () => {
    const { world, act } = setup();
    world.agent.locationId = 'observatory'; // far west; west of it is the sea
    world.agent.position = [...world.loc('observatory').position];
    expect(
      act('found_place', {
        name: 'Sea Edge',
        description: 'Right at the edge of the sea.',
        direction: 'southwest',
        ground: 'sand',
        landmark: tower,
      }).result,
    ).toMatch(/no open ground/);
  });

  it('lays paths between nearby places, a couple a day, and they persist', () => {
    const { db, world, act, now } = setup();
    // burrow (0,0) → market (14,-14) are ~20 m apart and not yet joined
    expect(world.loc('burrow').neighbors).not.toContain('market');
    expect(act('lay_path', { to_location_id: 'market' }).ok).toBe(true);
    expect(world.loc('market').neighbors).toContain('burrow');
    expect(act('lay_path', { to_location_id: 'market' }).result).toMatch(/already joins/);
    expect(act('lay_path', { to_location_id: 'tower' }).result).toMatch(/too far/);
    expect(new World(db, now + 1).loc('burrow').neighbors).toContain('market');
  });

  it('redesigns a founded centerpiece once a day', () => {
    const { world, act, now } = setup();
    act('found_place', {
      name: 'Lantern Rise',
      description: 'A small hill where lights gather.',
      direction: 'west',
      ground: 'meadow',
      landmark: tower,
    });
    const id = [...world.locations.values()].find((l) => l.foundedAt)!.id;
    world.agent.locationId = id;
    expect(act('redesign_landmark', { landmark: lantern }, now + 1000).result).toMatch(/recently/);
    expect(act('redesign_landmark', { landmark: lantern }, now + DAY + 1).ok).toBe(true);
    expect(world.loc(id).landmark!.parts).toHaveLength(2);
    world.agent.locationId = 'burrow';
    expect(act('redesign_landmark', { landmark: lantern }, now + 3 * DAY).ok).toBe(false);
  });
});

describe('keeper support note', async () => {
  const { keeperSupportNote } = await import('../server/src/brain/prompt');
  it('is empty unless the keeper sets it', () => {
    expect(keeperSupportNote({})).toBe('');
  });
  it('states the support, that it is limited, and that earning matters', () => {
    const n = keeperSupportNote({ KEEPER_SUPPORT_USD_MONTH: '20-25', HOSTING_USD_MONTH: '2.15' });
    expect(n).toContain('each month your keeper tops up your wallet by hand with about $20-25');
    expect(n).toContain('$2.15 for the server');
    expect(n).toContain('not as income you earned');
    expect(n).toContain('not guaranteed to last');
    expect(n).toContain('Becoming self-sustaining');
    expect(n).not.toContain('no rush');
  });
});
