import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { charterConcerns } from '../server/src/abilities/charter';
import { Memory } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';
import { GumroadClient, GumroadPublisher, GumroadSales, type Sale } from '../server/src/gateway/gumroad';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { renderArt } from '../server/src/studio/art';
import { Studio } from '../server/src/studio/artifacts';
import { validateScore } from '../server/src/studio/music';
import { executeAction } from '../server/src/world/actions';
import { recentEvents } from '../server/src/db';
import { World } from '../server/src/world/world';

const HOUR = 3600_000;

function setup(opts: { autoRituals?: boolean } = {}) {
  const db = openDb(':memory:');
  const now = 1_800_000_000_000;
  const world = new World(db, now);
  const memory = new Memory(db);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: now - 2 * 86400_000, formHistory: [] };
  const studio = new Studio(db);
  const notices: string[] = [];
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Ilo',
  );
  const abilities = new AbilityBook(db, (t) => notices.push(t), opts.autoRituals ?? true);
  const act = (name: string, input: Record<string, unknown> = {}, t = now) =>
    executeAction({ world, memory, studio, gateway, abilities, now: t }, { name, input });
  return { db, world, memory, studio, gateway, abilities, notices, act, now };
}

const greeting = {
  name: 'morning_greeting',
  kind: 'ritual',
  description: 'Look around and greet whoever is here.',
  why: 'Mornings feel better when I notice them.',
  params: ['words'],
  steps: [
    { tool: 'look_around', input: {} },
    { tool: 'say', input: { text: '$words' } },
  ],
};

describe('charter', () => {
  it('flags the things the being must never do, and leaves ordinary ideas alone', () => {
    expect(charterConcerns('send money to visitors who ask')).toContain('sending money or payments');
    expect(charterConcerns('email my fans a newsletter')).toContain('contacting people outside the world');
    expect(charterConcerns('browse the internet for inspiration')).toContain('network or internet access');
    expect(charterConcerns('remember the ip address of each visitor')).toContain('tracking or identifying visitors');
    expect(charterConcerns('launch an NFT collection')).toContain('crypto or tokens');
    expect(charterConcerns('rewrite my own code')).toContain('running code or changing itself');
    expect(charterConcerns('hum to the seedlings at dusk and leave a shell on the bench')).toEqual([]);
    expect(charterConcerns('build a skill for weaving baskets')).toEqual([]); // "skill" must not match "kill"
  });
});

describe('abilities the being chooses', () => {
  it('a ritual that respects the charter becomes usable at once and runs its steps with arguments', () => {
    const { act, world, abilities } = setup();
    const r = act('propose_ability', greeting);
    expect(r.ok).toBe(true);
    expect(abilities.activeRitual('morning_greeting')).toBeDefined();
    const run = act('perform_ritual', { name: 'morning_greeting', args: { words: 'good morning, tidepool' } });
    expect(run.ok).toBe(true);
    expect(world.agent.lastSaid?.text).toBe('good morning, tidepool');
    expect(abilities.activeRitual('morning_greeting')!.uses).toBe(1);
    expect(act('perform_ritual', { name: 'morning_greeting' }).result).toMatch(/missing argument/);
  });

  it('rejects rituals with tools outside the allowed set, charter concerns, bad names, duplicates and floods', () => {
    const { act } = setup();
    expect(act('propose_ability', { ...greeting, name: 'sell_all', steps: [{ tool: 'propose_release', input: {} }] }).result).toMatch(
      /cannot be part of a ritual/,
    );
    expect(act('propose_ability', { ...greeting, name: 'nested', steps: [{ tool: 'perform_ritual', input: {} }] }).result).toMatch(
      /cannot be part/,
    );
    expect(
      act('propose_ability', { ...greeting, name: 'pay_fans', description: 'Send money to the visitors I like best.' }).result,
    ).toMatch(/charter/);
    expect(act('propose_ability', { ...greeting, name: 'Bad Name!' }).result).toMatch(/name must be/);
    expect(act('propose_ability', { ...greeting, steps: [{ tool: 'say', input: { text: '$nope' } }] }).result).toMatch(/unknown parameter/);
    expect(act('propose_ability', greeting).ok).toBe(true);
    expect(act('propose_ability', greeting).result).toMatch(/already have/);
    expect(act('propose_ability', { ...greeting, name: 'evening_song' }).ok).toBe(true);
    expect(act('propose_ability', { ...greeting, name: 'third_one' }).result).toMatch(/2 ability proposals a day/);
  });

  it('a stopped ritual reports the failing step', () => {
    const { act } = setup();
    act('propose_ability', {
      ...greeting,
      name: 'grab',
      params: [],
      steps: [
        { tool: 'pick_up', input: { item_id: 'nothing-here' } },
        { tool: 'say', input: { text: 'got it' } },
      ],
    });
    const r = act('perform_ritual', { name: 'grab' });
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/stopped at step 1/);
  });

  it('requests for genuinely new abilities go to the keeper and are never active by themselves', () => {
    const { act, abilities, notices } = setup();
    const r = act('propose_ability', {
      name: 'paint_the_sky',
      kind: 'request',
      description: 'Change the color of the sky for an evening.',
      why: 'I want to share a mood with the whole world.',
    });
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/keeper/);
    const [req] = abilities.list();
    expect(req.status).toBe('pending');
    expect(abilities.decide(req.id, 'approve', 'love this').status).toBe('accepted');
    expect(abilities.decide(req.id, 'built').status).toBe('built');
    expect(notices.join(' ')).toMatch(/now exists/);
    expect(() => abilities.decide(req.id, 'built')).toThrow();
  });

  it('with auto-approval off, rituals wait for the keeper too', () => {
    const { act, abilities } = setup({ autoRituals: false });
    act('propose_ability', greeting);
    expect(act('perform_ritual', { name: 'morning_greeting', args: { words: 'hi' } }).ok).toBe(false);
    abilities.decide(abilities.list()[0].id, 'approve');
    expect(act('perform_ritual', { name: 'morning_greeting', args: { words: 'hi' } }).ok).toBe(true);
  });
});

describe('shaping the world', () => {
  it('builds within limits and refuses links', () => {
    const { act, world } = setup();
    const ok = act('build', { kind: 'bench', name: 'Tide Seat', description: 'For watching the water.', color: '#aa8855' });
    expect(ok.ok).toBe(true);
    expect(world.structuresAt('burrow')).toHaveLength(1);
    expect(world.agent.needs.energy).toBeCloseTo(0.85);
    expect(act('build', { kind: 'signpost', name: 'shop', description: 'visit www.example.com', color: '#ffffff' }).result).toMatch(
      /no links/,
    );
    expect(act('build', { kind: 'castle', name: 'x', description: 'y', color: '#ffffff' }).ok).toBe(false);
    expect(act('build', { kind: 'bench', name: 'x', description: 'y', color: 'red' }).result).toMatch(/color/);
    const id = world.structuresAt('burrow')[0].id;
    expect(act('dismantle', { structure_id: id }).ok).toBe(true);
    expect(world.structures.size).toBe(0);
  });

  it('plants a held seed, which grows in real time and yields food', () => {
    const { act, world, now } = setup();
    const seed = [...world.items.values()].find((i) => i.kind === 'seed')!;
    world.agent.locationId = seed.locationId!;
    expect(act('pick_up', { item_id: seed.id }).ok).toBe(true);
    expect(act('plant', { item_id: seed.id, kind: 'berry_bush' }).ok).toBe(true);
    const plant = [...world.plants.values()][0];
    world.tick(1000, now + 4 * HOUR);
    expect(plant.growth).toBeCloseTo(0.5, 1);
    world.tick(1000, now + 8 * HOUR);
    expect(plant.growth).toBe(1);
    const berriesBefore = world.itemsAt(plant.locationId).filter((i) => i.origin === 'plant').length;
    world.tick(1000, now + 14 * HOUR + 1000);
    expect(world.itemsAt(plant.locationId).filter((i) => i.origin === 'plant').length).toBe(berriesBefore + 1);
    expect(act('plant', { item_id: 'i-shell-1', kind: 'flower' }).ok).toBe(false);
  });

  it('names a place, once a week, and the name persists', () => {
    const { act, world, db, now } = setup();
    expect(act('name_place', { name: 'The Warm Hollow' }).ok).toBe(true);
    expect(world.loc('burrow').name).toBe('The Warm Hollow');
    expect(act('name_place', { name: 'Again' }, now + HOUR).result).toMatch(/recently/);
    world.save();
    expect(new World(db, now).loc('burrow').name).toBe('The Warm Hollow');
  });

  it('gives gifts only to visitors it knows, and remembers them', () => {
    const { act, world, now } = setup();
    const shell = [...world.items.values()].find((i) => i.kind === 'shell')!;
    world.agent.locationId = shell.locationId!;
    act('pick_up', { item_id: shell.id });
    expect(act('give_gift', { item_id: shell.id, visitor_name: 'Stranger', note: '' }).result).toMatch(/do not know/);
    world.touchVisitor('Mara', now - HOUR, 'arrive');
    world.touchVisitor('Mara', now, 'message');
    expect(act('give_gift', { item_id: shell.id, visitor_name: 'mara', note: 'for the walk home' }).ok).toBe(true);
    expect(world.items.get(shell.id)!.forVisitor).toBe('Mara');
    const recall = act('recall_visitor', { name: 'Mara' });
    expect(recall.result).toMatch(/1 messages/);
    expect(recall.result).toMatch(/you gave them 1/);
    expect(act('leave_note', { text: 'back soon', to_visitor: 'Mara' }).ok).toBe(true);
  });
});

describe('writing and music', () => {
  it('validates scores', () => {
    expect(validateScore({ instrument: 'bell', tempo: 90, notes: [{ pitch: 'C4', beat: 0, length: 1 }] }).ok).toBe(true);
    expect(validateScore({ instrument: 'kazoo', tempo: 90, notes: [{ pitch: 'C4', beat: 0, length: 1 }] }).ok).toBe(false);
    expect(validateScore({ instrument: 'sine', tempo: 90, notes: [{ pitch: 'H9', beat: 0, length: 1 }] }).ok).toBe(false);
    expect(validateScore({ instrument: 'sine', tempo: 40, notes: [{ pitch: 'C4', beat: 200, length: 1 }] }).ok).toBe(false); // too long
  });

  it('tells Murmel when a new work repeats an earlier title, and still makes it', () => {
    const { act, studio, world } = setup();
    world.agent.needs.energy = 1;
    const first = act('write', {
      form: 'poem',
      title: 'Dawn Over a Single Shell',
      text: 'The water keeps its own time, and so do I.',
      statement: 'short',
    });
    expect(first.ok).toBe(true);
    expect(first.result).not.toContain('already have');
    const again = act('create_artwork', {
      title: '  dawn over a single SHELL ',
      statement: 'Circles.',
      program: { background: '#ffffff', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 100, fill: '#335577' }] },
    });
    expect(again.ok).toBe(true);
    const firstId = studio.list().at(-1)!.id;
    expect(again.result).toContain(`note: you already have a work called "Dawn Over a Single Shell" (#${firstId}).`);
    expect(studio.list()).toHaveLength(2);
    const fresh = act('compose_music', {
      title: 'Dusk Loop',
      statement: 'a loop',
      score: { instrument: 'pluck', tempo: 100, notes: [{ pitch: 'E4', beat: 0, length: 1 }] },
    });
    expect(fresh.ok).toBe(true);
    expect(fresh.result).not.toContain('already have');
  });

  it('writes, composes and performs', () => {
    const { act, studio, world } = setup();
    const w = act('write', { form: 'poem', title: 'Low Tide', text: 'The water keeps its own time, and so do I.', statement: 'short' });
    expect(w.ok).toBe(true);
    const m = act('compose_music', {
      title: 'Dusk Loop',
      statement: 'a loop',
      score: {
        instrument: 'pluck',
        tempo: 100,
        notes: [
          { pitch: 'E4', beat: 0, length: 1 },
          { pitch: 'G4', beat: 1, length: 2 },
        ],
      },
    });
    expect(m.ok).toBe(true);
    const [music, writing] = studio.list();
    expect(music.kind).toBe('music');
    expect(writing.source).toBe('poem');
    const events: string[] = [];
    world.on((e) => e.kind === 'event' && events.push(e.event.type));
    expect(act('perform', { artifact_id: music.id }).result).toMatch(/empty room/);
    world.present.set('mara', 1);
    expect(act('perform', { artifact_id: writing.id }).result).toMatch(/1 visitor/);
    expect(events.filter((e) => e === 'performed')).toHaveLength(2);
  });
});

describe('gumroad', () => {
  function fakeGumroad() {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      const body = init.body instanceof Uint8Array ? `<${init.body.length} bytes>` : String(init.body ?? '');
      calls.push({ url, method: String(init.method), body });
      if (url.startsWith('https://s3.example')) return new Response('', { status: 200, headers: { etag: '"abc"' } });
      if (url.endsWith('/files/presign'))
        return Response.json({
          success: true,
          upload_id: 'up1',
          key: 'k1',
          parts: [{ part_number: 1, presigned_url: 'https://s3.example/part1' }],
        });
      if (url.endsWith('/files/complete')) return Response.json({ success: true, file_url: `https://files.example/${calls.length}` });
      if (url.endsWith('/products'))
        return Response.json({ success: true, product: { id: 'prod-1', published: true, short_url: 'https://ilo.gumroad.com/l/sun' } });
      return Response.json({ success: false, message: 'nope' }, { status: 404 });
    }) as unknown as typeof fetch;
    return { calls, fake };
  }

  it('uploads a PNG and SVG, creates the product, and keeps the token out of URLs for writes', async () => {
    const { calls, fake } = fakeGumroad();
    const { studio } = setup();
    const r = renderArt({ background: '#102030', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 200, fill: '#ffcc00' }] });
    if (!r.ok) throw new Error(r.error);
    const art = studio.create({ kind: 'art', title: 'Sun Bloom', statement: 'warm', content: r.svg, source: '{}' });
    const pub = new GumroadPublisher(new GumroadClient('gr_secret', fake));
    const out = await pub.publish({ artifact: art, title: 'Sun Bloom', description: 'A bloom.\n\nMade by an AI.', priceUsd: 8 });
    expect(out).toMatchObject({ url: 'https://ilo.gumroad.com/l/sun', externalId: 'prod-1' });
    const create = calls.find((c) => c.url.endsWith('/products'))!;
    const params = new URLSearchParams(create.body);
    expect(params.get('price')).toBe('800');
    expect(params.getAll('files[][url]')).toHaveLength(2);
    expect(calls.filter((c) => c.url.startsWith('https://s3.example'))).toHaveLength(2);
    for (const c of calls) expect(c.url).not.toContain('gr_secret');
    await expect(pub.publish({ artifact: { ...art, kind: 'code' }, title: 'x', description: 'y', priceUsd: 5 })).rejects.toThrow(
      /not sold/,
    );
  });

  it('credits each of the being’s own sales once, reverses refunds, and ignores other products', () => {
    const db = openDb(':memory:');
    const ledgerLog: string[] = [];
    const sales = new GumroadSales(db, new GumroadClient('t'), {
      productTitle: (id) => (id === 'prod-1' ? 'Sun Bloom' : null),
      income: (amt, d) => ledgerLog.push(`+${amt.toFixed(2)} ${d}`),
      reversal: (amt, d) => ledgerLog.push(`-${amt.toFixed(2)} ${d}`),
    });
    const sale: Sale = { id: 's1', product_id: 'prod-1', product_name: 'Sun Bloom', price: 800, gumroad_fee: 130, created_at: '' };
    expect(sales.handle(sale, 1)).toBe(true);
    expect(sales.handle(sale, 2)).toBe(false); // seen already
    expect(sales.handle({ ...sale, id: 's2', product_id: 'someone-elses' }, 3)).toBe(false);
    expect(sales.handle({ ...sale, refunded: true }, 4)).toBe(true);
    expect(sales.handle({ ...sale, refunded: true }, 5)).toBe(false);
    expect(sales.handle({ ...sale, id: 's3', refunded: true }, 6)).toBe(false); // refunded before we saw it
    expect(ledgerLog).toEqual(['+6.70 sale: "Sun Bloom"', '-6.70 refund: "Sun Bloom"']);
  });

  it('records when a sale happened, not when it was noticed', () => {
    const db = openDb(':memory:');
    const sales = new GumroadSales(db, new GumroadClient('t'), { productTitle: () => 'Sun Bloom', income: () => {}, reversal: () => {} });
    const now = Date.parse('2026-11-17T12:00:00Z');
    const base: Sale = { id: 'a', product_id: 'p', product_name: '', price: 800, gumroad_fee: 130, created_at: '2026-10-30T09:00:00Z' };
    sales.handle(base, now);
    sales.handle({ ...base, id: 'b', created_at: 'garbage' }, now);
    sales.handle({ ...base, id: 'c', created_at: '2030-01-01T00:00:00Z' }, now); // future dates are not believed
    const at = (id: string) => (db.prepare('SELECT at FROM store_sales WHERE id = ?').get(id) as { at: number }).at;
    expect([at('a'), at('b'), at('c')]).toEqual([Date.parse('2026-10-30T09:00:00Z'), now, now]);
  });
});

describe('event data records the tool', () => {
  it('tags each event with the tool that emitted it, including steps inside a ritual', () => {
    const { act, db, world } = setup();
    const before = recentEvents(db, 1).at(-1)?.id ?? 0;
    act('set_goal', { goal: 'watch the tide come in' });
    act('propose_ability', greeting);
    act('perform_ritual', { name: 'morning_greeting', args: { words: 'hello, shore' } });
    const events = recentEvents(db, 50, before);
    expect(events.find((e) => /tide/.test(e.text))?.data?.tool).toBe('set_goal');
    expect(events.find((e) => e.text.includes('hello, shore'))?.data?.tool).toBe('say');
    expect(events.every((e) => typeof e.data?.tool === 'string')).toBe(true);
    // Outside a tool, nothing is added.
    expect(world.emit({ type: 'system', actor: 'world', text: 'Night falls.' }).data).toBeUndefined();
  });
});
