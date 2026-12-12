// #266 step 3: projects and ability requests for every being, each in its own book, decided on the keeper's desk.
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MURMEL, NEIGHBOUR } from '../shared/beings';
import { createApp, type App } from '../server/src/app';
import { systemPrompt } from '../server/src/brain/prompt';
import { recentEvents } from '../server/src/db';
import { executeAction, FEATURE_TOOLS, toolsFor } from '../server/src/world/actions';

const TOKEN = 'a-long-enough-keeper-token';
const BASE = { ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', DB_PATH: ':memory:' };
const apps: App[] = [];
const app = (env: Record<string, string> = {}) => {
  const a = createApp({ ...BASE, ...env });
  apps.push(a);
  for (const [id, name] of [
    [MURMEL, 'Murmel'],
    [NEIGHBOUR, 'Ilo'],
  ]) {
    const b = a.world.body(id);
    b.identity = { ...b.identity, name, bornAt: 1 };
    b.mode = 'awake';
  }
  return a;
};
afterEach(async () => {
  for (const a of apps.splice(0)) {
    if (a.server.listening) await new Promise<void>((r) => a.server.close(() => r()));
    a.db.close();
  }
});
const listen = async (a: App) => {
  await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`;
};
/** Ilo acting, as its brain would: its own memory, studio and ability book. */
const asIlo = (a: App, name: string, input: Record<string, unknown>) => {
  const n = a.neighbour!;
  return executeAction(
    { world: a.world, being: NEIGHBOUR, memory: n.memory, studio: n.studio, gateway: a.gateway, abilities: n.abilities, now: Date.now() },
    { name, input },
  );
};
const REQUEST = {
  name: 'tide_reading',
  kind: 'request',
  description: 'Read the tide tables for the cove.',
  why: 'I want to know when the pools fill.',
};

describe('projects for every being (#266)', () => {
  it("keeps Ilo's projects its own: started, shown on its page, never Murmel's", async () => {
    const a = app();
    expect(asIlo(a, 'start_project', { title: 'A bell for the gate', steps: ['find a stone', 'hang it'] }).ok).toBe(true);
    expect(asIlo(a, 'advance_project', { project_id: 1, note: 'found one' }).ok).toBe(true);
    expect(
      a.world
        .projectsOf(NEIGHBOUR)
        .open()
        .map((p) => p.title),
    ).toEqual(['A bell for the gate']);
    expect(a.world.projects.open()).toEqual([]);
    const base = await listen(a);
    const mine = await (await fetch(`${base}/api/projects?being=${NEIGHBOUR}`)).json();
    expect(mine.map((p: { title: string }) => p.title)).toEqual(['A bell for the gate']);
    expect(await (await fetch(`${base}/api/projects`)).json()).toEqual([]);
    // Its perception shows them, as Murmel's does.
    expect(asIlo(a, 'look_around', {}).ok).toBe(true);
  });
});

describe('ability requests for every being (#266)', () => {
  it("keeps Ilo's book its own: names and the daily limit are per being, and its page shows only its own", async () => {
    const a = app();
    expect(asIlo(a, 'propose_ability', REQUEST).ok).toBe(true);
    expect(a.neighbour!.abilities.list().map((x) => x.name)).toEqual(['tide_reading']);
    expect(a.abilities.list()).toEqual([]);
    // Murmel may ask for the same name: the books are separate.
    expect(a.abilities.propose(REQUEST).ok).toBe(true);
    const base = await listen(a);
    const ilo = await (await fetch(`${base}/api/abilities?being=${NEIGHBOUR}`)).json();
    expect(ilo).toHaveLength(1);
    expect((await (await fetch(`${base}/api/abilities`)).json()).map((x: { id: number }) => x.id)).not.toContain(ilo[0].id);
  });

  it('reaches the keeper with whose it is, is decided in its own book, and the answer reaches Ilo alone', async () => {
    const a = app();
    asIlo(a, 'propose_ability', REQUEST);
    const id = a.neighbour!.abilities.list()[0].id;
    const base = await listen(a);
    const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const desk = await (await fetch(`${base}/api/admin/abilities`, { headers: auth })).json();
    expect(desk[0]).toMatchObject({ id, name: 'tide_reading', being: NEIGHBOUR, beingName: 'Ilo', status: 'pending' });
    const r = await fetch(`${base}/api/admin/abilities/${id}/approve`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ note: 'yes' }),
    });
    expect(r.status).toBe(200);
    expect(a.neighbour!.abilities.get(id)!.status).toBe('accepted');
    const told = recentEvents(a.db, 5).find((e) => e.text.includes('accepted your request for "tide_reading"'))!;
    expect(told.being).toBe(NEIGHBOUR);
    expect(a.neighbour!.memory.since(0).some((m) => m.text.includes('tide_reading'))).toBe(true);
    expect(a.memory.since(0).some((m) => m.text.includes('tide_reading'))).toBe(false);
  });

  it('is in the weekly review with whose it is, so an accepted one becomes an issue to build', async () => {
    const a = app();
    asIlo(a, 'propose_ability', REQUEST);
    const base = await listen(a);
    const review = await (await fetch(`${base}/api/review?days=7`)).json();
    expect(review.abilityRequests).toEqual([expect.objectContaining({ name: 'tide_reading', being: 'Ilo', status: 'pending' })]);
  });

  it('runs its own rituals through its own tools', () => {
    const a = app();
    const ritual = {
      name: 'evening_bell',
      kind: 'ritual',
      description: 'Say goodnight to the gate.',
      why: 'It settles me.',
      steps: [{ tool: 'say', input: { text: 'Goodnight, gate.' } }],
    };
    expect(asIlo(a, 'propose_ability', ritual).ok).toBe(true);
    expect(asIlo(a, 'perform_ritual', { name: 'evening_bell', args: {} }).ok).toBe(true);
    expect(recentEvents(a.db, 5).some((e) => e.type === 'said' && e.being === NEIGHBOUR && e.text.includes('Goodnight, gate'))).toBe(true);
  });

  it("offers asking for abilities in Ilo's rules, and Murmel's rules are as they were", () => {
    const a = app();
    expect(systemPrompt(a.world, [], NEIGHBOUR)).toContain('propose_ability');
    expect(systemPrompt(a.world, [], NEIGHBOUR)).toContain('you have no shop and no accounts outside the island');
    expect(systemPrompt(a.world, [], MURMEL)).toContain('ask for a genuinely new ability with propose_ability');
  });
});

describe("the keeper's switch: BEING_NEIGHBOUR_FEATURES", () => {
  it('none: no project or ability tools, rules or answers, whatever the model asks', () => {
    const a = app({ BEING_NEIGHBOUR_FEATURES: 'none' });
    const names = toolsFor(NEIGHBOUR, false, a.world.featuresOf(NEIGHBOUR)).map((t) => t.name);
    for (const t of [...FEATURE_TOOLS.projects, ...FEATURE_TOOLS.abilities]) {
      expect(names).not.toContain(t);
      expect(asIlo(a, t, {}).result).toBe(`unknown action ${t}`);
    }
    expect(systemPrompt(a.world, [], NEIGHBOUR)).not.toContain('propose_ability');
  });

  it('projects only: projects, but no abilities', () => {
    const a = app({ BEING_NEIGHBOUR_FEATURES: 'projects' });
    expect(asIlo(a, 'start_project', { title: 'Moss', steps: ['look', 'draw'] }).ok).toBe(true);
    expect(asIlo(a, 'propose_ability', REQUEST).result).toBe('unknown action propose_ability');
  });
});
