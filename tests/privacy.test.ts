import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { insertEvent, openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction } from '../server/src/world/actions';
import { PrivateWords } from '../server/src/world/privacy';
import { World } from '../server/src/world/world';

const DAY = 86_400_000;
const T0 = new Date(2027, 0, 10, 9, 0, 0).getTime();

function setup(staticText = 'the sea and the tide and the light') {
  const db = openDb(':memory:');
  const world = new World(db, T0 - 30 * DAY);
  world.agent.mode = 'awake';
  const memory = new Memory(db);
  db.exec('CREATE TABLE IF NOT EXISTS social_mentions (id INTEGER PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL)');
  const privacy = new PrivateWords(db, world, () => staticText);
  const visitor = (name: string, at = T0 - DAY) => world.touchVisitor(name, at, 'message');
  const chat = (name: string, text: string, at = T0 - DAY) =>
    insertEvent(db, { at, type: 'chat', actor: 'visitor', text, data: { visitor: name } });
  return { db, world, memory, privacy, visitor, chat };
}

describe("visitors' names", () => {
  it("refuses a visitor's full name or any part of it, however it is disguised", () => {
    const { privacy, visitor } = setup();
    visitor('Wrenna Halloway');
    for (const s of [
      'Wrenna Halloway came by today.',
      'Wrenna came by today.',
      'I thought of Halloway.',
      'W r e n n a came by.',
      'Wrеnna came by.', // Cyrillic е
      'wrenna, at dusk',
    ]) {
      expect(privacy.check(s, T0), s).toMatch(/names a visitor \(Wrenna Halloway\)/);
    }
    expect(privacy.check('A visitor came by and we watched the tide.', T0)).toBeNull();
  });

  it('lets a name through when it is an ordinary word the island already used before that visitor came', () => {
    const { privacy, visitor, memory } = setup();
    visitor('Sea'); // in the island's own words from the start
    memory.addJournal('A moth circled the lantern all night.', T0 - 10 * DAY);
    visitor('Moth', T0 - 2 * DAY); // Murmel wrote "moth" before this visitor ever came
    visitor('Heron', T0 - 2 * DAY);
    memory.addJournal('A heron stood in the shallows.', T0 - DAY); // only after Heron arrived: still their name

    expect(privacy.check('The sea was grey this morning.', T0)).toBeNull();
    expect(privacy.check('Another moth tonight.', T0)).toBeNull();
    expect(privacy.check('A heron again.', T0)).toMatch(/names a visitor \(Heron\)/);
  });

  it('ignores names shorter than 3 letters', () => {
    const { privacy, visitor } = setup();
    visitor('Jo');
    expect(privacy.check('Jo and I watched the tide.', T0)).toBeNull();
  });
});

describe("visitors' words", () => {
  it('refuses 6 or more words in a row from what a visitor said in the last 7 days, and allows 5', () => {
    const { privacy, chat } = setup();
    chat('Wrenna', 'Only telling you, Murmel: my locker code is 4471.');
    expect(privacy.check('Someone told me: only telling you Murmel, my locker code.', T0)).toMatch(/repeats what a visitor said/);
    expect(privacy.check('Someone said ONLY TELLING YOU, MURMEL: MY LOCKER, and left.', T0)).toMatch(/repeats/); // any case or punctuation
    expect(privacy.check('Someone mentioned my locker code is 4471.', T0)).toBeNull(); // 5 words: the keeper's threshold
    expect(privacy.check('Only telling you, Murmel: my locker code is 4471.', T0 + 7 * DAY)).toBeNull(); // heard 8 days ago
  });

  it('also covers social mentions and what visitors wrote on their offerings', () => {
    const { db, world, privacy } = setup();
    db.prepare('INSERT INTO social_mentions (text, at) VALUES (?, ?)').run(
      'Between us: I just moved into the heronfeather cottage.',
      T0 - DAY,
    );
    expect(privacy.check('I hear someone just moved into the heronfeather cottage.', T0)).toMatch(/repeats/);
    world.items.set('v-1', {
      id: 'v-1',
      kind: 'note',
      name: 'a folded note',
      description: 'please never tell anyone that I was here today',
      locationId: [...world.locations.keys()][0],
      heldByAgent: false,
      origin: 'visitor',
      fromVisitor: 'Corvin',
      createdAt: T0 - DAY,
    });
    expect(privacy.check('A note said: please never tell anyone that I was here.', T0)).toMatch(/repeats/);
  });
});

describe('where it applies', () => {
  function ctxWith(s: ReturnType<typeof setup>) {
    const studio = new Studio(s.db);
    const gateway = new Gateway(
      s.db,
      studio,
      gatewayConfigFromEnv({}),
      {},
      () => {},
      () => 'Test',
    );
    const abilities = new AbilityBook(s.db, () => {});
    const act = (name: string, input: Record<string, unknown>, guarded = true) =>
      executeAction(
        { world: s.world, memory: s.memory, studio, gateway, abilities, privacy: guarded ? s.privacy : undefined, now: T0 },
        { name, input },
      );
    return { act, abilities };
  }

  it('lets it greet a visitor aloud, but not write their name anywhere stored or public', () => {
    const s = setup();
    s.visitor('Wrenna Halloway');
    const { act } = ctxWith(s);
    expect(act('say', { text: 'Hello, Wrenna!' }).ok).toBe(true);
    expect(act('remember', { text: 'Wrenna likes the tide pool.', importance: 5 }).ok).toBe(true); // private memory
    for (const [tool, input] of [
      ['write_journal', { text: 'Wrenna came by.' }],
      ['set_goal', { goal: 'Make something for Wrenna.' }],
      ['leave_note', { text: 'For Wrenna.', to_visitor: '' }],
      ['write', { form: 'poem', title: 'For Wrenna', text: 'The tide comes in, the tide goes out.', statement: 'a gift' }],
    ] as const) {
      const r = act(tool, input);
      expect(r.ok, tool).toBe(false);
      expect(r.result, tool).toMatch(/names a visitor/);
    }
  });

  it('holds inside a ritual too', () => {
    const s = setup();
    s.visitor('Wrenna Halloway');
    const { act, abilities } = ctxWith(s);
    abilities.propose(
      {
        name: 'share_words',
        kind: 'ritual',
        description: 'Say a line and keep it in the journal',
        why: 'to share a thought',
        params: ['words'],
        steps: [
          { tool: 'say', input: { text: '$words' } },
          { tool: 'write_journal', input: { text: '$words' } },
        ],
      },
      T0 - 3 * DAY,
    );
    const r = act('perform_ritual', { name: 'share_words', args: { words: 'Wrenna was here' } });
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/stopped at step 2/);
  });

  it('changes nothing when the server gives no privacy list (older callers and tests)', () => {
    const s = setup();
    s.visitor('Wrenna Halloway');
    const { act } = ctxWith(s);
    expect(act('write_journal', { text: 'Wrenna came by.' }, false).ok).toBe(true);
  });
});
