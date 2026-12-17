// Making visual work: artworks, photographs and code projects, and hanging art in the gallery.
import { ART_PROGRAM_SCHEMA, renderArt } from '../../studio/art.js';
import { GALLERY_SLOTS, validateCodeFiles } from '../../studio/artifacts.js';
import { photographSvg } from '../../studio/photo.js';
import { type Aim, AIMS, describeShot, FRAMINGS, type Framing, frameShot } from '../photograph.js';
import { WEATHER_PHRASE } from '../weather.js';
import { fail, okr, repeatNote, str, type Tool } from './tool.js';

/** Works a being may make in any 24 hours, of every kind together. Doubled from 12 by the keeper on 16 Dec 2026 (#327). */
export const MAX_CREATIONS_PER_DAY = 24;
export const CREATE_ENERGY_COST = 0.05;

export const makingTools: Tool[] = [
  {
    def: {
      name: 'create_artwork',
      description:
        'Make a piece of art by writing a small drawing program. It is rendered to an image and kept in your studio. Making art takes a little energy. Your art is yours: make what you actually want to make.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'statement', 'program'],
        properties: {
          title: str('title, max 80 chars'),
          statement: str('a few sentences about the piece, in your words'),
          program: ART_PROGRAM_SCHEMA,
        },
      },
    },
    publicText: true,
    run: ({ being, ctx, world, memory, now, agent: a, input, name }) => {
      if (ctx.studio.countSince(now - 86400_000) >= MAX_CREATIONS_PER_DAY) return fail('you have made enough today; rest your hands');
      if (a.needs.energy < CREATE_ENERGY_COST) return fail('you are too tired to make anything');
      const title = String(input.title ?? '')
        .trim()
        .slice(0, 80);
      if (!title) return fail('give it a title');
      const r = renderArt(input.program);
      if (!r.ok) return fail(`the drawing did not work: ${r.error}`);
      const art = ctx.studio.create(
        {
          kind: 'art',
          title,
          statement: String(input.statement ?? '').slice(0, 1000),
          content: r.svg,
          source: JSON.stringify(input.program),
        },
        now,
      );
      a.needs.energy -= CREATE_ENERGY_COST;
      world.lift(0.05, being);
      world.agentChanged();
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} made an artwork: "${title}".`,
        data: { artifactId: art.id, kind: 'art' },
      });
      memory.add('event', `I made an artwork called "${title}" (#${art.id}). ${art.statement.slice(0, 200)}`, 6, now);
      return okr(`created artwork #${art.id} (${r.nodeCount} shapes)` + repeatNote(ctx, title, art.id));
    },
  },
  {
    def: {
      name: 'take_photograph',
      description:
        'Take a photograph of the island from where you are: of this place itself, seen from a little way off, or looking out in one direction. It shows what is really there at this hour, in this light: places, what you built and grew, the sky and the sea. It is kept in your studio as a work of art, like your drawings. Choosing where to stand, which way to look, how to frame it and when is yours. It takes a little energy.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'statement', 'aim', 'framing'],
        properties: {
          title: str('title, max 80 chars'),
          statement: str('a few sentences about the photograph, in your words'),
          aim: {
            type: 'string',
            enum: [...AIMS],
            description: '"here" for this place itself, or a direction to look out from where you are',
          },
          framing: { type: 'string', enum: Object.keys(FRAMINGS), description: 'wide takes in more; close narrows in on what is ahead' },
        },
      },
    },
    publicText: true,
    run: ({ being, ctx, world, memory, now, agent: a, input, name }) => {
      if (ctx.studio.countSince(now - 86400_000) >= MAX_CREATIONS_PER_DAY) return fail('you have made enough today; rest your hands');
      if (a.needs.energy < CREATE_ENERGY_COST) return fail('you are too tired to take a photograph');
      const title = String(input.title ?? '')
        .trim()
        .slice(0, 80);
      if (!title) return fail('give it a title');
      const aim = String(input.aim ?? '') as Aim;
      if (!AIMS.includes(aim)) return fail(`aim must be one of ${AIMS.join(', ')}`);
      const framing = String(input.framing ?? '') as Framing;
      if (!(framing in FRAMINGS)) return fail(`framing must be one of ${Object.keys(FRAMINGS).join(', ')}`);
      const shot = frameShot(world, aim, framing, now, being);
      const { svg, seen } = photographSvg(shot.scene);
      const inIt = describeShot(shot, seen);
      const place = world.loc(a.locationId).name;
      const weatherNote = shot.scene.weather ? `, ${shot.scene.weather.state.replace('_', ' ')}` : '';
      const photo = ctx.studio.create(
        {
          kind: 'art',
          title,
          statement: String(input.statement ?? '').slice(0, 1000),
          content: svg,
          source: JSON.stringify({
            photograph: { place: a.locationId, aim, framing, sky: shot.scene.sky, weather: shot.scene.weather?.state },
          }),
        },
        now,
      );
      a.needs.energy -= CREATE_ENERGY_COST;
      world.lift(0.05, being);
      world.agentChanged();
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} took a photograph: "${title}".`,
        data: { artifactId: photo.id, kind: 'art', photograph: true },
      });
      memory.add(
        'event',
        `I took a photograph called "${title}" (#${photo.id}) at ${place}, ${aim === 'here' ? 'of the place itself' : `looking ${aim}`}, in the ${shot.scene.sky === 'day' ? 'daylight' : shot.scene.sky === 'dusk' ? 'low light' : 'dark'}${shot.scene.weather ? ` ${WEATHER_PHRASE[shot.scene.weather.state]}` : ''}. In it: ${inIt}.`,
        6,
        now,
      );
      return okr(
        `took photograph #${photo.id} (${shot.scene.sky}${weatherNote}, ${framing}${world.vantageAt(a.locationId, now, being) !== null ? ', from up high' : ''}). In the picture: ${inIt}.` +
          repeatNote(ctx, title, photo.id),
      );
    },
  },
  {
    def: {
      name: 'create_code_project',
      description:
        'Write a small self-contained code project (a sketch, a tool, a poem in code). It is stored in your studio and never run.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'files'],
        properties: {
          name: str('project name'),
          description: str('what it is'),
          files: {
            type: 'array',
            description: 'up to 10 files, each under 20KB',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['path', 'content'],
              properties: { path: str('relative path like main.js'), content: str('file contents') },
            },
          },
        },
      },
    },
    publicText: true,
    run: ({ ctx, world, memory, now, agent: a, input, name }) => {
      if (ctx.studio.countSince(now - 86400_000) >= MAX_CREATIONS_PER_DAY) return fail('you have made enough today; rest your hands');
      if (a.needs.energy < CREATE_ENERGY_COST) return fail('you are too tired to make anything');
      const title = String(input.name ?? '')
        .trim()
        .slice(0, 80);
      if (!title) return fail('give it a name');
      const v = validateCodeFiles(input.files);
      if (!v.ok) return fail(v.error);
      const proj = ctx.studio.create(
        { kind: 'code', title, statement: String(input.description ?? '').slice(0, 1000), content: JSON.stringify(v.files), source: '' },
        now,
      );
      a.needs.energy -= CREATE_ENERGY_COST;
      world.agentChanged();
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} wrote a code project: "${title}".`,
        data: { artifactId: proj.id, kind: 'code' },
      });
      memory.add('event', `I wrote a code project called "${title}" (#${proj.id}).`, 5, now);
      return okr(`created code project #${proj.id}` + repeatNote(ctx, title, proj.id));
    },
  },
  {
    def: {
      name: 'exhibit',
      description: `Hang one of your artworks on a wall of The Gallery, in slot 0 to ${GALLERY_SLOTS - 1}, replacing whatever hangs there. You must be at The Gallery.`,
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['artifact_id', 'slot'],
        properties: { artifact_id: { type: 'integer' }, slot: { type: 'integer' } },
      },
    },
    run: ({ ctx, world, agent: a, input, name }) => {
      if (a.locationId !== 'gallery') return fail('you must be at The Gallery to hang work');
      const id = Number(input.artifact_id);
      const slot = Number(input.slot);
      const art = ctx.studio.get(id);
      if (!art || art.kind !== 'art') return fail('no artwork with that id');
      if (!Number.isInteger(slot) || slot < 0 || slot >= GALLERY_SLOTS) return fail(`slot must be 0 to ${GALLERY_SLOTS - 1}`);
      ctx.studio.exhibit(id, slot);
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} hangs "${art.title}" in The Gallery.`,
        data: { artifactId: id, slot, exhibit: true },
      });
      return okr(`"${art.title}" now hangs in slot ${slot}`);
    },
  },
];
