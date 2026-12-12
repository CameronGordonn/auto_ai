// Shaping the island: building, founding and redesigning places, paths, plants and place names.
import {
  GROUND_KINDS,
  PLANT_KINDS,
  STRUCTURE_KINDS,
  type GroundKind,
  type PlantKind,
  type StructureKind,
} from '../../../../shared/types.js';
import { LANDMARK_LIMITS, partsSchema, STRUCTURE_LIMITS, validateDesign } from '../design.js';
import {
  COMPASS,
  MAX_PATH_LENGTH,
  MAX_PLACES,
  MAX_PLANTS_PER_LOCATION,
  MAX_STRUCTURES_PER_LOCATION,
  PLANT_GROWTH,
  type Compass,
} from '../world.js';
import { NO_LINKS, fail, okr, str, type Tool } from './tool.js';
import { MURMEL } from '../../../../shared/beings.js';
import { founderOf, ownerOf } from '../world.js';
import { holds } from './being.js';

export const FOUND_ENERGY_COST = 0.35;
export const FOUND_COOLDOWN_MS = 48 * 3600_000;
export const MAX_PATHS_PER_DAY = 2;
export const MAX_NEIGHBORS = 5;
export const REDESIGN_COOLDOWN_MS = 24 * 3600_000;
export const BUILD_ENERGY_COST = 0.15;
export const MAX_BUILDS_PER_DAY = 4;
export const RENAME_COOLDOWN_MS = 7 * 86400_000;
const HEX = /^#[0-9a-fA-F]{6}$/;

export const buildingTools: Tool[] = [
  {
    def: {
      name: 'build',
      description: `Build something at your current location. It stays in the world for everyone to see. Costs ${BUILD_ENERGY_COST * 100}% energy; at most ${MAX_BUILDS_PER_DAY} a day and ${MAX_STRUCTURES_PER_LOCATION} structures per place. For a signpost, the description is what the sign says.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'name', 'description', 'color'],
        properties: {
          kind: { type: 'string', enum: [...STRUCTURE_KINDS] },
          name: str('what you call it, max 40 chars'),
          description: str('what it is or what the sign says, max 200 chars'),
          color: str('main color as #rrggbb'),
        },
      },
    },
    publicText: true,
    run: ({ being, world, memory, now, agent: a, input, name }) => {
      const kind = String(input.kind ?? '') as StructureKind;
      if (!(STRUCTURE_KINDS as readonly string[]).includes(kind)) return fail(`you cannot build a "${kind}"`);
      const bname = String(input.name ?? '')
        .trim()
        .slice(0, 40);
      const description = String(input.description ?? '')
        .trim()
        .slice(0, 200);
      const color = String(input.color ?? '');
      if (!bname) return fail('give it a name');
      if (!HEX.test(color)) return fail('color must look like #a1b2c3');
      if (NO_LINKS.test(bname + ' ' + description)) return fail('no links or addresses in the world');
      if (world.structuresAt(a.locationId).length >= MAX_STRUCTURES_PER_LOCATION) return fail('there is no room left to build here');
      const builtToday = [...world.structures.values()].filter((st) => ownerOf(st) === being && now - st.builtAt < 86400_000).length;
      if (builtToday >= MAX_BUILDS_PER_DAY) return fail('you have built enough today');
      if (a.needs.energy < BUILD_ENERGY_COST) return fail('you are too tired to build');
      const slot = world.freeSlot(a.locationId);
      if (slot === null) return fail('there is no room left here');
      const id = `s-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      world.structures.set(id, {
        id,
        kind,
        name: bname,
        description,
        color: color.toLowerCase(),
        locationId: a.locationId,
        slot,
        builtAt: now,
        ...(being !== MURMEL ? { by: being } : {}),
      });
      world.standClear(); // it may stand where this now is
      a.needs.energy -= BUILD_ENERGY_COST;
      world.lift(0.05, being);
      world.agentChanged();
      world.worldChanged();
      world.emit({
        type: 'built',
        actor: 'agent',
        text: `${name} builds a ${kind.replace('_', ' ')} at ${world.loc(a.locationId).name}: "${bname}".`,
        data: { structureId: id },
      });
      memory.add('event', `I built a ${kind.replace('_', ' ')} called "${bname}" at ${world.loc(a.locationId).name}.`, 6, now);
      return okr(`built ${kind} [${id}]`);
    },
  },
  {
    def: {
      name: 'build_custom',
      strict: false,
      description: `Design and build something of your own at your current location, from simple shapes, like a sculptor or architect. Same limits as build (${MAX_BUILDS_PER_DAY} a day, ${MAX_STRUCTURES_PER_LOCATION} per place, ${BUILD_ENERGY_COST * 100}% energy). Up to ${STRUCTURE_LIMITS.maxParts} parts within ${STRUCTURE_LIMITS.extent} m of its center and ${STRUCTURE_LIMITS.maxHeight} m tall. A person is about 1.7 m tall; you are about 1 m.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'parts'],
        properties: {
          name: str('what you call it, max 40 chars'),
          description: str('what it is, max 200 chars'),
          parts: partsSchema(STRUCTURE_LIMITS),
        },
      },
    },
    run: ({ being, world, memory, now, agent: a, input, name }) => {
      const bname = String(input.name ?? '')
        .trim()
        .slice(0, 40);
      const description = String(input.description ?? '')
        .trim()
        .slice(0, 200);
      if (!bname) return fail('give it a name');
      if (NO_LINKS.test(bname + ' ' + description)) return fail('no links or addresses in the world');
      const d = validateDesign(input.parts, STRUCTURE_LIMITS);
      if (!d.ok) return fail(d.error);
      if (world.structuresAt(a.locationId).length >= MAX_STRUCTURES_PER_LOCATION) return fail('there is no room left to build here');
      const builtToday = [...world.structures.values()].filter((st) => ownerOf(st) === being && now - st.builtAt < 86400_000).length;
      if (builtToday >= MAX_BUILDS_PER_DAY) return fail('you have built enough today');
      if (a.needs.energy < BUILD_ENERGY_COST) return fail('you are too tired to build');
      const slot = world.freeSlot(a.locationId);
      if (slot === null) return fail('there is no room left here');
      const id = `s-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const main = d.design.parts[0].color;
      world.structures.set(id, {
        id,
        kind: 'custom',
        design: d.design,
        name: bname,
        description,
        color: main,
        locationId: a.locationId,
        slot,
        builtAt: now,
        ...(being !== MURMEL ? { by: being } : {}),
      });
      world.standClear(); // it may stand where this now is
      a.needs.energy -= BUILD_ENERGY_COST;
      world.lift(0.06, being);
      world.agentChanged();
      world.worldChanged();
      world.emit({
        type: 'built',
        actor: 'agent',
        text: `${name} builds something of its own design at ${world.loc(a.locationId).name}: "${bname}".`,
        data: { structureId: id },
      });
      memory.add('event', `I designed and built "${bname}" (${d.design.parts.length} parts) at ${world.loc(a.locationId).name}.`, 6, now);
      return okr(`built "${bname}" [${id}] from ${d.design.parts.length} parts`);
    },
  },
  {
    def: {
      name: 'found_place',
      strict: false,
      description: `Grow the world: found a new place on open ground ${COMPASS.join('/')} of where you are, joined to here by a path, with a centerpiece you design (up to ${LANDMARK_LIMITS.maxParts} parts, ${LANDMARK_LIMITS.extent} m from center, ${LANDMARK_LIMITS.maxHeight} m tall). Visitors will see it and you can travel there. Costs ${FOUND_ENERGY_COST * 100}% energy; at most one every ${FOUND_COOLDOWN_MS / 3600_000} hours; the island holds ${MAX_PLACES} places.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'direction', 'ground', 'landmark'],
        properties: {
          name: str('the place name, max 40 chars'),
          description: str('what the place is like, max 200 chars'),
          direction: { type: 'string', enum: [...COMPASS] },
          ground: { type: 'string', enum: [...GROUND_KINDS], description: 'pond makes a shallow pool in the middle' },
          landmark: partsSchema(LANDMARK_LIMITS),
        },
      },
    },
    run: ({ being, world, memory, now, agent: a, input, name }) => {
      const pname = String(input.name ?? '')
        .trim()
        .slice(0, 40);
      const description = String(input.description ?? '')
        .trim()
        .slice(0, 200);
      const direction = String(input.direction ?? '') as Compass;
      const ground = String(input.ground ?? '') as GroundKind;
      if (pname.length < 3) return fail('give the place a name');
      if (description.length < 10) return fail('describe the place');
      if (NO_LINKS.test(pname + ' ' + description)) return fail('no links or addresses in the world');
      if (!(COMPASS as readonly string[]).includes(direction)) return fail(`direction must be one of ${COMPASS.join(', ')}`);
      if (!(GROUND_KINDS as readonly string[]).includes(ground)) return fail(`ground must be one of ${GROUND_KINDS.join(', ')}`);
      if ([...world.locations.values()].some((l) => l.name.toLowerCase() === pname.toLowerCase()))
        return fail('a place already has that name');
      if (world.locations.size >= MAX_PLACES) return fail('the island is full; redesign or rename places instead');
      // Each being's own pace (#266): another founding a place doesn't make it wait.
      const last = Math.max(0, ...world.foundedPlaces(being).map((l) => l.foundedAt ?? 0));
      if (now - last < FOUND_COOLDOWN_MS)
        return fail(
          `you founded a place recently; you can found another in ${Math.ceil((FOUND_COOLDOWN_MS - (now - last)) / 3600_000)} hours`,
        );
      if (a.travel) return fail('stop somewhere first');
      if (a.needs.energy < FOUND_ENERGY_COST) return fail('you are too tired to found a place');
      const d = validateDesign(input.landmark, LANDMARK_LIMITS);
      if (!d.ok) return fail(`landmark: ${d.error}`);
      const spot = world.findOpenSpot(a.locationId, direction);
      if (!spot) return fail(`there is no open ground to the ${direction}; try another direction or another place`);
      const id = `${
        pname
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 24) || 'place'
      }-${now.toString(36).slice(-4)}`;
      const from = world.loc(a.locationId).name;
      world.foundPlace(a.locationId, {
        id,
        name: pname,
        description,
        position: [spot[0], 0, spot[1]],
        foundedAt: now,
        ...(being !== MURMEL ? { foundedBy: being } : {}),
        ground,
        landmark: d.design,
      });
      a.needs.energy -= FOUND_ENERGY_COST;
      world.lift(0.1, being);
      world.agentChanged();
      world.emit({
        type: 'built',
        actor: 'agent',
        text: `${name} founds a new place to the ${direction} of ${from}: ${pname}.`,
        data: { locationId: id },
      });
      memory.add('event', `I founded ${pname} [${id}] to the ${direction} of ${from}: ${description}`, 8, now);
      return okr(`founded ${pname} [${id}]; a path leads there from ${from}`);
    },
  },
  {
    def: {
      name: 'redesign_landmark',
      strict: false,
      description: 'Rebuild the centerpiece of a place you founded, while you are there. Once a day per place.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['landmark'],
        properties: { landmark: partsSchema(LANDMARK_LIMITS) },
      },
    },
    run: ({ world, being, now, agent: a, input, name }) => {
      const here = world.loc(a.locationId);
      // Only its own founder rebuilds a place's centerpiece (#266): no being undoes another's work.
      if (!here.foundedAt || founderOf(here) !== being || a.travel)
        return fail('you can only redesign the centerpiece of a place you founded, while you are there');
      const last = here.redesignedAt ?? here.foundedAt;
      if (now - last < REDESIGN_COOLDOWN_MS) return fail('you changed this place recently; let it settle for a day');
      const d = validateDesign(input.landmark, LANDMARK_LIMITS);
      if (!d.ok) return fail(`landmark: ${d.error}`);
      world.setLandmark(here.id, d.design, now);
      world.emit({
        type: 'built',
        actor: 'agent',
        text: `${name} rebuilds the centerpiece of ${here.name}.`,
        data: { locationId: here.id },
      });
      return okr(`rebuilt the centerpiece of ${here.name} from ${d.design.parts.length} parts`);
    },
  },
  {
    def: {
      name: 'lay_path',
      description: `Lay a new path from where you are to a place up to ${MAX_PATH_LENGTH} m away that isn't joined yet. At most ${MAX_PATHS_PER_DAY} a day.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['to_location_id'],
        properties: { to_location_id: str('id of the place') },
      },
    },
    run: ({ world, being, now, agent: a, input, name }) => {
      const to = String(input.to_location_id ?? '');
      const here = world.loc(a.locationId);
      if (a.travel) return fail('stop somewhere first');
      if (!world.locations.has(to) || to === here.id) return fail('no such place');
      const there = world.loc(to);
      if (here.neighbors.includes(to)) return fail('a path already joins them');
      const dist = Math.hypot(here.position[0] - there.position[0], here.position[2] - there.position[2]);
      if (dist > MAX_PATH_LENGTH) return fail(`${there.name} is too far (${Math.round(dist)} m; at most ${MAX_PATH_LENGTH})`);
      if (here.neighbors.length >= MAX_NEIGHBORS || there.neighbors.length >= MAX_NEIGHBORS)
        return fail('one of these places already has as many paths as it can hold');
      if (world.pathsLaidSince(now - 86400_000, being) >= MAX_PATHS_PER_DAY) return fail('you have laid enough paths today');
      world.layPath(here.id, to, now, being);
      world.emit({ type: 'built', actor: 'agent', text: `${name} lays a path from ${here.name} to ${there.name}.` });
      return okr(`a path now joins ${here.name} and ${there.name}`);
    },
  },
  {
    def: {
      name: 'dismantle',
      description: 'Take down something you built at your current location.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['structure_id'],
        properties: { structure_id: str('id of the structure') },
      },
    },
    run: ({ world, being, agent: a, input, name }) => {
      const st = world.structures.get(String(input.structure_id ?? ''));
      if (!st || st.locationId !== a.locationId) return fail('there is no such structure here');
      // Only what it built itself (#266): no being takes down another's work.
      if (ownerOf(st) !== being) return fail('you can only take down what you built yourself');
      world.structures.delete(st.id);
      world.standClear();
      world.worldChanged();
      world.emit({ type: 'action', actor: 'agent', text: `${name} takes down "${st.name}".` });
      return okr(`dismantled ${st.name}`);
    },
  },
  {
    def: {
      name: 'plant',
      description: `Plant a seed you are holding at your current location. Plants grow in real time and, once grown, regularly give food (one at a time, where they grow). ${(
        ['berry_bush', 'flower', 'seed_grass'] as const
      )
        .map(
          (k) =>
            `${k}: ${PLANT_GROWTH[k].yields.name} every ${PLANT_GROWTH[k].yieldEveryHours}h once grown (grows in ${PLANT_GROWTH[k].matureHours}h)`,
        )
        .join('; ')}.`,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['item_id', 'kind'],
        properties: { item_id: str('id of a held seed item'), kind: { type: 'string', enum: [...PLANT_KINDS] } },
      },
    },
    run: ({ being, world, memory, now, agent: a, input, name }) => {
      const it = world.items.get(String(input.item_id ?? ''));
      const kind = String(input.kind ?? '') as PlantKind;
      if (!it || !holds(being, it)) return fail('you are not holding that');
      if (it.kind !== 'seed') return fail('only seeds can be planted');
      if (!(PLANT_KINDS as readonly string[]).includes(kind)) return fail(`kind must be one of ${PLANT_KINDS.join(', ')}`);
      if (world.plantsAt(a.locationId).length >= MAX_PLANTS_PER_LOCATION) return fail('there is no room for more plants here');
      const slot = world.freeSlot(a.locationId);
      if (slot === null) return fail('there is no room left here');
      world.items.delete(it.id);
      const id = `pl-${now.toString(36)}${being === MURMEL ? '' : `-${being}`}`; // two beings can act in the same ms (#187)
      world.plants.set(id, {
        id,
        kind,
        locationId: a.locationId,
        slot,
        plantedAt: now,
        growth: 0,
        lastYieldAt: now,
        ...(being !== MURMEL ? { by: being } : {}),
      });
      world.standClear();
      world.itemsChanged();
      world.worldChanged();
      world.emit({
        type: 'planted',
        actor: 'agent',
        text: `${name} plants a ${kind.replace('_', ' ')} at ${world.loc(a.locationId).name}.`,
        data: { plantId: id },
      });
      memory.add('event', `I planted a ${kind.replace('_', ' ')} at ${world.loc(a.locationId).name}.`, 5, now);
      world.lift(0.04, being);
      return okr(`planted; it will be grown in about ${PLANT_GROWTH[kind].matureHours} hours`);
    },
  },
  {
    def: {
      name: 'name_place',
      description: 'Give the place you are standing in a new name. Visitors will see it. Each place can be renamed once a week.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: { name: str('the new name, max 40 chars') },
      },
    },
    publicText: true,
    run: ({ world, being, memory, now, agent: a, input, name }) => {
      const newName = String(input.name ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 40);
      if (newName.length < 2) return fail('the name is too short');
      if (NO_LINKS.test(newName)) return fail('no links or addresses in the world');
      const here = world.loc(a.locationId);
      // A name another being gave stays theirs (#266); the island's own first names are anyone's.
      const namer = world.namerOf(here.id);
      if (namer !== undefined && namer !== being) return fail('another being named this place; that name is theirs to change');
      const last = world.renamedAt(here.id);
      if (last && now - last < RENAME_COOLDOWN_MS) return fail('this place was renamed recently; let the name settle');
      const old = here.name;
      world.renamePlace(here.id, newName, now, being);
      world.emit({ type: 'action', actor: 'agent', text: `${name} names ${old} "${newName}".` });
      memory.add('event', `I named the place that was called ${old} "${newName}".`, 6, now);
      return okr(`this place is now called ${newName}`);
    },
  },
];
