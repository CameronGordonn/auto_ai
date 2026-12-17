// Its body and mind: moving, holding and eating things, speaking, its journal, memory, goal, sleep, thinking mode and form.
import { GIFT_NOTE_MAX, handOver, hear, nameOf } from '../meeting.js';
import { BODY_SPEC_JSON_SCHEMA, validateBodySpec } from '../../../../shared/form.js';
import { MURMEL, type BeingId } from '../../../../shared/beings.js';
import { type AgentState, type Item, type ThinkingMode } from '../../../../shared/types.js';
import { EDIBLE_KINDS } from '../map.js';
import { perceives, type World } from '../world.js';
import { NO_LINKS, fail, okr, str, type Tool } from './tool.js';

export const FORM_CHANGE_COOLDOWN_MS = 24 * 3600 * 1000;
export const FORM_CHANGE_ENERGY_COST = 0.4;

export const beingTools: Tool[] = [
  {
    def: {
      name: 'move_to',
      description: 'Travel to another location. You travel along paths, so it takes time, and you cannot act again until you arrive.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['location_id'],
        properties: { location_id: str('id of the destination location') },
      },
    },
    run: ({ being, world, agent: a, input, name }) => {
      const to = String(input.location_id ?? '');
      if (!world.locations.has(to)) return fail(`no location called "${to}"`);
      if (to === a.locationId) return fail('you are already there');
      const path = world.startTravel(to, being);
      if (!path) return fail('there is no path there');
      world.emit({ type: 'action', actor: 'agent', text: `${name} sets off for ${world.loc(to).name}.`, data: { path } });
      return okr(`traveling via ${path.map((p) => world.loc(p).name).join(' → ')}`);
    },
  },
  {
    def: {
      name: 'look_around',
      description: 'Look closely at where you are, including every item here.',
      strict: false,
      input_schema: { type: 'object', additionalProperties: false, properties: {} },
    },
    run: ({ world, agent, being }) => okr(describeHere(world, agent, being)),
  },
  {
    def: {
      name: 'pick_up',
      description: 'Pick up an item at your current location.',
      strict: false,
      input_schema: { type: 'object', additionalProperties: false, required: ['item_id'], properties: { item_id: str('id of the item') } },
    },
    run: ({ being, world, agent: a, input, name }) => {
      const it = world.items.get(String(input.item_id ?? ''));
      if (!it || it.heldByAgent || it.locationId !== a.locationId || !perceives(being, it)) return fail('that item is not here');
      if (world.heldItems(being).length >= 5) return fail('you cannot carry more than 5 things');
      it.heldByAgent = true;
      it.locationId = null;
      if (being !== MURMEL) it.heldBy = being; // each being carries its own (#187)
      world.itemsChanged();
      world.emit({ type: 'picked_up', actor: 'agent', text: `${name} picks up the ${it.name}.`, data: { itemId: it.id } });
      return okr(`you are holding the ${it.name}`);
    },
  },
  {
    def: {
      name: 'drop',
      description: 'Put down an item you are holding at your current location.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['item_id'],
        properties: { item_id: str('id of the held item') },
      },
    },
    run: ({ being, world, agent: a, input, name }) => {
      const it = world.items.get(String(input.item_id ?? ''));
      if (!it || !holds(being, it)) return fail('you are not holding that');
      putDown(being, it);
      it.locationId = a.locationId;
      world.itemsChanged();
      world.emit({ type: 'dropped', actor: 'agent', text: `${name} puts down the ${it.name}.`, data: { itemId: it.id } });
      return okr(`you put down the ${it.name}`);
    },
  },
  {
    def: {
      name: 'eat',
      description: 'Eat an edible item (seeds, berries, nectar) that is here or that you are holding.',
      strict: false,
      input_schema: { type: 'object', additionalProperties: false, required: ['item_id'], properties: { item_id: str('id of the item') } },
    },
    run: ({ being, world, agent: a, input, name }) => {
      const it = world.items.get(String(input.item_id ?? ''));
      const here = !it?.heldByAgent && it?.locationId === a.locationId && perceives(being, it);
      if (!it || !(holds(being, it) || here)) return fail('that item is not here');
      if (!EDIBLE_KINDS.has(it.kind)) return fail(`the ${it.name} is not edible`);
      world.items.delete(it.id);
      a.needs.satiety = Math.min(1, a.needs.satiety + 0.35);
      world.lift(0.05, being);
      world.itemsChanged();
      world.agentChanged();
      world.emit({ type: 'ate', actor: 'agent', text: `${name} eats the ${it.name}.`, data: { itemId: it.id } });
      return okr(`you ate the ${it.name}; you feel fuller (satiety ${Math.round(a.needs.satiety * 100)}%)`);
    },
  },
  {
    def: {
      name: 'say',
      description: 'Say something out loud. Anyone visiting can hear it.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: str('what you say, max 280 chars') },
      },
    },
    publicText: true,
    whileTraveling: true,
    run: ({ world, now, being, agent: a, input }) => {
      const text = String(input.text ?? '')
        .slice(0, 280)
        .trim();
      if (!text) return fail('say what?');
      if (NO_LINKS.test(text)) return fail('no links or addresses in the world');
      a.lastSaid = { text, at: now };
      world.agentChanged();
      world.emit({ type: 'said', actor: 'agent', text, at: now });
      // Another being near it hears it too (#188), as untrusted words of its own; apart, nothing more happens.
      const { heard, capped } = hear(world, being, text, now);
      const who = (ids: string[]) => ids.map((id) => nameOf(world, id, being)).join(' and ');
      return okr(
        `said${heard.length ? `; ${who(heard)} heard you` : ''}${capped.length ? `; ${who(capped)} has heard enough from you for this hour and did not hear it` : ''}`,
      );
    },
  },
  {
    def: {
      name: 'give_to_being',
      description:
        'Hand something you are holding to another being near you. It goes straight into its hands, with a few words if you like. Only things change hands, never money.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['item_id', 'to', 'note'],
        properties: {
          item_id: str('id of a held item'),
          to: str("the other being's name"),
          note: str('a few words with it, or empty; max 200 chars'),
        },
      },
    },
    publicText: true,
    run: ({ world, now, being, input, name }) => {
      const it = world.items.get(String(input.item_id ?? ''));
      if (!it || !holds(being, it)) return fail('you are not holding that');
      const to = String(input.to ?? '').trim();
      const note = String(input.note ?? '')
        .trim()
        .slice(0, GIFT_NOTE_MAX);
      if (NO_LINKS.test(note) || NO_LINKS.test(it.name)) return fail('no links or addresses in the world');
      const r = handOver(world, being, to, it, note, now);
      if (!r.ok)
        return fail(r.why === 'capped' ? `${to} has had enough from you for this hour; try later` : `no being called "${to}" is near you`);
      const them = nameOf(world, r.to, being);
      world.emit({ type: 'action', actor: 'agent', text: `${name} hands the ${it.name} to ${them}.`, data: { itemId: it.id, to: r.to } });
      world.lift(0.03, being);
      return okr(`${them} has the ${it.name} now`);
    },
  },
  {
    def: {
      name: 'write_journal',
      description: 'Write an entry in your private-but-public journal. Visitors can read it.',
      input_schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: str('the entry') } },
    },
    publicText: true,
    whileTraveling: true,
    run: ({ world, memory, now, input }) => {
      const text = String(input.text ?? '')
        .slice(0, 4000)
        .trim();
      if (!text) return fail('empty entry');
      if (NO_LINKS.test(text)) return fail('no links or addresses in your journal; visitors read it');
      memory.addJournal(text, now);
      world.emit({ type: 'journal', actor: 'agent', text, at: now });
      return okr('written');
    },
  },
  {
    def: {
      name: 'remember',
      description: 'Save something to long-term memory so you can recall it later.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'importance'],
        properties: { text: str('what to remember'), importance: { type: 'integer', description: '1 (trivial) to 10 (life-changing)' } },
      },
    },
    whileTraveling: true,
    run: ({ memory, now, input }) => {
      const text = String(input.text ?? '')
        .slice(0, 1000)
        .trim();
      const importance = Math.max(1, Math.min(10, Math.round(Number(input.importance) || 3)));
      if (!text) return fail('remember what?');
      memory.add('note', text, importance, now);
      return okr('remembered');
    },
  },
  {
    def: {
      name: 'set_goal',
      description: 'Set or replace your current goal.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['goal'],
        properties: { goal: str('your goal, in your own words') },
      },
    },
    publicText: true,
    run: ({ world, agent: a, input, now }) => {
      a.goal = String(input.goal ?? '')
        .slice(0, 300)
        .trim();
      a.goalSetAt = now;
      world.agentChanged();
      world.emit({ type: 'action', actor: 'agent', text: `New goal: ${a.goal}` });
      return okr('goal set');
    },
  },
  {
    def: {
      name: 'sleep_for',
      description:
        'Sleep for some minutes. Sleep restores energy and costs almost nothing. You will not think or make anything while asleep, and visitors find you asleep.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['minutes'],
        properties: { minutes: { type: 'integer', description: '5 to 720' } },
      },
    },
    run: ({ world, now, agent: a, input, name }) => {
      const minutes = Math.max(5, Math.min(720, Math.round(Number(input.minutes) || 30)));
      a.mode = 'sleeping';
      a.sleepUntil = now + minutes * 60_000;
      world.agentChanged();
      world.emit({ type: 'slept', actor: 'agent', text: `${name} curls up to sleep for ${minutes} minutes.`, data: { minutes } });
      return okr(`sleeping for ${minutes} minutes`);
    },
  },
  {
    def: {
      name: 'set_thinking_mode',
      description:
        'Choose how deeply you will think on your next moments: quick (cheapest), normal, or deep (most expensive). This spends your own money.',
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['mode'],
        properties: { mode: { type: 'string', enum: ['quick', 'normal', 'deep'] } },
      },
    },
    run: ({ world, agent: a, input }) => {
      const mode = String(input.mode) as ThinkingMode;
      if (!['quick', 'normal', 'deep'].includes(mode)) return fail('mode must be quick, normal or deep');
      a.thinkingMode = mode;
      world.agentChanged();
      return okr(`thinking mode is now ${mode}`);
    },
  },
  {
    def: {
      name: 'change_form',
      description: `Transform your body into a new form. Costs ${FORM_CHANGE_ENERGY_COST * 100}% energy and can happen at most once a day. Provide the complete new body.`,
      strict: false,
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['form', 'reason'],
        properties: { form: BODY_SPEC_JSON_SCHEMA, reason: str('why you are changing') },
      },
    },
    run: ({ world, memory, now, agent: a, input, name }) => {
      const last = a.identity.formHistory.at(-1)?.at ?? a.identity.bornAt;
      if (now - last < FORM_CHANGE_COOLDOWN_MS) return fail('your body is not ready to change again yet');
      if (a.needs.energy < FORM_CHANGE_ENERGY_COST) return fail('you do not have enough energy to transform');
      const v = validateBodySpec(input.form);
      if (!v.ok) return fail(`invalid form: ${v.errors.join('; ')}`);
      const reason = String(input.reason ?? '').slice(0, 500);
      a.identity.formHistory.push({ at: now, form: a.identity.form, reason });
      a.identity.form = v.spec;
      a.needs.energy -= FORM_CHANGE_ENERGY_COST;
      world.agentChanged();
      world.emit({ type: 'form_changed', actor: 'agent', text: `${name} transforms. "${reason}"`, data: { form: v.spec } });
      memory.add('event', `I changed my body. Reason: ${reason}`, 8, now);
      return okr('you have transformed');
    },
  },
];

/** Whether this being is holding the item (#187: each being its own; items from before beings had ids are Murmel's). */
export const holds = (being: BeingId, it: Item): boolean => it.heldByAgent && (it.heldBy ?? MURMEL) === being;

/** Lets go of a held item. What another being puts down stays its own (#187); what Murmel puts down reads as before. */
export function putDown(being: BeingId, it: Item): void {
  it.heldByAgent = false;
  delete it.heldBy;
  if (being !== MURMEL) it.by = being;
}

function describeHere(world: World, agent: AgentState, being: BeingId): string {
  const here = world.loc(agent.locationId);
  const items = world.itemsAt(here.id, being);
  const itemText = items.length
    ? items.map((i) => `- [${i.id}] ${i.name}: ${i.description}${i.fromVisitor ? ` (left by ${i.fromVisitor})` : ''}`).join('\n')
    : '- nothing';
  const exits = here.neighbors.map((n) => `${world.loc(n).name} [${n}]`).join(', ');
  return `${here.name}: ${here.description}\nItems here:\n${itemText}\nPaths lead to: ${exits}`;
}
