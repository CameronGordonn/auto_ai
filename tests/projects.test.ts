// Multi-day projects (#192): the limits, the public-text checks, the perception line, the public view and persistence.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SEED_FORM } from '../shared/form';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Memory } from '../server/src/brain/memory';
import { perception } from '../server/src/brain/prompt';
import { insertEvent, openDb, type DB } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { publicRoutes, type PublicDeps } from '../server/src/routes/public';
import { Studio } from '../server/src/studio/artifacts';
import { executeAction, WORLD_TOOLS } from '../server/src/world/actions';
import { PrivateWords } from '../server/src/world/privacy';
import { MAX_STEP_CHARS } from '../server/src/world/projects';
import { World } from '../server/src/world/world';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function setup(db: DB = openDb(':memory:')) {
  const world = new World(db, NOW);
  world.agent.mode = 'awake';
  world.agent.identity = { name: 'Ilo', selfDescription: '', form: SEED_FORM, bornAt: NOW - 30 * DAY, formHistory: [] };
  const studio = new Studio(db);
  const gateway = new Gateway(
    db,
    studio,
    gatewayConfigFromEnv({}),
    {},
    () => {},
    () => 'Ilo',
  );
  const memory = new Memory(db);
  db.exec('CREATE TABLE IF NOT EXISTS social_mentions (id INTEGER PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL)');
  const privacy = new PrivateWords(db, world, () => 'the sea and the tide and the light');
  const abilities = new AbilityBook(db, () => {});
  const act = (name: string, input: Record<string, unknown>, now = NOW) =>
    executeAction({ world, memory, studio, gateway, abilities, privacy, now }, { name, input });
  const see = (now = NOW) =>
    perception({
      world,
      now,
      wallet: { balance: 5, spentToday: 0, dailyCap: 1, burnPerDay: 0.1, incomeLast7d: 0, hibernating: false, capReached: false },
      newEvents: [],
      lastResults: [],
      memories: [],
      beliefs: [],
      work: [],
    });
  return { db, world, memory, act, see };
}

const ZINE = ['gather shells', 'draw the shells', 'write the captions', 'lay out the pages', 'print it'];

describe('the project tools', () => {
  it('are three more tools, in their own family', () => {
    expect(WORLD_TOOLS.slice(-3).map((t) => t.name)).toEqual(['start_project', 'advance_project', 'set_aside_project']);
  });

  it('start a project, mark its steps done one at a time, and finish it', () => {
    const { world, memory, act } = setup();
    const r = act('start_project', { title: 'Tide zine', steps: ['gather shells', 'draw them', 'bind the pages'] });
    expect(r).toEqual({ ok: true, result: 'project #1 "Tide zine" started; step 1 of 3: "gather shells"' });
    expect(act('advance_project', { project_id: 1, note: 'found a blue one by the jetty' }, NOW + DAY).result).toBe(
      'step 1 of 3 done; next: "draw them"',
    );
    // A number written as "#1", as its perception shows it, names the same project.
    expect(act('advance_project', { project_id: '#1' }, NOW + 2 * DAY).result).toBe('step 2 of 3 done; next: "bind the pages"');
    expect(act('advance_project', { project_id: 1 }, NOW + 3 * DAY).result).toBe('step 3 of 3 done; "Tide zine" is finished');
    const p = world.projects.get(1)!;
    expect(p).toMatchObject({ status: 'finished', endedAt: NOW + 3 * DAY });
    expect(p.steps.map((s) => s.doneAt)).toEqual([NOW + DAY, NOW + 2 * DAY, NOW + 3 * DAY]);
    expect(act('advance_project', { project_id: 1 }).result).toBe('"Tide zine" is already finished');
    // Its step notes become memories.
    expect(memory.since(0).map((m) => m.text)).toContain(
      'In my project "Tide zine" I finished step 1 of 3 ("gather shells"): found a blue one by the jetty',
    );
  });

  it('with none open, a wrong number says so and how to begin one', () => {
    const { act } = setup();
    expect(act('advance_project', { project_id: 0, note: 'shared the poem' }).result).toBe(
      'you have no project #0; you have no open projects (start_project begins one)',
    );
  });

  it('keep to the limits: a title, 2 to 8 short steps, and at most 2 open at once', () => {
    const { act } = setup();
    expect(act('start_project', { title: '', steps: ZINE }).result).toBe('a project needs a title');
    expect(act('start_project', { title: 'x'.repeat(81), steps: ZINE }).result).toMatch(/keep the title to 80/);
    expect(act('start_project', { title: 'One', steps: ['just this'] }).result).toBe('a project has 2 to 8 steps');
    expect(act('start_project', { title: 'Nine', steps: Array.from({ length: 9 }, (_, i) => `step ${i}`) }).result).toBe(
      'a project has 2 to 8 steps',
    );
    expect(act('start_project', { title: 'Nothing', steps: 'gather, draw' }).result).toBe('a project has 2 to 8 steps');
    expect(act('start_project', { title: 'Blank', steps: ['gather', '  '] }).result).toBe('a step is empty');
    expect(act('start_project', { title: 'Long', steps: ['gather', 'y'.repeat(MAX_STEP_CHARS + 1)] }).result).toBe(
      `step 2 is longer than ${MAX_STEP_CHARS} characters`,
    );
    expect(act('start_project', { title: 'Tide zine', steps: ZINE }).ok).toBe(true);
    expect(act('start_project', { title: 'Lantern song', steps: ['hum it', 'write it down'] }).ok).toBe(true);
    expect(act('start_project', { title: 'Third', steps: ['a', 'b'] }).result).toBe(
      'you already have 2 open projects (#1 "Tide zine", #2 "Lantern song"); finish or set one aside first',
    );
    // Setting one aside frees a place, and it stays in the record.
    expect(act('set_aside_project', { project_id: 2, reason: 'the tune slipped away' }).result).toBe(
      '"Lantern song" is set aside; it stays in your record',
    );
    expect(act('set_aside_project', { project_id: 2 }).result).toBe('"Lantern song" is already set aside');
    // A wrong or missing number is told which projects are open, so the next try can name one (#325).
    expect(act('advance_project', { project_id: 99 }).result).toBe('you have no project #99; your open projects are #1 "Tide zine"');
    expect(act('advance_project', { project_id: 'soon' }).result).toBe('you have no project #soon; your open projects are #1 "Tide zine"');
    expect(act('advance_project', { note: 'wrote a verse' }).result).toBe(
      'you have not said which project; your open projects are #1 "Tide zine"',
    );
    expect(act('start_project', { title: 'Third', steps: ['a', 'b'] }).ok).toBe(true);
  });

  it('check the title and every step as public text: no links, no visitor names or words', () => {
    const { db, world, act } = setup();
    world.touchVisitor('Wrenna Halloway', NOW - DAY, 'message');
    insertEvent(db, {
      at: NOW - DAY,
      type: 'chat',
      actor: 'visitor',
      text: 'the lighthouse keeper sang to the gulls at noon',
      data: { visitor: 'Wrenna Halloway' },
    });
    expect(act('start_project', { title: 'See quillmarsh.com', steps: ZINE }).result).toBe(
      'no links, web addresses or contact details in the world',
    );
    expect(act('start_project', { title: 'Zine', steps: ['gather', 'post it at quillmarsh dot com'] }).result).toBe(
      'no links, web addresses or contact details in the world',
    );
    expect(act('start_project', { title: 'A zine for Wrenna', steps: ZINE }).result).toMatch(/names a visitor/);
    expect(act('start_project', { title: 'Zine', steps: ['gather', 'ask Halloway'] }).result).toMatch(/names a visitor/);
    expect(act('start_project', { title: 'Zine', steps: ['the lighthouse keeper sang to the gulls', 'print'] }).result).toMatch(
      /repeats what a visitor said/,
    );
    // Split across steps, or between the title and a step, so that no single line gives it away.
    expect(act('start_project', { title: 'Zine', steps: ['the lighthouse keeper', 'sang to the gulls'] }).result).toMatch(
      /repeats what a visitor said/,
    );
    expect(act('start_project', { title: 'The lighthouse keeper sang', steps: ['to the gulls', 'print'] }).result).toMatch(
      /repeats what a visitor said/,
    );
    for (const steps of [
      ['visit quillmarsh', 'dot com'], // read with spaces
      ['visit quillmarsh', '.me and the sea'], // glued end to start
      ['visit quillmarsh.', '.me and the sea'], // glued, without the first line's full stop
      ['visit quillmarsh', 'com'], // a line that is only a TLD
      ['visit quillmarsh', '.com'],
    ])
      expect(act('start_project', { title: 'Zine', steps }).result, steps.join(' | ')).toBe(
        'Read together, your title and steps look like a link or contact details; reword them.',
      );
    expect(world.projects.list()).toEqual([]);
  });

  it('accepts ordinary lists whose lines only look like a link when glued with a full stop', () => {
    for (const steps of [
      ['sketch the gull', 'shop for frames'],
      ['write three drafts', 'store them in the hut'],
      ['write the first letter.', 'to the tide'],
      ['climb the tower.', 'top of the tower'],
      ['make a net', 'net the fish'],
      ['find the site', 'link the paths', 'info for visitors'],
    ]) {
      const { act } = setup();
      expect(act('start_project', { title: 'A small plan.', steps }).result, steps.join(' | ')).toMatch(/^project #1 /);
    }
    // A one-word title that is also a TLD is just a title: nothing comes before it to make a link.
    for (const title of ['Shop', 'Link', 'Store', 'Online']) {
      const { act } = setup();
      expect(act('start_project', { title, steps: ['sketch the gull', 'frame it'] }).result, title).toMatch(/^project #1 /);
    }
  });
});

describe('what it perceives', () => {
  it('nothing when it has no projects, then one plain line of fact for each open one', () => {
    const { act, see } = setup();
    expect(see()).not.toContain('Projects:');
    act('start_project', { title: 'Tide zine', steps: ZINE }, NOW - 4 * DAY);
    act('advance_project', { project_id: 1 }, NOW - 3 * DAY);
    act('advance_project', { project_id: 1 }, NOW - 2 * DAY);
    act('start_project', { title: 'Lantern song', steps: ['hum it', 'write it down'] }, NOW - 1000);
    expect(see()).toContain(
      'Projects: #1 "Tide zine", step 3 of 5 ("write the captions"), started 4 days ago; #2 "Lantern song", step 1 of 2 ("hum it"), started today.',
    );
    act('set_aside_project', { project_id: 1 });
    act('set_aside_project', { project_id: 2 });
    expect(see()).not.toContain('Projects:');
  });
});

describe('the public view', () => {
  it('shows titles and progress, never its notes or reasons', () => {
    const { db, world, memory, act } = setup();
    act('start_project', { title: 'Tide zine', steps: ['gather shells', 'draw them'] });
    act('advance_project', { project_id: 1, note: 'a private thought about the jetty' });
    act('start_project', { title: 'Lantern song', steps: ['hum it', 'write it down'] });
    act('set_aside_project', { project_id: 2, reason: 'a private reason' });
    const route = publicRoutes({ db, world, memory } as unknown as PublicDeps).find((r) => r.path === '/api/projects')!;
    let body = '';
    const res = { writeHead: () => res, setHeader: () => res, end: (b: string) => (body = b) };
    void route.handle({ res, url: new URL('http://x/api/projects'), ip: '' } as never);
    const list = JSON.parse(body);
    // Open ones first, then the newest closed ones.
    expect(list).toEqual([
      {
        id: 1,
        title: 'Tide zine',
        steps: [
          { text: 'gather shells', done: true },
          { text: 'draw them', done: false },
        ],
        status: 'open',
        startedAt: NOW,
        endedAt: null,
      },
      {
        id: 2,
        title: 'Lantern song',
        steps: [
          { text: 'hum it', done: false },
          { text: 'write it down', done: false },
        ],
        status: 'set_aside',
        startedAt: NOW,
        endedAt: NOW,
      },
    ]);
    expect(body).not.toContain('private');
  });

  it('never drops an old open project behind newer closed ones', () => {
    const { world, act } = setup();
    act('start_project', { title: 'The long one', steps: ['begin', 'keep going'] }, NOW - 60 * DAY);
    for (let i = 0; i < 25; i++) {
      act('start_project', { title: `Short ${i}`, steps: ['try', 'stop'] }, NOW - 50 * DAY + i);
      act('set_aside_project', { project_id: i + 2 }, NOW - 50 * DAY + i);
    }
    const shown = world.projects.publicList(20);
    expect(shown).toHaveLength(21);
    expect(shown[0]).toMatchObject({ id: 1, title: 'The long one', status: 'open' });
    expect(shown[1].title).toBe('Short 24');
  });
});

describe('across a restart', () => {
  it('keeps open, finished and set-aside projects with their progress', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmel-projects-'));
    try {
      const path = join(dir, 'world.db');
      const first = setup(openDb(path));
      first.act('start_project', { title: 'Tide zine', steps: ZINE });
      first.act('advance_project', { project_id: 1 }, NOW + DAY);
      first.act('start_project', { title: 'Lantern song', steps: ['hum it', 'write it down'] });
      first.act('set_aside_project', { project_id: 2 });
      first.db.close();

      const again = setup(openDb(path));
      expect(again.world.projects.open().map((p) => p.title)).toEqual(['Tide zine']);
      expect(again.world.projects.get(1)!.steps[0].doneAt).toBe(NOW + DAY);
      expect(again.world.projects.get(2)!.status).toBe('set_aside');
      expect(again.see(NOW + DAY)).toContain('Projects: #1 "Tide zine", step 2 of 5 ("draw the shells"), started yesterday.');
      expect(again.act('advance_project', { project_id: 1 }, NOW + 2 * DAY).result).toBe('step 2 of 5 done; next: "write the captions"');
      again.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
