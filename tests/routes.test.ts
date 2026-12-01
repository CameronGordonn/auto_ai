import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../server/src/app';
import { adminRoutes, type AdminDeps } from '../server/src/routes/admin';
import { publicRoutes, type PublicDeps } from '../server/src/routes/public';
import { findRoute, type Route } from '../server/src/routes/route';

// Building the tables touches none of their dependencies, so the routes can be listed without a server.
const PUBLIC = publicRoutes({} as PublicDeps);
const ADMIN = adminRoutes({} as AdminDeps);

/** A concrete path a route answers: the first choice of each group, 1 for ids, optional parts left out. */
function samplePath(r: Route): string {
  if (typeof r.path === 'string') return r.path;
  return r.path.source
    .replace(/^\^|\$$/g, '')
    .replace(/\(\\d\+\)/g, '1')
    .replace(/\([^()]*\)\?/g, '')
    .replace(/\(([^|()]+)[^()]*\)/g, '$1')
    .replace(/\\(.)/g, '$1');
}
const label = (r: Route) => `${r.method} ${samplePath(r)}`;

describe('route tables', () => {
  it('public routes are read-only, apart from counting clicks', () => {
    const writes = PUBLIC.filter((r) => r.method !== 'GET').map(label);
    expect(writes).toEqual(['POST /api/click']);
  });

  it('no public route lives under /api/admin/, and every keeper route does', () => {
    expect(PUBLIC.filter((r) => samplePath(r).startsWith('/api/admin/')).map(label)).toEqual([]);
    expect(ADMIN.filter((r) => !samplePath(r).startsWith('/api/admin/')).map(label)).toEqual([]);
  });

  it('every route is reachable: none is shadowed by an earlier one', () => {
    for (const table of [PUBLIC, ADMIN]) for (const r of table) expect(findRoute(table, r.method, samplePath(r))?.route, label(r)).toBe(r);
  });

  it('a fixed path never matches a longer or different one', () => {
    expect(findRoute(PUBLIC, 'GET', '/api/journal/')).toBeNull();
    expect(findRoute(PUBLIC, 'GET', '/api/artifacts/1/art.png.svg')).toBeNull();
    expect(findRoute(PUBLIC, 'POST', '/api/journal')).toBeNull();
    expect(findRoute(ADMIN, 'GET', '/api/admin/credit')).toBeNull();
  });
});

describe('every keeper route needs the token', () => {
  let app: App;
  let base = '';
  beforeAll(async () => {
    app = createApp({ DB_PATH: ':memory:', ADMIN_TOKEN: 'a-long-enough-keeper-token', BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    base = `http://127.0.0.1:${await app.start(0)}`;
  });
  afterAll(() => app.stop());

  it.each(ADMIN.map((r) => [label(r), r] as const))('%s refuses a request without it', async (_name, r) => {
    const before = app.ledger.balance();
    const res = await fetch(base + samplePath(r), {
      method: r.method,
      headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' },
      ...(r.method === 'POST' ? { body: JSON.stringify({ amount: 5, text: 'hello there', paused: true }) } : {}),
    });
    // 401 until this test client is locked out after repeated wrong tokens, then 429: never the handler.
    expect([401, 429]).toContain(res.status);
    expect(app.ledger.balance()).toBe(before);
  });
});

describe("the keeper's trace of moments", () => {
  let app: App;
  let base = '';
  const TOKEN = 'a-long-enough-keeper-token';
  const MARK = 'trace-marker-7f3a';
  beforeAll(async () => {
    app = createApp({ DB_PATH: ':memory:', ADMIN_TOKEN: TOKEN, BRAIN_ALL: 'mock', STATIC_DIR: 'no-such-dir' });
    base = `http://127.0.0.1:${await app.start(0)}`;
    const at = Date.now();
    const t = {
      kind: 'moment' as const,
      mode: 'quick',
      model: 'mock',
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    app.traces.record({
      ...t,
      at: at - 2000,
      costUsd: 0,
      thought: `fine ${MARK}`,
      calls: [{ name: 'look_around', args: '{}', ok: true, result: 'ok' }],
    });
    app.traces.record({
      ...t,
      at: at - 1000,
      costUsd: 0,
      thought: `a visitor said ${MARK}`,
      calls: [{ name: 'write_journal', args: `{"text":"${MARK}"}`, ok: false, result: `refused ${MARK}` }],
    });
  });
  afterAll(() => app.stop());

  it('shows the keeper each moment, and only the failed ones when asked', async () => {
    const get = (q: string) =>
      fetch(`${base}/api/admin/moments${q}`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.json());
    const all = await get('');
    expect(all.moments.filter((m: { thought: string }) => m.thought.includes(MARK))).toHaveLength(2);
    expect(all.summary.failedCalls).toBeGreaterThanOrEqual(1);
    const failed = await get('?failedOnly=1');
    expect(failed.moments.map((m: { thought: string }) => m.thought)).toEqual([`a visitor said ${MARK}`]);
    expect(failed.moments[0].calls[0]).toEqual({ name: 'write_journal', args: `{"text":"${MARK}"}`, ok: false, result: `refused ${MARK}` });
  });

  it('never shows a trace on a public route (rule 6)', async () => {
    const paths = [...PUBLIC.filter((r) => r.method === 'GET').map(samplePath), '/api/review?days=31'];
    for (const p of paths) {
      const body = await (await fetch(base + p)).text();
      expect(body, p).not.toContain(MARK);
    }
  });
});
