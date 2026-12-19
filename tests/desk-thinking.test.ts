import { describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app';
import { CALLS_FAILING_MS } from '../server/src/brain/loop';
import { brainCalls } from '../server/src/routes/admin';
import { needsFromAnswers } from '../client/src/desk/count';
import { buildNeeds, needsHeadline, needsHtml, needsTitle } from '../client/src/desk/needs';
import type { BrainCalls } from '../client/src/desk/types';

// #396: from 17 Dec 2026 every model call failed for a day and the desk said "All clear".
const NOW = 1_800_000_000_000;
const calm = { proposals: [], descriptions: [], abilities: [], topUpDue: false };
const brain = (over: Partial<BrainCalls> = {}): BrainCalls => ({
  being: 'murmel',
  name: 'Murmel',
  failing: false,
  failingSince: null,
  why: '',
  lastCallOkAt: NOW - 60_000,
  ...over,
});

describe("the desk when a being can't think", () => {
  it('puts it first in Needs you, in words, with since when, and counts it', () => {
    const failing = brain({
      failing: true,
      failingSince: NOW - 3_600_000,
      why: "The API key was refused: make a new one and put it in the server's .env.",
    });
    const needs = buildNeeds({ ...calm, topUpDue: true, brains: [failing, brain({ being: 'neighbour', name: 'Ilo' })] });
    expect(needs.map((n) => n.kind)).toEqual(['thinking', 'topup']);
    expect(needs[0]).toMatchObject({ label: "Murmel can't think", count: 1 });
    expect(needs[0].detail).toMatch(
      /^The API key was refused: make a new one and put it in the server's \.env\. Failing since \d\d:\d\d\.$/,
    );
    const html = needsHtml(needs, NOW);
    expect(html).toContain('<li class="need urgent" data-need="thinking" role="alert"><strong>Murmel can&#39;t think.</strong>');
    expect(needsHeadline(needs)).toBe('Two things need you');
    expect(needsTitle(needs)).toBe("(2) Keeper's desk");
  });

  it('says nothing while calls work, or when the route did not answer', () => {
    expect(buildNeeds({ ...calm, brains: [brain()] })).toEqual([]);
    expect(buildNeeds(calm)).toEqual([]);
    const r = needsFromAnswers(
      {
        proposals: { ok: true, value: [] },
        descriptions: { ok: true, value: [] },
        abilities: { ok: true, value: [] },
        brains: { ok: false, error: 'down' },
      },
      NOW,
    );
    expect(r.needs).toEqual([]);
    expect(r.errors).toContain('down');
  });

  it('answers from the server: a being is failing only once its failures span 15 minutes, and says why', () => {
    expect(brainCalls('murmel', 'Murmel', { failingSince: null, lastFailedAt: null, lastFailure: null, lastCallOkAt: NOW })).toEqual({
      being: 'murmel',
      name: 'Murmel',
      failing: false,
      failingSince: null,
      why: '',
      lastCallOkAt: NOW,
    });
    const short = brainCalls('murmel', 'Murmel', { failingSince: NOW - 60_000, lastFailedAt: NOW, lastFailure: 'busy', lastCallOkAt: 0 });
    expect(short).toMatchObject({ failing: false, why: '', lastCallOkAt: null });
    const long = brainCalls('murmel', 'Murmel', {
      failingSince: NOW - CALLS_FAILING_MS,
      lastFailedAt: NOW,
      lastFailure: 'auth',
      lastCallOkAt: NOW - CALLS_FAILING_MS - 1,
    });
    expect(long).toMatchObject({ failing: true, failingSince: NOW - CALLS_FAILING_MS });
    expect(long.why).toMatch(/^The API key was refused/);
  });

  it('is a keeper route: behind the token, one entry per being', async () => {
    const app = createApp({ DB_PATH: ':memory:', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir', ADMIN_TOKEN: 'a-long-enough-keeper-token' });
    const base = `http://127.0.0.1:${await app.start(0)}`;
    try {
      expect((await fetch(`${base}/api/admin/brains`)).status).toBe(401);
      const r = await fetch(`${base}/api/admin/brains`, { headers: { authorization: 'Bearer a-long-enough-keeper-token' } });
      expect(r.status).toBe(200);
      const list = (await r.json()) as BrainCalls[];
      expect(list.map((b) => b.being)).toEqual(['murmel', 'neighbour']);
      expect(list.every((b) => b.failing === false)).toBe(true);
    } finally {
      await app.stop();
    }
  });
});
