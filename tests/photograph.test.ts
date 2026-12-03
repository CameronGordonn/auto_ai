import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { Memory } from '../server/src/brain/memory';
import { perception } from '../server/src/brain/prompt';
import { kvSet, openDb, recentEvents } from '../server/src/db';
import { AbilityBook } from '../server/src/abilities/abilities';
import { executeAction } from '../server/src/world/actions';
import { World } from '../server/src/world/world';
import { Studio } from '../server/src/studio/artifacts';
import { Gateway } from '../server/src/gateway/queue';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { camera, photographSvg } from '../server/src/studio/photo';
import { svgToPng } from '../server/src/studio/export';
import { SKIES } from '../server/src/studio/sky';
import { LOCATIONS } from '../shared/map';
import { footprint } from '../shared/spots';
import { AIMS, COAST, describeShot, frameShot } from '../server/src/world/photograph';
import { weatherAt } from '../server/src/world/weather';
import { ISLAND_RADIUS, PlaceLayout, treeSpots } from '../client/src/gfx/layout';
import { fbm, rng } from '../client/src/gfx/noise';

// 2026-11-19, so the hours below are the island's local hours.
const MIDNIGHT = new Date(2026, 10, 19).getTime();
const at = (hour: number) => MIDNIGHT + hour * 3600_000;

/** A weather seed that gives a clear sky at this moment, so the light of the hour is all there is to see. */
const clearSeed = (now: number) => Array.from({ length: 2000 }, (_, i) => i + 1).find((s) => weatherAt(now, s).state === 'clear')!;

function setup(now = at(12)) {
  const db = openDb(':memory:');
  kvSet(db, 'weatherSeed', clearSeed(now));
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
  const goTo = (id: string) => {
    world.agent.locationId = id;
    world.agent.position = [...world.loc(id).position];
  };
  return { db, world, memory, studio, act, goTo, now };
}

const shot = { title: 'Morning at the jars', statement: 'The garden from the path, with the sea behind it.', aim: 'here', framing: 'wide' };

describe('photographs', () => {
  it('takes a photograph of where it is and keeps it in its studio as art', () => {
    const { db, world, memory, studio, act, goTo } = setup();
    goTo('garden');
    const energy = world.agent.needs.energy;
    const r = act('take_photograph', shot);
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/^took photograph #\d+ \(day, clear, wide\)\. In the picture: .*Glass Garden.*the sea\.$/);
    const photo = studio.list(1)[0];
    expect(photo).toMatchObject({ kind: 'art', title: 'Morning at the jars', statement: shot.statement });
    expect(JSON.parse(photo.source)).toEqual({
      photograph: { place: 'garden', aim: 'here', framing: 'wide', sky: 'day', weather: 'clear' },
    });
    expect(photo.content).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 1000 1000"/);
    expect(world.agent.needs.energy).toBeLessThan(energy);
    expect(recentEvents(db, 5).some((e) => e.text === 'Test took a photograph: "Morning at the jars".')).toBe(true);
    expect(
      memory
        .recall('photograph garden', 3, at(12))
        .some((m) =>
          /I took a photograph called "Morning at the jars".*at Glass Garden, of the place itself, in the daylight under a clear sky\. In it: .*Glass Garden/.test(
            m.text,
          ),
        ),
    ).toBe(true);
  });

  it('knows which of its works are photographs', () => {
    const { world, studio, act, goTo, now } = setup();
    goTo('garden');
    act('take_photograph', shot);
    act('create_artwork', {
      title: 'Rings',
      statement: 'Circles.',
      program: { background: '#ffffff', nodes: [{ type: 'circle', cx: 500, cy: 500, r: 100, fill: '#335577' }] },
    });
    const text = perception({
      world,
      now,
      wallet: { balance: 5, spentToday: 0, dailyCap: 1, burnPerDay: 0.1, incomeLast7d: 0, hibernating: false, capReached: false },
      newEvents: [],
      lastResults: [],
      memories: [],
      beliefs: [],
      work: studio.list(5),
      proposals: 'Your proposals: nothing is waiting for your keeper. 3 of 3 proposal slots free.',
    });
    expect(text).toMatch(/- #\d+ photograph "Morning at the jars"/);
    expect(text).toContain('Your proposals: nothing is waiting for your keeper.');
    expect(text).toMatch(/- #\d+ artwork "Rings"/);
  });

  it('can be hung in The Gallery like its drawings', () => {
    const { act, goTo } = setup();
    goTo('gallery');
    const id = Number(/#(\d+)/.exec(act('take_photograph', { ...shot, aim: 'south' }).result)![1]);
    expect(act('exhibit', { artifact_id: id, slot: 0 }).ok).toBe(true);
  });

  it('turns down a direction or framing it does not know, a missing title, and shooting on the move (it is still travelling)', () => {
    const { world, act, goTo } = setup();
    goTo('garden');
    expect(act('take_photograph', { ...shot, aim: 'up' }).result).toMatch(/aim must be one of here, north/);
    expect(act('take_photograph', { ...shot, framing: 'fisheye' }).result).toMatch(/framing must be one of wide, close/);
    expect(act('take_photograph', { ...shot, title: ' ' }).result).toMatch(/give it a title/);
    world.startTravel('market');
    expect(act('take_photograph', shot).ok).toBe(false);
  });

  it('shows the light of the hour: stars and lit lanterns at night, none by day', () => {
    const night = setup(at(23));
    night.goTo('market');
    night.act('take_photograph', { ...shot, aim: 'here' });
    const dark = night.studio.list(1)[0].content;
    expect(dark).toContain(SKIES.night.top);
    expect(dark).toMatch(/fill="#e8eef8"/); // stars
    const day = setup(at(12));
    day.goTo('market');
    day.act('take_photograph', { ...shot, aim: 'here' });
    const light = day.studio.list(1)[0].content;
    expect(light).toContain(SKIES.day.top);
    expect(light).not.toMatch(/fill="#e8eef8"/);
  });

  it('still has the landmark in frame when it walked there and stands beside it, not at its middle', () => {
    const { world } = setup();
    for (const id of ['garden', 'tidepool', 'steps', 'observatory', 'market', 'tower']) {
      world.startTravel(id);
      for (let i = 0; i < 20000 && world.agent.travel; i++) world.tick(250);
      const here = world.loc(id);
      expect(Math.hypot(world.agent.position[0] - here.position[0], world.agent.position[2] - here.position[2])).toBeGreaterThan(4);
      for (const framing of ['wide', 'close'] as const) {
        const f = frameShot(world, 'here', framing, at(12));
        expect(describeShot(f, photographSvg(f.scene).seen)).toContain(here.name);
      }
    }
  });

  it('frames different pictures for different directions and framings', () => {
    const { world, goTo } = setup();
    goTo('burrow');
    const svgs = new Set(
      AIMS.flatMap((aim) => (['wide', 'close'] as const).map((f) => photographSvg(frameShot(world, aim, f, at(10)).scene).svg)),
    );
    expect(svgs.size).toBe(AIMS.length * 2);
  });

  it('puts what is straight ahead in the middle, and what is to the right on the right', () => {
    const cam = camera({ eye: [0, 1.6, 0], facing: -Math.PI / 2, fov: 70 }); // facing north (-z): east (+x) is on the right
    const ahead = cam.project([0, 1.6, -10]);
    expect(ahead.x).toBeCloseTo(460);
    expect(ahead.depth).toBeCloseTo(10);
    expect(cam.project([5, 1.6, -10]).x).toBeGreaterThan(460);
    expect(cam.project([0, 5, -10]).y).toBeLessThan(cam.project([0, 0, -10]).y); // higher things are higher up
  });

  it('is only plain shapes, and every view from every place renders', () => {
    const { world, goTo } = setup();
    let hour = 0;
    for (const id of world.locations.keys()) {
      goTo(id);
      for (const aim of AIMS) {
        const { svg } = photographSvg(frameShot(world, aim, hour % 2 ? 'close' : 'wide', at(hour++ % 24)).scene);
        expect(svg).not.toMatch(/<(text|script|image|foreignObject|a)\b|href|on[a-z]+=|NaN|Infinity/i);
        expect(svg.length).toBeLessThan(200_000);
        expect(svgToPng(svg, 120).length).toBeGreaterThan(100); // resvg once crashed on clipped far-off shapes
      }
    }
  }, 60_000);
});

describe("the island's trees", () => {
  it('stand where they always have now the island and photographs share their layout', () => {
    // The scatter as the island scene does it (client/src/gfx/vegetation.ts, high tier), step for step.
    const layout = new PlaceLayout();
    layout.setLocations([...new World(openDb(':memory:'), at(12)).locations.values()]);
    const r = rng(7);
    const counts = [0, 0, 0];
    const before: number[][] = [];
    for (let tries = 0; tries < 1100; tries++) {
      const a = r() * Math.PI * 2;
      const d = 6 + Math.sqrt(r()) * (ISLAND_RADIUS - 6);
      const [x, z] = [Math.cos(a) * d, Math.sin(a) * d];
      if (!layout.clearAt(x, z, 3.2, 9.5)) continue;
      if (fbm(x * 0.045 + 50, z * 0.045 - 20, 3) < 0.5) continue;
      const style = r() < 0.45 ? 0 : r() < 0.6 ? 1 : 2;
      if (counts[style] >= [48, 38, 34][style]) continue;
      before.push([x, z, style, 0.75 + r() * 0.6, r() * Math.PI * 2, 0.85 + r() * 0.3, (r() - 0.5) * 0.06, (r() - 0.5) * 0.2]);
      counts[style]++;
    }
    const now = treeSpots(layout).map((t) => [t.x, t.z, t.style, t.k, t.yaw, t.tall, t.hue, t.light]);
    expect(now.length).toBeGreaterThan(30);
    expect(now).toEqual(before);
  });
});

describe('the photograph coast', () => {
  it('lies beyond every map place and its landmark', () => {
    for (const l of LOCATIONS) expect(Math.hypot(l.position[0], l.position[2]) + footprint(l), l.id).toBeLessThan(COAST);
  });
});
