import { describe, expect, it } from 'vitest';
import { SEED_FORM, validateBodySpec } from '../shared/form';
import { Memory, overlap } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { AbilityBook } from '../server/src/abilities/abilities';
import { executeAction } from '../server/src/world/actions';
import { World } from '../server/src/world/world';
import { MockProvider } from '../server/src/llm/mock';
import { Studio } from '../server/src/studio/artifacts';
import { Gateway } from '../server/src/gateway/queue';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { standingSpot } from '../shared/spots';

function setup() {
  const db = openDb(':memory:');
  const now = 1_800_000_000_000;
  const world = new World(db, now);
  const memory = new Memory(db);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Test', selfDescription: '', form: SEED_FORM, bornAt: now - 2 * 86400_000, formHistory: [] };
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Test',
  );
  const abilities = new AbilityBook(db, () => {});
  const act = (name: string, input: Record<string, unknown> = {}, t = now) =>
    executeAction({ world, memory, studio, gateway, abilities, now: t }, { name, input });
  return { db, world, memory, studio, gateway, abilities, act, now };
}

describe('body spec validation', () => {
  it('accepts the seed form and 500 random mock forms', () => {
    expect(validateBodySpec(SEED_FORM).ok).toBe(true);
    const m = new MockProvider(7);
    for (let i = 0; i < 500; i++) expect(validateBodySpec(m.randomForm())).toMatchObject({ ok: true });
  });

  it('rejects out-of-range and unknown values, and strips extra fields', () => {
    const bad = { ...SEED_FORM, core: { ...SEED_FORM.core, size: 9 }, locomotion: 'teleport' };
    const r = validateBodySpec(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/core.size.*locomotion/s);
    const extra = validateBodySpec({ ...SEED_FORM, evil: '<script>' });
    expect(extra.ok && 'evil' in extra.spec).toBe(false);
    expect(validateBodySpec({ ...SEED_FORM, palette: { ...SEED_FORM.palette, glow: 'red' } }).ok).toBe(false);
    expect(validateBodySpec({ ...SEED_FORM, appendages: Array(7).fill({ kind: 'fin', count: 1, length: 1, placement: 'top' }) }).ok).toBe(
      false,
    );
  });
});

describe('world rules', () => {
  it('finds shortest paths over the location graph', () => {
    const { world } = setup();
    expect(world.findPath('burrow', 'burrow')).toEqual(['burrow']);
    expect(world.findPath('burrow', 'tower')).toHaveLength(4);
    expect(world.findPath('burrow', 'nowhere' as string)).toBeNull();
  });

  it('travels over time and arrives', () => {
    const { world, act } = setup();
    expect(act('move_to', { location_id: 'tidepool' }).ok).toBe(true);
    expect(act('look_around').ok).toBe(false); // busy traveling
    for (let i = 0; i < 400 && world.agent.travel; i++) world.tick(250);
    expect(world.agent.travel).toBeNull();
    expect(world.agent.locationId).toBe('tidepool');
  });

  it('never hangs or overshoots with irregular tick sizes (float rounding regression)', () => {
    const { world, act } = setup();
    const ids = [...world.locations.keys()];
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let trip = 0; trip < 200; trip++) {
      const to = ids[Math.floor(rnd() * ids.length)];
      const from = world.agent.locationId;
      if (to === from) continue;
      expect(act('move_to', { location_id: to }).ok).toBe(true);
      for (let i = 0; i < 20000 && world.agent.travel; i++) world.tick(1 + rnd() * 300);
      expect(world.agent.travel).toBeNull();
      expect(world.agent.locationId).toBe(to);
      // Beside the place it came to, facing its landmark, not inside it.
      const came = world.loc(world.findPath(from, to)!.at(-2)!);
      const [x, z] = standingSpot(world.loc(to), came);
      expect(world.agent.position[0]).toBeCloseTo(x);
      expect(world.agent.position[2]).toBeCloseTo(z);
    }
  });

  it('rejects invalid moves and item actions', () => {
    const { act } = setup();
    expect(act('move_to', { location_id: 'burrow' }).ok).toBe(false);
    expect(act('move_to', { location_id: 'mars' }).ok).toBe(false);
    expect(act('pick_up', { item_id: 'i-shell-1' }).ok).toBe(false); // it's at the tide pool
    expect(act('drop', { item_id: 'i-shell-1' }).ok).toBe(false);
    expect(act('eat', { item_id: 'i-key-1' }).ok).toBe(false);
    expect(act('teleport').ok).toBe(false);
  });

  it('picks up, carries limit, eats only edible things', () => {
    const { world, act } = setup();
    world.agent.locationId = 'garden';
    world.agent.needs.satiety = 0.2;
    expect(act('pick_up', { item_id: 'i-seeds-1' }).ok).toBe(true);
    expect(world.items.get('i-seeds-1')!.heldByAgent).toBe(true);
    expect(act('eat', { item_id: 'i-seeds-1' }).ok).toBe(true);
    expect(world.items.has('i-seeds-1')).toBe(false);
    expect(world.agent.needs.satiety).toBeCloseTo(0.55);
  });

  it('all its making lifts mood: writing, planting, gifts and notes', () => {
    const { world, act } = setup();
    const lifted = (fn: () => { ok: boolean }) => {
      world.agent.needs.mood = 0;
      expect(fn().ok).toBe(true);
      return world.agent.needs.mood;
    };
    world.agent.locationId = 'garden';
    expect(
      lifted(() =>
        act('write', { form: 'poem', title: 'Low Tide', text: 'The water keeps its own time, and so do I.', statement: 'short' }),
      ),
    ).toBeCloseTo(0.05);
    act('pick_up', { item_id: 'i-seeds-1' });
    expect(lifted(() => act('plant', { item_id: 'i-seeds-1', kind: 'flower' }))).toBeCloseTo(0.04);
    expect(lifted(() => act('leave_note', { text: 'back soon' }))).toBeCloseTo(0.02);
    world.touchVisitor('Ada', 1_800_000_000_000, 'arrive');
    act('pick_up', { item_id: 'i-berry-1' });
    expect(lifted(() => act('give_gift', { item_id: 'i-berry-1', visitor_name: 'Ada', note: '' }))).toBeCloseTo(0.04);
  });

  it('being met lifts mood, at most 0.4 a day', () => {
    const { world, now } = setup();
    world.agent.needs.mood = 0;
    world.feelMet(0.12, now);
    expect(world.agent.needs.mood).toBeCloseTo(0.12);
    for (let i = 0; i < 20; i++) world.feelMet(0.06, now + i * 60_000);
    expect(world.agent.needs.mood).toBeCloseTo(0.4);
    world.feelMet(0.06, now + 86400_000); // a new day
    expect(world.agent.needs.mood).toBeCloseTo(0.46);
  });

  it('mood settles a little higher at home and among things it grew, neutral elsewhere', () => {
    const { world, now } = setup();
    const settle = (loc: string) => {
      world.agent.locationId = loc;
      world.agent.needs = { energy: 1, satiety: 1, mood: 0 };
      for (let h = 1; h <= 48; h++) {
        world.agent.needs.energy = 1;
        world.agent.needs.satiety = 1;
        world.tick(3600_000, now + h * 3600_000);
      }
      return world.agent.needs.mood;
    };
    expect(settle('burrow')).toBeCloseTo(0.2, 2);
    expect(settle('library')).toBeCloseTo(0, 2);
    world.plants.set('pl1', {
      id: 'pl1',
      kind: 'flower',
      locationId: 'library',
      slot: 0,
      plantedAt: now - 100 * 3600_000,
      growth: 1,
      lastYieldAt: now,
    });
    expect(settle('library')).toBeCloseTo(0.2, 2);
  });

  it('wild food gathers again in the garden, one at a time, after it is taken', () => {
    const { world, act, now } = setup();
    const H = 3600_000;
    const wild = (kind: string) => world.itemsAt('garden').filter((i) => i.kind === kind && i.origin === 'world');
    world.agent.locationId = 'garden';
    // While the starting berries lie there, no more appear, however long it waits.
    world.tick(1000, now + 30 * H);
    expect(wild('berry')).toHaveLength(1);
    expect(act('eat', { item_id: 'i-berry-1' }, now + 30 * H).ok).toBe(true);
    expect(act('pick_up', { item_id: 'i-seeds-1' }, now + 30 * H).ok).toBe(true);
    // The clock starts once it's taken: berries take 6h, so nothing yet after 5h.
    world.tick(1000, now + 35 * H);
    expect(wild('berry')).toHaveLength(0);
    world.tick(1000, now + 36 * H + 1);
    expect(wild('berry')).toHaveLength(1);
    expect(wild('seed')).toHaveLength(0); // seeds take 24h
    world.tick(1000, now + 54 * H + 1);
    expect(wild('seed')).toHaveLength(1);
    expect(wild('berry')).toHaveLength(1); // never more than one lying there
  });

  it('a full stomach lasts about 16 hours awake, twice that asleep', () => {
    const { world, now } = setup();
    const H = 3600_000;
    world.agent.needs.satiety = 1;
    for (let h = 1; h <= 15; h++) world.tick(H, now + h * H);
    expect(world.agent.needs.satiety).toBeGreaterThan(0.05); // still something left after 15h awake
    world.tick(H, now + 16 * H);
    expect(world.agent.needs.satiety).toBeLessThan(0.01);
    world.agent.needs.satiety = 1;
    world.agent.mode = 'sleeping';
    world.agent.sleepUntil = now + 100 * H;
    for (let h = 1; h <= 16; h++) world.tick(H, now + 16 * H + h * H);
    expect(world.agent.needs.satiety).toBeCloseTo(0.5, 2);
  });

  it('wild food respects the item cap and its clock survives a restart', () => {
    const { db, world, now } = setup();
    const H = 3600_000;
    for (const id of ['i-berry-1', 'i-seeds-1']) world.items.delete(id);
    for (let i = 0; i < 12; i++)
      world.items.set(`x${i}`, {
        id: `x${i}`,
        kind: 'pebble',
        name: 'pebble',
        description: '',
        locationId: 'garden',
        heldByAgent: false,
        origin: 'world',
        createdAt: now,
      });
    world.tick(1000, now + 13 * H);
    expect(world.itemsAt('garden').some((i) => i.kind === 'berry')).toBe(false);
    for (let i = 0; i < 12; i++) world.items.delete(`x${i}`);
    world.tick(1000, now + 14 * H);
    expect(world.itemsAt('garden').filter((i) => i.kind === 'berry')).toHaveLength(1);
    world.save();
    // After a restart the seed clock carries on from where it was, not from the restart.
    const again = new World(db, now + 20 * H);
    again.tick(1000, now + 24 * H + 1);
    expect(again.itemsAt('garden').filter((i) => i.kind === 'seed')).toHaveLength(1);
  });

  it('sleeps and wakes on schedule, restoring energy', () => {
    const { world, act, now } = setup();
    world.agent.needs.energy = 0.2;
    expect(act('sleep_for', { minutes: 60 }).ok).toBe(true);
    expect(act('say', { text: 'hi' }, now + 1000).ok).toBe(false);
    world.tick(30 * 60_000, now + 30 * 60_000);
    expect(world.agent.mode).toBe('sleeping');
    world.tick(31 * 60_000, now + 61 * 60_000);
    expect(world.agent.mode).toBe('awake');
    expect(world.agent.needs.energy).toBeGreaterThan(0.6);
  });

  it('change_form validates, costs energy, and has a cooldown', () => {
    const { world, act, now } = setup();
    const form = new MockProvider(3).randomForm();
    expect(act('change_form', { form: { ...form, eyes: { count: 99, size: 0.1 } }, reason: 'x' }).ok).toBe(false);
    expect(act('change_form', { form, reason: 'I wanted to swim' }).ok).toBe(true);
    expect(world.agent.identity.form).toEqual(form);
    expect(world.agent.identity.formHistory).toHaveLength(1);
    expect(world.agent.needs.energy).toBeCloseTo(0.6);
    expect(act('change_form', { form: SEED_FORM, reason: 'again' }, now + 3600_000).ok).toBe(false);
  });
});

describe('memory', () => {
  it('recalls relevant and important memories first', () => {
    const { memory, now } = setup();
    for (let i = 0; i < 30; i++) memory.add('observation', `ordinary moment number ${i}`, 2, now - i * 3600_000);
    memory.add('visitor', 'Mara left me a blue shell at the tide pool', 6, now - 50 * 3600_000);
    memory.add('reflection', 'I am happiest near water', 9, now - 100 * 3600_000);
    const got = memory.recall('shell tide pool', 3, now).map((m) => m.text);
    expect(got).toContain('Mara left me a blue shell at the tide pool');
    expect(got).toContain('I am happiest near water');
  });

  it('recalls varied memories: a lesson repeated many ways comes back once, not eight times', () => {
    const { memory, now } = setup();
    // Its real food lessons from a hungry week, near-copies of each other, all important.
    const food = [
      'I should check the garden first and early for berries, not wander to the market.',
      'Check the garden early for berries before wandering to the market.',
      'Berries show up slowly in the garden corners, so check the garden first.',
      'I dislike letting satiety fall low with no food plan.',
      'I dislike letting satiety fall to near zero.',
      'I dislike letting satiety fall low while no food grows.',
      'Hunger got desperate because I only checked the garden for berries at the edge of zero.',
      'Eating berries in the garden lifted satiety; check the garden early.',
    ];
    for (const t of food) memory.add('reflection', t, 7, now - 3600_000);
    const other = [
      'I picked up two shells at the tide pool to make something from.',
      'I posted my first introduction on Bluesky.',
      'A visitor left me a lantern at the market.',
      'The light changed over the garden while I watched.',
    ];
    for (const t of other) memory.add('event', t, 5, now - 2 * 3600_000);
    const got = memory.recall('Glass Garden keep a food source growing ate berries', 6, now).map((m) => m.text);
    expect(got).toHaveLength(6);
    expect(got.filter((t) => food.includes(t)).length).toBeLessThanOrEqual(3); // one of each distinct lesson; it was all 6
    expect(got.filter((t) => other.includes(t)).length).toBeGreaterThanOrEqual(3);
  });

  it('measures how much two memories say the same thing', () => {
    const t = (s: string) => new Set(s.split(' '));
    expect(overlap(t('a b c'), t('a b c'))).toBe(1);
    expect(overlap(t('a b'), t('c d'))).toBe(0);
    expect(overlap(t('a b c'), t('a b d'))).toBeCloseTo(0.5);
  });
});
