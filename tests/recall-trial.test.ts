// The recall trial (#367): the mode randomised per day by a pre-registered, seeded calendar, and behaviour counted per day.
import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { Brain } from '../server/src/brain/loop';
import { DEFAULT_RECALL, Memory, recallSettingsFromEnv } from '../server/src/brain/memory';
import {
  MAX_RUN,
  MAX_TRIAL_DAYS,
  addDays,
  longestRun,
  mulberry32,
  parseTrial,
  trialCalendar,
  trialProblem,
} from '../server/src/brain/recall-trial';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import type { Decision, LLMProvider, ToolCall } from '../server/src/llm/provider';
import { SettingsError, settingsProblems } from '../server/src/settings';
import { Studio } from '../server/src/studio/artifacts';
import { dayOf } from '../server/src/world/digest';
import { distinctPlaces, Metrics } from '../server/src/world/metrics';
import { World } from '../server/src/world/world';

const START = '2026-12-24';
const NOON = (day: string) => new Date(`${day}T12:00:00`).getTime();
const modes = (cal: ReturnType<typeof trialCalendar>) => cal.map((d) => d.mode);

describe('trialCalendar', () => {
  it('is deterministic: the same start, days and seed give the same calendar', () => {
    expect(trialCalendar(START, 14, 20261224)).toEqual(trialCalendar(START, 14, 20261224));
  });

  it('runs on consecutive days from the start, across month and year ends', () => {
    const cal = trialCalendar('2026-12-30', 6, 1);
    expect(cal.map((d) => d.day)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04']);
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('is balanced: exactly half penalty days, half today days', () => {
    for (const days of [2, 4, 14, 30, MAX_TRIAL_DAYS])
      for (const seed of [0, 1, 7, 20261224]) {
        const m = modes(trialCalendar(START, days, seed));
        expect(m.filter((x) => x === 'penalty')).toHaveLength(days / 2);
        expect(m.filter((x) => x === 'today')).toHaveLength(days / 2);
      }
  });

  it(`never has more than ${MAX_RUN} days of one mode in a row`, () => {
    for (let seed = 0; seed < 200; seed++) expect(longestRun(modes(trialCalendar(START, 14, seed)))).toBeLessThanOrEqual(MAX_RUN);
    expect(longestRun(['today', 'today', 'penalty', 'penalty', 'penalty', 'today'])).toBe(3);
  });

  it('changes order with the seed', () => {
    const orders = new Set(Array.from({ length: 20 }, (_, seed) => modes(trialCalendar(START, 14, seed)).join()));
    expect(orders.size).toBeGreaterThan(10);
    expect(modes(trialCalendar(START, 14, 1))).not.toEqual(modes(trialCalendar(START, 14, 2)));
  });

  it('is built on a seeded generator in [0, 1)', () => {
    const a = mulberry32(5);
    const b = mulberry32(5);
    const xs = Array.from({ length: 50 }, () => a());
    expect(xs).toEqual(Array.from({ length: 50 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('refuses a bad plan', () => {
    expect(() => trialCalendar(START, 13, 1)).toThrow(/even/);
  });
});

describe('RECALL_TRIAL', () => {
  const trialEnv = { RECALL_TRIAL: `${START}:14:20261224` };

  it('is unset by default: settings are exactly the old ones', () => {
    expect(recallSettingsFromEnv({})).toEqual(DEFAULT_RECALL);
    expect(recallSettingsFromEnv({})).not.toHaveProperty('trial');
    expect(recallSettingsFromEnv({ RECALL_TRIAL: '  ' })).toEqual(DEFAULT_RECALL);
    expect(settingsProblems({})).toEqual([]);
  });

  it('parses start, days and seed, and keeps the penalty settings for penalty days', () => {
    expect(parseTrial(trialEnv.RECALL_TRIAL)).toEqual({ start: START, days: 14, seed: 20261224 });
    const s = recallSettingsFromEnv({ ...trialEnv, RECALL_PENALTY: '1', RECALL_PENALTY_WINDOW: '3' });
    expect(s).toMatchObject({ mode: 'today', penalty: 1, window: 3, trial: { start: START, days: 14, seed: 20261224 } });
    expect(s.trial!.byDay.size).toBe(14);
    expect(settingsProblems(trialEnv)).toEqual([]);
  });

  it.each([
    ['a bad date', '2026-13-40:14:1'],
    ['a date that is not a date', 'tomorrow:14:1'],
    ['an impossible day', '2027-02-30:14:1'],
    ['odd days', `${START}:13:1`],
    ['negative days', `${START}:-14:1`],
    ['zero days', `${START}:0:1`],
    ['too many days', `${START}:1000:1`],
    ['a negative seed', `${START}:14:-1`],
    ['a seed that is not a number', `${START}:14:abc`],
    ['a missing seed', `${START}:14`],
    ['an extra part', `${START}:14:1:2`],
  ])('refuses %s at startup', (_why, raw) => {
    expect(trialProblem(raw)).toMatch(/RECALL_TRIAL/);
    expect(settingsProblems({ RECALL_TRIAL: raw }).join()).toMatch(/RECALL_TRIAL/);
    expect(() => recallSettingsFromEnv({ RECALL_TRIAL: raw })).toThrow(SettingsError);
  });
});

describe('the mode on a day', () => {
  const memory = (env: Record<string, string>) => new Memory(openDb(':memory:'), 'murmel', recallSettingsFromEnv(env));
  const cal = trialCalendar(START, 14, 20261224);
  const TRIAL = `${START}:14:20261224`;

  it("is the calendar's mode for each local day of the trial", () => {
    const m = memory({ RECALL_TRIAL: TRIAL });
    for (const d of cal) expect(m.modeAt(NOON(d.day))).toBe(d.mode);
  });

  it('switches at midnight, without a restart', () => {
    const m = memory({ RECALL_TRIAL: TRIAL });
    for (let i = 0; i + 1 < cal.length; i++) {
      const midnight = new Date(`${cal[i + 1].day}T00:00:00`).getTime();
      expect(m.modeAt(midnight - 1)).toBe(cal[i].mode);
      expect(m.modeAt(midnight)).toBe(cal[i + 1].mode);
    }
  });

  it('falls back to RECALL_MODE before the start and after the end', () => {
    const before = NOON('2026-12-23');
    const after = NOON('2027-01-07');
    expect(memory({ RECALL_TRIAL: TRIAL }).modeAt(before)).toBe('today');
    expect(memory({ RECALL_TRIAL: TRIAL, RECALL_MODE: 'frozen' }).modeAt(before)).toBe('frozen');
    expect(memory({ RECALL_TRIAL: TRIAL, RECALL_MODE: 'frozen' }).modeAt(after)).toBe('frozen');
    expect(memory({ RECALL_TRIAL: TRIAL, RECALL_MODE: 'penalty' }).modeAt(after)).toBe('penalty');
  });

  it('is won by the trial inside its window, even over RECALL_MODE', () => {
    const m = memory({ RECALL_TRIAL: TRIAL, RECALL_MODE: 'frozen' });
    for (const d of cal) expect(m.modeAt(NOON(d.day))).toBe(d.mode);
  });

  it('is RECALL_MODE always when there is no trial', () => {
    expect(memory({}).modeAt(NOON(START))).toBe('today');
    expect(memory({ RECALL_MODE: 'penalty' }).modeAt(NOON(START))).toBe('penalty');
  });

  it('holds back a recalled memory on a penalty day, and not on a today day', () => {
    const week = 7 * 24 * 3_600_000;
    const pday = cal.find((d) => d.mode === 'penalty')!.day;
    const tday = cal.find((d) => d.mode === 'today')!.day;
    const filled = (day: string) => {
      const m = memory({ RECALL_TRIAL: TRIAL, RECALL_PENALTY: '4' });
      for (let i = 0; i < 6; i++)
        m.insert({ kind: 'observation', text: `lantern stone ${i}`, importance: 5, at: NOON(day) - week, last_accessed: NOON(day) - week });
      return m;
    };
    const p = filled(pday);
    const first = p.recall('lantern stone', 2, NOON(pday)).map((x) => x.id);
    const second = p.recall('lantern stone', 2, NOON(pday) + 1000).map((x) => x.id);
    expect(second.some((id) => first.includes(id))).toBe(false);
    const t = filled(tday);
    const firstT = t.recall('lantern stone', 2, NOON(tday)).map((x) => x.id);
    const secondT = t.recall('lantern stone', 2, NOON(tday) + 1000).map((x) => x.id);
    expect(secondT).toEqual(firstT); // a recalled memory is fresher, so today's recall repeats it
  });
});

/** A model that decides each moment's calls by a script, and says nothing else. */
class Scripted implements LLMProvider {
  readonly name = 'scripted';
  private n = 0;
  constructor(private script: (n: number) => ToolCall[]) {}
  async decide(): Promise<Decision> {
    return {
      thought: '',
      calls: this.script(this.n++),
      usage: { provider: 'mock', model: 'mock', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  }
}

describe('behaviour counted per day', () => {
  const NOW = new Date(2027, 0, 10, 9, 0, 0).getTime();

  function setup(env: Record<string, string>, script: (n: number, world: World) => ToolCall[]) {
    const db = openDb(':memory:');
    const world = new World(db, NOW);
    const memory = new Memory(db, 'murmel', recallSettingsFromEnv(env));
    const studio = new Studio(db);
    const gateway = new Gateway(
      db,
      studio,
      gatewayConfigFromEnv({}),
      {},
      () => {},
      () => 'Test',
    );
    const ledger = new Ledger(db, { startUsd: 1, dailyCapUsd: 1e9, hibernateBelowUsd: 0.1, localUsdPerMTok: 0 }, NOW);
    const model = new Scripted((n) => script(n, world));
    const abilities = new AbilityBook(db, () => {});
    const brain = new Brain(db, world, memory, ledger, model, studio, gateway, abilities, {
      thinkIntervalMs: 1000,
      idleMaxIntervalMs: 1000,
      maxActionsPerMoment: 5,
      reflectImportanceThreshold: 1e9,
      recallK: 8,
    });
    const metrics = new Metrics(db);
    brain.metrics = metrics;
    world.body('murmel').mode = 'awake';
    return { world, brain, metrics };
  }

  /** Runs `n` moments, letting any trip finish after each; returns the day's counts. */
  async function run(h: ReturnType<typeof setup>, n: number) {
    let now = NOW;
    for (let i = 0; i < n; i++) {
      await h.brain.step(now);
      for (let t = 0; t < 400 && h.world.body('murmel').travel; t++) {
        now += 2000;
        h.world.tick(2000, now);
      }
      now += 2000;
      h.world.tick(2000, now);
    }
    return h.metrics.byDay([dayOf(NOW)])[dayOf(NOW)];
  }

  it('counts a goal change, not the same goal set again', async () => {
    const h = setup({}, (n) => [{ name: 'set_goal', input: { goal: n < 2 ? 'tend the garden' : 'sing' } }]);
    const day = await run(h, 3);
    expect(day['goal_changes:murmel']).toBe(2); // '' -> garden, garden -> garden (not counted), garden -> sing
  });

  it('counts a move to another place, not a refused move to where it is', async () => {
    const h = setup({}, (n, world) => {
      const a = world.body('murmel');
      const to = n === 1 ? a.locationId : world.loc(a.locationId).neighbors[0];
      return [{ name: 'move_to', input: { location_id: to } }];
    });
    const day = await run(h, 2);
    expect(day['moves:murmel']).toBe(1);
  });

  it('counts moments per place, so distinct places are the keys above zero', async () => {
    const h = setup({}, (n, world) => {
      const a = world.body('murmel');
      return n === 1 ? [{ name: 'move_to', input: { location_id: world.loc(a.locationId).neighbors[0] } }] : [];
    });
    const home = h.world.body('murmel').locationId;
    const day = await run(h, 4);
    const placeKeys = Object.keys(day).filter((k) => k.startsWith('place_moments:murmel:'));
    expect(placeKeys.length).toBe(2);
    expect(day[`place_moments:murmel:${home}`]).toBeGreaterThan(0);
    expect(placeKeys.reduce((s, k) => s + day[k], 0)).toBe(4);
    expect(distinctPlaces(day, 'murmel')).toBe(2);
    expect(distinctPlaces(day, 'neighbour')).toBe(0);
  });

  it('writes no trial keys when no trial is set, and the mode per day when one is', async () => {
    const none = await run(
      setup({}, () => []),
      3,
    );
    expect(Object.keys(none).some((k) => k.startsWith('recall_mode:'))).toBe(false);

    const day0 = dayOf(NOW);
    const day = await run(
      setup({ RECALL_TRIAL: `${day0}:2:3` }, () => []),
      3,
    );
    const mode = trialCalendar(day0, 2, 3)[0].mode;
    expect(Object.keys(day).filter((k) => k.startsWith('recall_mode:'))).toEqual([`recall_mode:murmel:${mode}`]);
    expect(day[`recall_mode:murmel:${mode}`]).toBe(3);
  });

  it('keeps to counts: every key names a being, a mode or a public place, never text', async () => {
    const h = setup({ RECALL_TRIAL: `${dayOf(NOW)}:2:3` }, (n) => [{ name: 'set_goal', input: { goal: `goal number ${n}` } }]);
    const day = await run(h, 3);
    expect(Object.keys(day).every((k) => /^(recall_mode|goal_changes|moves|place_moments|recall_overlap_\w+):[\w:-]*$/.test(k))).toBe(true);
  });
});
