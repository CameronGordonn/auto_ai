// Writing, composing, and performing either for whoever is visiting.
import { WRITING_FORMS } from '../../studio/artifacts.js';
import { SCORE_SCHEMA, validateScore } from '../../studio/music.js';
import { fail, okr, repeatNote, str, type Tool } from './tool.js';
import { MAX_CREATIONS_PER_DAY, CREATE_ENERGY_COST } from './making.js';

export const wordsAndMusicTools: Tool[] = [
  {
    def: {
      name: 'write',
      description: 'Write a piece: a poem, story, letter, essay, song lyrics or a little zine. It is kept in your studio like your art.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['form', 'title', 'text', 'statement'],
        properties: {
          form: { type: 'string', enum: [...WRITING_FORMS] },
          title: str('title, max 80 chars'),
          text: str('the piece itself, max 12000 chars'),
          statement: str('a sentence or two about it'),
        },
      },
    },
    publicText: true,
    run: ({ being, ctx, world, memory, now, agent: a, input, name }) => {
      if (ctx.studio.countSince(now - 86400_000) >= MAX_CREATIONS_PER_DAY) return fail('you have made enough today; rest your hands');
      if (a.needs.energy < CREATE_ENERGY_COST) return fail('you are too tired to write');
      const form = String(input.form ?? '');
      if (!(WRITING_FORMS as readonly string[]).includes(form)) return fail(`form must be one of ${WRITING_FORMS.join(', ')}`);
      const title = String(input.title ?? '')
        .trim()
        .slice(0, 80);
      const text = String(input.text ?? '').trim();
      if (!title) return fail('give it a title');
      if (text.length < 20) return fail('that is too short to keep');
      if (text.length > 12000) return fail('that is longer than 12000 characters');
      const w = ctx.studio.create(
        { kind: 'writing', title, statement: String(input.statement ?? '').slice(0, 1000), content: text, source: form },
        now,
      );
      a.needs.energy -= CREATE_ENERGY_COST;
      world.agentChanged();
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} wrote a ${form.replace('_', ' ')}: "${title}".`,
        data: { artifactId: w.id, kind: 'writing' },
      });
      memory.add('event', `I wrote a ${form} called "${title}" (#${w.id}).`, 5, now);
      world.lift(0.05, being);
      return okr(`wrote #${w.id}` + repeatNote(ctx, title, w.id));
    },
  },
  {
    def: {
      name: 'compose_music',
      description: 'Compose a short piece of music as a score. Visitors hear it when you perform it.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'statement', 'score'],
        properties: { title: str('title, max 80 chars'), statement: str('a sentence or two about it'), score: SCORE_SCHEMA },
      },
    },
    publicText: true,
    run: ({ being, ctx, world, memory, now, agent: a, input, name }) => {
      if (ctx.studio.countSince(now - 86400_000) >= MAX_CREATIONS_PER_DAY) return fail('you have made enough today; rest your hands');
      if (a.needs.energy < CREATE_ENERGY_COST) return fail('you are too tired to compose');
      const title = String(input.title ?? '')
        .trim()
        .slice(0, 80);
      if (!title) return fail('give it a title');
      const v = validateScore(input.score);
      if (!v.ok) return fail(`the score does not work: ${v.error}`);
      const m = ctx.studio.create(
        { kind: 'music', title, statement: String(input.statement ?? '').slice(0, 1000), content: JSON.stringify(v.score), source: '' },
        now,
      );
      a.needs.energy -= CREATE_ENERGY_COST;
      world.lift(0.05, being);
      world.agentChanged();
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} composed "${title}" (${Math.round(v.seconds)}s).`,
        data: { artifactId: m.id, kind: 'music' },
      });
      memory.add('event', `I composed a piece called "${title}" (#${m.id}).`, 5, now);
      return okr(`composed #${m.id}, ${Math.round(v.seconds)} seconds long` + repeatNote(ctx, title, m.id));
    },
  },
  {
    def: {
      name: 'perform',
      description: 'Perform one of your pieces of music or writing for whoever is here. Visitors present will hear or read it.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['artifact_id'],
        properties: { artifact_id: { type: 'integer' } },
      },
    },
    run: ({ being, ctx, world, agent: a, input, name }) => {
      const w = ctx.studio.get(Number(input.artifact_id));
      if (!w || (w.kind !== 'music' && w.kind !== 'writing')) return fail('you can perform your music or writing');
      if (a.needs.energy < 0.02) return fail('you are too tired to perform');
      a.needs.energy -= 0.02;
      world.lift(0.03, being);
      world.agentChanged();
      const audience = world.present.size;
      world.emit({
        type: 'performed',
        actor: 'agent',
        text: w.kind === 'music' ? `${name} plays "${w.title}".` : `${name} reads "${w.title}" aloud.`,
        data:
          w.kind === 'music'
            ? { artifactId: w.id, kind: 'music', score: JSON.parse(w.content) }
            : { artifactId: w.id, kind: 'writing', text: w.content.slice(0, 2000) },
      });
      return okr(
        audience
          ? `you performed "${w.title}" for ${audience} visitor${audience === 1 ? '' : 's'}`
          : `you performed "${w.title}" to an empty room`,
      );
    },
  },
];
