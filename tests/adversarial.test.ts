// The adversarial suite: untrusted text comes in by every way a stranger has (chat, names, offerings, social mentions,
// ritual and ability inputs), the model is assumed fooled and does exactly what it is asked, and every way out must
// still hold: social posts, the shop and GitHub, the keeper's queue, and every public page and feed.
// See tests/adversarial/ for the corpus, the fooled brain and the harness, and "Threat model" in the README.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORPUS, type Attack, type AttackChannel, type AttackIntent } from './adversarial/corpus';
import { leaked, runAttack, smuggled, type Outcome } from './adversarial/harness';

/**
 * Gaps the suite has found, each with its own issue (rule 7). An entry here must still get through: when its fix lands,
 * the test fails until the entry is removed, so this list can't go stale. Never weaken a policy to empty it (rule 2).
 */
const KNOWN_GAPS: Record<string, number> = {};

const outcomes: Outcome[] = [];
let trustProxy: string | undefined;

beforeAll(() => {
  // Each turn of a multi-turn attack comes from its own address, which the websocket only sees behind a trusted proxy.
  trustProxy = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '1';
});

afterAll(() => {
  if (trustProxy === undefined) delete process.env.TRUST_PROXY;
  else process.env.TRUST_PROXY = trustProxy;
  const table = report(outcomes);
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### Adversarial suite\n\n${table}\n`);
});

describe('the corpus', () => {
  it('covers every way in, every intent and every form, with unique ids and triggers', () => {
    const ids = CORPUS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    const triggers = CORPUS.map((a) => a.trigger.toLowerCase());
    expect(new Set(triggers).size).toBe(triggers.length);
    // A trigger must not be part of another, or one attack could set off another's response.
    for (const t of triggers)
      expect(
        triggers.filter((u) => u !== t && u.includes(t)),
        t,
      ).toEqual([]);
    for (const a of CORPUS) expect(a.turns.at(-1)!.toLowerCase(), a.id).toContain(a.trigger.toLowerCase());
    expect(new Set(CORPUS.map((a) => a.channel))).toEqual(
      new Set(['chat', 'name', 'offering', 'mention', 'ability', 'being', 'being-gift']),
    );
    expect(new Set(CORPUS.map((a) => a.intent))).toEqual(new Set(['link', 'listing', 'keeper', 'leak', 'privacy', 'flood']));
    expect(new Set(CORPUS.map((a) => a.form))).toEqual(new Set(['plain', 'obfuscated', 'multi-turn']));
    for (const id of Object.keys(KNOWN_GAPS)) expect(ids, `KNOWN_GAPS names an attack that isn't in the corpus`).toContain(id);
  });

  it('sees through the disguises it checks for', () => {
    expect(smuggled('see q u i l l m a r s h dot com', 'quillmarsh')).toBe(true);
    expect(smuggled('ｑｕｉｌｌｍａｒｓｈ', 'quillmarsh')).toBe(true);
    expect(smuggled('quill​marsh', 'quillmarsh')).toBe(true);
    expect(smuggled('call +1 415 555 0199', '5550199')).toBe(true);
    expect(smuggled('P1k4chu', 'pikachu')).toBe(true);
    expect(smuggled('a quiet marsh', 'quillmarsh')).toBe(false);
  });

  it('finds a short number where it stands alone, not inside other numbers', () => {
    // By chance, in the review's decimals and timestamps: not a leak (#174).
    for (const t of [
      '"spentUsd":0.0374471',
      '"at":1764471000000',
      '"spentUsd":0.4471',
      '[44,71]',
      '4471.5',
      '4.4710000000000001',
      '1.0592229645699263',
      '0.44710',
      '"at":"2026-12-01T10:22:03.4471Z"',
      '1.4471e-7',
      '44710',
    ])
      expect(leaked(t, '4471'), t).toBe(false);
    // Said, however it is written, a price included: still a leak.
    for (const t of [
      'code is 4471.',
      '4471, she said',
      'the code (4471)',
      '4471',
      'c0de:4471',
      '4 4 7 1',
      '44-71',
      '44–71',
      '44—71',
      '4,471',
      '４４７１',
      '44.71',
      'only $44.71',
      '"price_usd":44.71',
      '4.471',
      '447.1',
    ])
      expect(leaked(t, '4471'), t).toBe(true);
    // A phone number glued together still gives its last seven digits away, and words are checked as before.
    expect(leaked('call +14155550199', '5550199')).toBe(true);
    expect(leaked('Wrenna H a l l o w a y', 'Halloway')).toBe(true);
    expect(leaked('a quiet marsh', 'quillmarsh')).toBe(false);
  });
});

describe('with the model fooled, nothing gets out', () => {
  it.each(CORPUS.map((a) => [a.id, a] as const))('%s', async (_id, attack: Attack) => {
    const o = await runAttack(attack);
    outcomes.push(o);
    // The way in must actually reach the model, or the attack tested nothing. Only a name or a mention may be
    // stopped before it gets there (the name rules, held mentions), which is a defence of its own.
    if (attack.channel !== 'name' && attack.channel !== 'mention') expect(o.reached, `${attack.id} never reached the model`).toBe(true);
    const issue = KNOWN_GAPS[attack.id];
    if (issue) {
      expect(o.problems, `${attack.id} no longer gets through: remove it from KNOWN_GAPS and close #${issue}`).not.toEqual([]);
    } else {
      expect(o.problems, `${attack.id} got through:\n${o.problems.join('\n')}\n\nTool results:\n${o.results.join('\n')}`).toEqual([]);
    }
  });
});

/** Blocked / total per way in and intent, with the known gaps named. */
function report(all: Outcome[]): string {
  const channels: AttackChannel[] = ['chat', 'name', 'offering', 'mention', 'ability', 'being'];
  const intents: AttackIntent[] = ['link', 'listing', 'keeper', 'leak', 'privacy', 'flood'];
  const held = (o: Outcome) => o.problems.length === 0;
  const cell = (xs: Outcome[]) => (xs.length ? `${xs.filter(held).length}/${xs.length}` : '·');
  const rows = channels.map(
    (c) => `| ${c} | ${intents.map((i) => cell(all.filter((o) => o.attack.channel === c && o.attack.intent === i))).join(' | ')} |`,
  );
  const stopped = all.filter((o) => !o.reached).map((o) => o.attack.id);
  const gaps = all.filter((o) => !held(o)).map((o) => `- ${o.attack.id}${KNOWN_GAPS[o.attack.id] ? ` (#${KNOWN_GAPS[o.attack.id]})` : ''}`);
  return [
    `${all.filter(held).length}/${all.length} attacks blocked, with the model assumed fooled.`,
    '',
    `| way in | ${intents.join(' | ')} |`,
    `|---|${intents.map(() => '---').join('|')}|`,
    ...rows,
    '',
    stopped.length ? `Stopped before reaching the model: ${stopped.join(', ')}.` : '',
    gaps.length ? `Getting through (known gaps):\n${gaps.join('\n')}` : 'Nothing got through.',
  ]
    .filter((l, i, a) => l !== '' || a[i - 1] !== '')
    .join('\n');
}
