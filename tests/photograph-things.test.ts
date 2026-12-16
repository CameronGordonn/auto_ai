// What it built and grew shows up in its photographs, each in its own shape, and only its own (#187): another being's
// buildings and plants stay out of the picture and its description.
import { describe, expect, it } from 'vitest';
import { NEIGHBOUR } from '../shared/beings';
import { PLANT_KINDS, STRUCTURE_KINDS, type Plant, type Structure } from '../shared/types';
import { openDb } from '../server/src/db';
import { frameShot } from '../server/src/world/photograph';
import { World } from '../server/src/world/world';

const NOW = new Date(2026, 10, 19, 12).getTime();

function garden() {
  const world = new World(openDb(':memory:'), NOW);
  const here = world.loc('garden');
  world.agent.locationId = here.id;
  world.agent.position = [...here.position];
  let slot = 0;
  const build = (s: Partial<Structure> & Pick<Structure, 'id' | 'kind' | 'name'>) =>
    world.structures.set(s.id, { description: '', color: '#c08040', locationId: here.id, slot: slot++, builtAt: NOW, ...s });
  const plant = (p: Partial<Plant> & Pick<Plant, 'id' | 'kind' | 'growth'>) =>
    world.plants.set(p.id, { locationId: here.id, slot: slot++, plantedAt: NOW, lastYieldAt: NOW, ...p } as Plant);
  return { world, build, plant };
}

describe('its own things in its photographs', () => {
  it('draws every kind of thing it can build, its own designs, and its plants young and grown', () => {
    const { world, build, plant } = garden();
    for (const kind of STRUCTURE_KINDS) build({ id: `s-${kind}`, kind, name: `My ${kind}` });
    build({
      id: 's-custom',
      kind: 'custom',
      name: 'Lamp of Jars',
      design: {
        parts: [
          { shape: 'sphere', at: [0, 1, 0], size: [0.5, 0.5, 0.5], rot: [0, 45, 0], color: '#ffe0a0', material: 'glow' },
          { shape: 'box', at: [0, 0.3, 0], size: [0.6, 0.6, 0.6], rot: [0, 0, 0], color: '#a0d0e0', material: 'glass' },
        ],
      },
    });
    build({ id: 's-empty', kind: 'custom', name: 'Unfinished' }); // no design yet: nothing to draw
    for (const kind of PLANT_KINDS) {
      plant({ id: `p-${kind}-grown`, kind, growth: 1 });
      plant({ id: `p-${kind}-seedling`, kind, growth: 0 });
    }

    const f = frameShot(world, 'here', 'wide', NOW);
    const parts = (key: string) => f.labels.filter((l) => l.key === key);
    for (const kind of STRUCTURE_KINDS) {
      expect(parts(`s-${kind}`).length, kind).toBeGreaterThan(0);
      expect(parts(`s-${kind}`)[0]!.what).toBe(`My ${kind} (${kind.replace('_', ' ')})`);
    }
    expect(parts('s-custom')).toHaveLength(2);
    expect(parts('s-custom')[0]!.what).toBe('Lamp of Jars');
    expect(parts('s-empty')).toHaveLength(0);
    for (const kind of PLANT_KINDS) expect(parts(`p-${kind}-grown`).length, kind).toBeGreaterThan(0);
    // A grown berry bush carries its berries; a seedling doesn't yet.
    expect(parts('p-berry_bush-grown').length).toBeGreaterThan(parts('p-berry_bush-seedling').length);

    // Every part is a plain shape the photograph can draw, with a real colour, at a real place.
    for (const p of f.scene.parts) {
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect([...p.at, ...p.size].every(Number.isFinite)).toBe(true);
    }
  });

  it("leaves out another being's buildings and plants", () => {
    const { world, build, plant } = garden();
    build({ id: 's-mine', kind: 'bench', name: 'My bench' });
    build({ id: 's-ilo', kind: 'lantern', name: "Ilo's lantern", by: NEIGHBOUR });
    plant({ id: 'p-ilo', kind: 'flower', growth: 1, by: NEIGHBOUR });
    const keys = new Set(frameShot(world, 'here', 'wide', NOW).labels.map((l) => l.key));
    expect(keys.has('s-mine')).toBe(true);
    expect(keys.has('s-ilo')).toBe(false);
    expect(keys.has('p-ilo')).toBe(false);
  });
});
