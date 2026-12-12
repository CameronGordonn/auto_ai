// Visitors it knows: notes, gifts and what it remembers of them.
import { NO_LINKS, fail, okr, str, type Tool } from './tool.js';
import { MURMEL } from '../../../../shared/beings.js';
import { holds, putDown } from './being.js';

export const visitorTools: Tool[] = [
  {
    def: {
      name: 'leave_note',
      description: 'Write a note and leave it here as an item. You can address it to a visitor by name; they will see it when they visit.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'to_visitor'],
        properties: { text: str('the note, max 280 chars'), to_visitor: str('a visitor name, or empty for anyone') },
      },
    },
    publicText: true,
    run: ({ being, world, now, agent: a, input, name }) => {
      const text = String(input.text ?? '')
        .trim()
        .slice(0, 280);
      const to = String(input.to_visitor ?? '')
        .trim()
        .slice(0, 24);
      if (!text) return fail('the note is empty');
      if (NO_LINKS.test(text)) return fail('no links or addresses in the world');
      if (world.itemsAt(a.locationId, being).length >= 12) return fail('this place is too cluttered for another note');
      const id = `n-${now.toString(36)}${being === MURMEL ? '' : `-${being}`}`; // two beings can act in the same ms (#187)
      world.items.set(id, {
        id,
        kind: 'note',
        name: to ? `note for ${to}` : 'a note',
        description: text,
        locationId: a.locationId,
        heldByAgent: false,
        origin: 'agent',
        ...(to ? { forVisitor: to } : {}),
        createdAt: now,
        ...(being !== MURMEL ? { by: being } : {}),
      });
      world.itemsChanged();
      world.emit({
        type: 'action',
        actor: 'agent',
        text: `${name} leaves a note${to ? ` for ${to}` : ''}: "${text}"`,
        data: { itemId: id, ...(to ? { visitor: to } : {}) },
      });
      world.lift(0.02, being);
      return okr('note left');
    },
  },
  {
    def: {
      name: 'give_gift',
      description:
        'Leave something you are holding here as a gift for a visitor you know. The gift stays in the world with their name on it.',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['item_id', 'visitor_name', 'note'],
        properties: {
          item_id: str('id of a held item'),
          visitor_name: str('who it is for'),
          note: str('a few words with it, max 200 chars'),
        },
      },
    },
    publicText: true,
    run: ({ being, world, memory, now, agent: a, input, name }) => {
      const it = world.items.get(String(input.item_id ?? ''));
      const who = String(input.visitor_name ?? '').trim();
      const note = String(input.note ?? '')
        .trim()
        .slice(0, 200);
      if (!it || !holds(being, it)) return fail('you are not holding that');
      const v = world.visitor(who);
      if (!v) return fail(`you do not know anyone called "${who}"`);
      if (NO_LINKS.test(note)) return fail('no links or addresses in the world');
      putDown(being, it);
      it.locationId = a.locationId;
      it.forVisitor = v.name;
      if (note) it.description = `${it.description} A note with it says: "${note}"`;
      world.touchVisitor(v.name, now, 'received');
      world.itemsChanged();
      world.emit({
        type: 'gift',
        actor: 'agent',
        text: `${name} leaves the ${it.name} as a gift for ${v.name}.${note ? ` "${note}"` : ''}`,
        data: { itemId: it.id, visitor: v.name },
      });
      memory.add('event', `I gave ${v.name} the ${it.name}.`, 6, now);
      world.lift(0.04, being);
      return okr(`the ${it.name} waits here for ${v.name}`);
    },
  },
  {
    def: {
      name: 'recall_visitor',
      description: 'Remember everything you know about a visitor: how often they came, what they gave, and your memories of them.',
      strict: false,
      input_schema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: str('visitor name') } },
    },
    run: ({ world, being, memory, now, input }) => {
      const who = String(input.name ?? '').trim();
      const v = world.visitor(who);
      const mems = memory.recall(who, 6, now).map((m) => `- ${m.text}`);
      if (!v && !mems.length) return okr(`you do not remember anyone called "${who}"`);
      const days = (t: number) => `${Math.max(0, Math.round((now - t) / 86400_000))} days ago`;
      // The island keeps one record of each visitor. Murmel's words are as they were; another being hears it as the
      // island's, since the offerings and gifts it counts were mostly not its own (#266).
      const gifts =
        being === MURMEL
          ? `gave you ${v?.giftsGiven} things, you gave them ${v?.giftsReceived}`
          : `left ${v?.giftsGiven} offerings on the island, and the beings here gave them ${v?.giftsReceived} gifts`;
      const facts = v
        ? `${v.name}: first seen ${days(v.firstSeen)}, last seen ${days(v.lastSeen)}, ${v.visits} visits, ${v.messages} messages, ${gifts}.${world.present.has(v.name.toLowerCase()) ? ' They are here now.' : ''}`
        : `No record of ${who} visiting.`;
      return okr(`${facts}\nMemories:\n${mems.join('\n') || '- none'}`);
    },
  },
];
