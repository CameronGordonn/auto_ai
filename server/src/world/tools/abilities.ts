// Abilities it grows: requests for new ones, and the rituals it has composed (abilities/charter.ts).
import { fail, okr, str, type Tool } from './tool.js';

export const abilityTools: Tool[] = [
  {
    def: {
      name: 'propose_ability',
      description:
        'Decide what you want to be able to do next. kind "ritual": combine actions you already have into a named ritual, with optional $parameters (e.g. a morning greeting: look_around, then say). Rituals that respect your charter become usable immediately. kind "request": ask for a genuinely new ability that needs to be built; your keeper reviews it and may say no. Either way it must respect your charter.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'kind', 'description', 'why'],
        properties: {
          name: str('snake_case name, e.g. morning_greeting'),
          kind: { type: 'string', enum: ['ritual', 'request'] },
          description: str('what the ability does'),
          why: str('why you want it'),
          params: {
            type: 'array',
            items: { type: 'string' },
            description: 'ritual only: up to 3 parameter names, used in step inputs as "$name"',
          },
          steps: {
            type: 'array',
            description: 'ritual only: 1-6 steps, each {tool, input} using actions you already have',
            items: { type: 'object', properties: { tool: { type: 'string' }, input: { type: 'object' } }, required: ['tool', 'input'] },
          },
        },
      },
    },
    run: ({ ctx, world, now, input, name }) => {
      const r = ctx.abilities.propose(input, now);
      if (r.ok)
        world.emit({
          type: 'action',
          actor: 'agent',
          text: `${name} decides it wants a new ability: ${String(input.name ?? '')} — ${String(input.description ?? '').slice(0, 140)}`,
        });
      return r;
    },
  },
  {
    def: {
      name: 'perform_ritual',
      description: 'Perform one of your rituals. Its steps run in order and stop at the first one that fails.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: { name: str('ritual name'), args: { type: 'object', description: 'values for the ritual parameters' } },
      },
    },
    run: ({ ctx, world, input, name, execute }) => {
      if (ctx.inRitual) return fail('rituals cannot contain rituals');
      const ritual = ctx.abilities.activeRitual(String(input.name ?? ''));
      if (!ritual) return fail(`you have no active ritual called "${String(input.name ?? '')}"`);
      const rawArgs =
        input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? (input.args as Record<string, unknown>) : {};
      // Arguments are plain values only: no objects smuggled into step inputs.
      const args: Record<string, unknown> = {};
      for (const p of ritual.params) {
        const v = rawArgs[p];
        if (v === undefined) continue;
        if (typeof v === 'string') args[p] = v.slice(0, 1000);
        else if (typeof v === 'number' && Number.isFinite(v)) args[p] = v;
        else if (typeof v === 'boolean') args[p] = v;
        else return fail(`argument "${p}" must be text, a number or true/false`);
      }
      const steps = ctx.abilities.expand(ritual, args);
      if (typeof steps === 'string') return fail(steps);
      ctx.abilities.used(ritual.id);
      world.emit({ type: 'ritual', actor: 'agent', text: `${name} performs the ritual "${ritual.name}".`, data: { abilityId: ritual.id } });
      const out: string[] = [];
      for (const [i, st] of steps.entries()) {
        const r = execute({ ...ctx, inRitual: true }, { name: st.tool, input: st.input });
        out.push(`${i + 1}. ${st.tool}: ${r.result}`);
        if (!r.ok) return { ok: false, result: `ritual stopped at step ${i + 1}\n${out.join('\n')}` };
      }
      return okr(out.join('\n'));
    },
  },
];
