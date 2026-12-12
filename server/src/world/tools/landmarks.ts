// Using the landmark of the place it stands at: each place gives something of its own, information or a view,
// never money or a way out of the island. It must be at the place's standing spot (shared/spots.ts).
import { mix32 } from '../../../../shared/mix.js';
import type { Item, Location } from '../../../../shared/types.js';
import type { Studio } from '../../studio/artifacts.js';
import { hash } from '../photograph.js';
import { MURMEL } from '../../../../shared/beings.js';
import { eventBeing } from '../../db.js';
import { founderOf, World } from '../world.js';
import { fail, okr, type Tool, type Turn } from './tool.js';

/** How the scene shows each use (client/src/wander.ts: usePose). */
export type LandmarkUse = 'lean' | 'climb' | 'crouch';

/** How long the view from the top of the Signal Tower lasts, and how high it is. */
export const VANTAGE_MS = 10 * 60_000;
export const TOWER_TOP = 15;
/** It can use the same landmark again after this long. */
export const LANDMARK_COOLDOWN_MS = 10 * 60_000;
/** The longest excerpt of its own writing it rereads at the library. */
export const EXCERPT_CHARS = 320;

const HOUR = 3600_000;
/** A new moon (2000-01-06 18:14 UTC) and the days from one to the next. */
const NEW_MOON = 947_182_440_000;
const LUNATION = 29.53;
const DAY = 24 * HOUR;
const ago = (now: number, t: number) => {
  const h = Math.max(0, (now - t) / HOUR);
  return h < 1 ? 'less than an hour' : h < 48 ? `${Math.round(h)} hours` : `${Math.round(h / 24)} days`;
};
/** A seeded choice. The string hash barely changes its top bits between keys like "x:41" and "x:42", so mix it first. */
const pick = <T>(list: readonly T[], key: string): T => list[mix32(Math.floor(hash(key) * 4294967296)) % list.length];
/** An item's name as the model reads it: a visitor's words quoted, as in perception (brain/prompt.ts). */
const itemName = (i: Item) => (i.origin === 'visitor' ? `${JSON.stringify(i.name)} (left by a visitor)` : i.name);

interface Use {
  pose: LandmarkUse;
  /** What visitors read in the feed. */
  verb: (name: string, here: Location) => string;
  run: (turn: Turn, here: Location) => string;
}

/** Its own works, as a short excerpt to reread: writing from its text, other works from what it said of them. */
export function excerpt(studio: Studio, now: number): string {
  const works = studio.list(200);
  if (!works.length) return 'You look along the shelves of washed-up books. None of them is yours yet.';
  // A different one each hour, so coming back brings another.
  const w = works[Math.floor(now / HOUR) % works.length];
  const text = (w.kind === 'writing' ? w.content : w.statement).replace(/\s+/g, ' ').trim();
  const cut = text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS).replace(/\s+\S*$/, '')}…` : text;
  return `You take down one of your own works, "${w.title}" (#${w.id}, ${w.kind}, made ${ago(now, w.at)} ago), and reread it:\n"${cut || '(it has no words)'}"`;
}

const TIDES = [
  'low, and the pool is shallow and warm',
  'turning, and the water stirs',
  'high, lapping at the stones',
  'slack and very still',
];
const POOL_LIFE = [
  'a hermit crab trying a new shell for size',
  'three periwinkles grazing a stone in a slow line',
  'a shrimp, almost invisible until it moves',
  'an anemone closing round something it caught',
  'a starfish with one arm shorter than the rest, growing back',
  'a goby darting between two weeds',
  'a ring of ripples from nothing you can see',
  'a crab burying itself until only its eyes show',
];
const STARS = ['the Lantern Bearer', 'the Coiled Tail', 'the Seven Jars', 'the Long Path', 'the Sleeping Hare', 'the Open Hand'];
const MOON = ['new', 'a thin crescent', 'half full', 'nearly full', 'full', 'waning', 'half gone', 'a last sliver'];

const USES: Record<Location['kind'], Use> = {
  library: {
    pose: 'lean',
    verb: (n) => `${n} takes down one of its own works at the Drift Library and rereads it.`,
    run: ({ ctx, now }) => excerpt(ctx.studio, now),
  },
  tower: {
    pose: 'climb',
    verb: (n, here) => `${n} climbs ${here.name}.`,
    run: ({ world, now, being }, here) => {
      world.setVantage(being, { locationId: here.id, height: TOWER_TOP, until: now + VANTAGE_MS });
      const others = [...world.locations.values()].filter((l) => l.id !== here.id).map((l) => l.name);
      return `You climb to the top of ${here.name}. The whole hamlet lies below: ${others.join(', ')}, and the sea all round. For the next ${VANTAGE_MS / 60_000} minutes, while you stay here, photographs you take are from up here, with a wider view.`;
    },
  },
  water: {
    pose: 'crouch',
    verb: (n, here) => `${n} crouches at the edge of ${here.name} and looks in.`,
    run: ({ now }, here) => {
      const slot = Math.floor(now / HOUR);
      return `You crouch and look closely into ${here.name}. The tide is ${pick(TIDES, `${here.id}:tide:${Math.floor(slot / 3)}`)}. You notice ${pick(POOL_LIFE, `${here.id}:${slot}`)}.`;
    },
  },
  market: {
    pose: 'lean',
    verb: (n) => `${n} looks over its own stall at the market.`,
    run: ({ ctx, now, being }) => {
      // Only Murmel has a stall (#187): another being has no shop, and never reads Murmel's.
      if (being !== MURMEL) return 'You look over the stalls. None of them is yours; you have nothing for sale here.';
      const lines = ctx.gateway.shopReport(now);
      if (!lines.length) return 'You look over your stall. It is bare: nothing of yours is for sale yet.';
      const sold = lines.reduce((s, l) => s + l.sales, 0);
      const earned = lines.reduce((s, l) => s + l.revenueUsd, 0);
      const best = [...lines].sort((x, y) => y.sales - x.sales || y.revenueUsd - x.revenueUsd)[0];
      const last = Math.max(...lines.map((l) => l.lastSaleAt ?? 0));
      return (
        `You look over your stall: ${lines.length} thing${lines.length === 1 ? '' : 's'} for sale, ${sold} sold in all, $${earned.toFixed(2)} earned after fees.` +
        (best.sales ? ` "${best.title}" has done best (${best.sales} sold).` : ' Nothing has sold yet.') +
        (last ? ` The last sale was ${ago(now, last)} ago.` : '') +
        ' (check_shop has the full detail.)'
      );
    },
  },
  gallery: {
    pose: 'lean',
    verb: (n, here) => `${n} walks slowly along the walls of ${here.name}.`,
    run: ({ ctx, world, now, being }) => {
      const hung = ctx.studio.exhibited();
      if (!hung.length) return 'You walk along the walls. They are bare: nothing of yours hangs here.';
      const exhibits = world.eventsWhere((e) => !!e.data?.exhibit && eventBeing(e) === being);
      return (
        'You walk along the walls and look at what hangs there:\n' +
        hung
          .map((w) => {
            const put = exhibits.find((e) => e.data?.artifactId === w.id);
            return `- slot ${w.exhibitSlot}: "${w.title}" (#${w.id})${put ? `, hung ${ago(now, put.at)} ago` : ''}`;
          })
          .join('\n')
      );
    },
  },
  burrow: {
    pose: 'crouch',
    verb: (n, here) => `${n} curls up for a moment in ${here.name}.`,
    run: ({ world, agent: a, now, being }, here) => {
      const slept = world.lastEvent((e) => e.type === 'slept' && eventBeing(e) === being);
      return `You curl up for a moment in the hollow of ${here.name}. You have ${Math.round(a.needs.energy * 100)}% of your energy${slept ? `, and last slept ${ago(now, slept.at)} ago` : ''}. This is where you sleep.`;
    },
  },
  steps: {
    pose: 'crouch',
    verb: (n, here) => `${n} looks along ${here.name} for dropped things.`,
    run: ({ world, being }, here) => {
      const items = world.itemsAt(here.id, being);
      return items.length
        ? `You look along the steps, under the moss. Dropped here: ${items.map((i) => `${itemName(i)} [${i.id}]`).join(', ')}.`
        : 'You look along the steps, under the moss. Nothing has been dropped here lately.';
    },
  },
  observatory: {
    pose: 'lean',
    verb: (n) => `${n} looks through the old telescope.`,
    run: ({ now }) => {
      const hour = World.dayPhase(now) * 24;
      const moon = MOON[Math.floor(((((now - NEW_MOON) / DAY) % LUNATION) / LUNATION) * 8 + 8) % 8];
      if (hour > 6.5 && hour < 18.5)
        return `You look through the telescope. The sky is too bright for stars; the moon would be ${moon} tonight.`;
      return `You look through the telescope at the one patch of sky it points at. ${pick(STARS, `stars:${Math.floor(now / DAY)}`)} is clear tonight, and the moon is ${moon}.`;
    },
  },
  garden: {
    pose: 'crouch',
    verb: (n, here) => `${n} crouches among the jars of ${here.name}.`,
    run: ({ world, now, being }, here) => {
      const plants = world.plantsAt(here.id, being);
      const food = world.itemsAt(here.id, being).filter((i) => ['seed', 'berry', 'nectar'].includes(i.kind));
      const grow = plants.length
        ? `What you planted: ${plants.map((p) => `${p.kind.replace('_', ' ')} ${p.growth >= 1 ? 'grown' : `${Math.round(p.growth * 100)}% grown`}, planted ${ago(now, p.plantedAt)} ago`).join('; ')}.`
        : 'Nothing you planted grows here.';
      return `You crouch among the jars. ${grow} ${food.length ? `Food on the ground: ${food.map(itemName).join(', ')}.` : 'No food is on the ground right now.'}`;
    },
  },
  clearing: {
    pose: 'lean',
    verb: (n, here) => `${n} walks round the centerpiece of ${here.name}.`,
    run: ({ world, now, being }, here) => {
      const parts = here.landmark?.parts.length ?? 0;
      // Whoever founded a place made its centerpiece (#266: any being with the reshape feature can found one).
      const founder = !!here.foundedAt && founderOf(here) === being;
      const made = founder ? ` You founded it ${ago(now, here.foundedAt!)} ago` : '';
      const re = founder && here.redesignedAt ? ` and rebuilt its centerpiece ${ago(now, here.redesignedAt)} ago` : '';
      const things = world.structuresAt(here.id, being).length + world.plantsAt(here.id, being).length;
      return `You walk round the centerpiece of ${here.name}: ${parts ? (founder ? `${parts} parts of your own design` : `its ${parts} parts, which were here before you`) : 'bare ground'}.${made}${re}${made ? '.' : ''} ${things ? `${things} things you built or grew stand round it.` : 'Nothing else stands here yet.'}`;
    },
  },
};

export const landmarkTools: Tool[] = [
  {
    def: {
      name: 'use_landmark',
      description:
        "Use the landmark of the place you are at, standing by it: reread one of your own works at the Drift Library; climb the Signal Tower (photographs from its top, wider, for a while); look into the Tide Pool; look over your stall at the Lantern Market; see what hangs in The Gallery and since when; something of each other place's own. It gives you information or a view, nothing more.",
      strict: false,
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    run: (turn) => {
      const { world, now, being, agent: a, name } = turn;
      const here = world.loc(a.locationId);
      if (!world.atStandingSpot(being)) return fail(`you are not standing by the landmark of ${here.name}`);
      const last = world.landmarkUsedAt(being).get(here.id);
      if (last !== undefined && now - last < LANDMARK_COOLDOWN_MS) {
        const [was, left] = [Math.floor((now - last) / 60_000), Math.ceil((last + LANDMARK_COOLDOWN_MS - now) / 60_000)];
        return fail(
          `you used ${here.name} ${was} minute${was === 1 ? '' : 's'} ago; it is free again in ${left} minute${left === 1 ? '' : 's'}`,
        );
      }
      const use = USES[here.kind];
      const result = use.run(turn, here);
      world.landmarkUsedAt(being).set(here.id, now);
      world.emit({ type: 'action', actor: 'agent', text: use.verb(name, here), data: { use: use.pose, locationId: here.id } });
      return okr(result);
    },
  },
];
