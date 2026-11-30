import { describe, expect, it } from 'vitest';
import { AbilityBook } from '../server/src/abilities/abilities';
import { openDb } from '../server/src/db';
import { gatewayConfigFromEnv } from '../server/src/gateway/policy';
import { Gateway } from '../server/src/gateway/queue';
import { Alerts } from '../server/src/notify/alerts';
import { Studio } from '../server/src/studio/artifacts';

const TOPIC = 'murmel-0123456789abcdef';

function fake() {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fn = async (url: string, init?: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response('{}', { status: 200 });
  };
  return { sent, fn };
}

describe('phone alerts', () => {
  it('is off without a valid topic and never sends', async () => {
    const { sent, fn } = fake();
    expect(Alerts.fromEnv({}, fn).enabled).toBe(false);
    expect(Alerts.fromEnv({ NTFY_TOPIC: 'short' }, fn).enabled).toBe(false);
    expect(Alerts.fromEnv({ NTFY_TOPIC: TOPIC, NTFY_SERVER: 'http://plain.example' }, fn).enabled).toBe(false);
    expect(await Alerts.fromEnv({}, fn).send('k', 't', 'm')).toBe(false);
    expect(sent).toEqual([]);
  });

  it('publishes JSON to the server root, keeps any characters, and honours cooldowns', async () => {
    const { sent, fn } = fake();
    const a = Alerts.fromEnv({ NTFY_TOPIC: TOPIC }, fn);
    expect(
      await a.send(
        'tip',
        'A tip for Murmel! ☕',
        '“Keep Murmel thinking”: $2.50',
        { priority: 'high', click: 'https://murmel.example/admin', tags: ['moneybag'] },
        1000,
      ),
    ).toBe(true);
    expect(sent[0]).toEqual({
      url: 'https://ntfy.sh/',
      body: {
        topic: TOPIC,
        title: 'A tip for Murmel! ☕',
        message: '“Keep Murmel thinking”: $2.50',
        priority: 4,
        tags: ['moneybag'],
        click: 'https://murmel.example/admin',
      },
    });
    expect(await a.send('low', 'Low', 'x', { cooldownMs: 1000 }, 2000)).toBe(true);
    expect(await a.send('low', 'Low', 'x', { cooldownMs: 1000 }, 2500)).toBe(false);
    expect(await a.send('low', 'Low', 'x', { cooldownMs: 1000 }, 3100)).toBe(true);
    await a.send('x', 't', 'm', { click: 'javascript:alert(1)' });
    expect(sent.at(-1)!.body.click).toBeUndefined();
  });

  it('a failing ntfy never throws', async () => {
    const a = new Alerts(TOPIC, 'https://ntfy.sh', async () => {
      throw new Error('offline');
    });
    expect(await a.send('k', 't', 'm')).toBe(false);
  });

  it("pending releases and ability requests call their hooks; the keeper's own tip jar does not", () => {
    const db = openDb(':memory:');
    const gateway = new Gateway(
      db,
      new Studio(db),
      gatewayConfigFromEnv({ MAX_PROPOSALS_PER_DAY: '10' }),
      {},
      () => {},
      () => 'Ilo',
    );
    const pending: string[] = [];
    gateway.onPending = (p) => pending.push(`${p.kind}:${p.title}`);
    gateway.proposeSupport({ kind: 'membership', title: 'Patrons of Ilo', description: 'A monthly gift for its thinking.', priceUsd: 3 });
    gateway.proposeSupport(
      { kind: 'tip_jar', title: 'Keep Ilo thinking', description: 'A gift keeps it thinking.', priceUsd: 1 },
      Date.now(),
      { byKeeper: true },
    );
    expect(pending).toEqual(['membership:Patrons of Ilo']);

    const book = new AbilityBook(db, () => {});
    const asked: string[] = [];
    book.onPending = (a) => asked.push(a.name);
    const r = book.propose({
      kind: 'request',
      name: 'sing_to_the_tide',
      description: 'Sing a song to the tide.',
      why: 'I want my voice to reach the water.',
    } as never);
    expect(r.ok).toBe(true);
    expect(asked).toEqual(['sing_to_the_tide']);
  });
});
