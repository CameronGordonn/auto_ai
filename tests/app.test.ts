import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '../server/src/app';

// createApp builds the whole server without starting anything, so it can run inside a test.
describe('createApp', () => {
  let app: App;
  let base = '';
  beforeAll(async () => {
    app = createApp({
      DB_PATH: ':memory:',
      ADMIN_TOKEN: 'a-long-enough-keeper-token',
      BRAIN_ALL: 'mock',
      WALLET_START_USD: '2',
      STATIC_DIR: 'no-such-dir',
    });
    base = `http://127.0.0.1:${await app.start(0)}`;
  });
  afterAll(() => app.stop());

  it('uses the settings it is given, not the process environment', async () => {
    const { status } = await (await fetch(`${base}/api/wallet`)).json();
    expect(status.balance).toBe(2);
  });

  it('keeps keeper routes behind the token', async () => {
    expect((await fetch(`${base}/api/admin/wallet`)).status).toBe(401);
    const ok = await fetch(`${base}/api/admin/wallet`, { headers: { authorization: 'Bearer a-long-enough-keeper-token' } });
    expect(ok.status).toBe(200);
    expect((await ok.json()).balance).toBe(2);
  });

  it('a keeper top-up reaches the same wallet the being spends from', async () => {
    const r = await fetch(`${base}/api/admin/credit`, {
      method: 'POST',
      headers: { authorization: 'Bearer a-long-enough-keeper-token', 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 3 }),
    });
    expect(await r.json()).toEqual({ balance: 5 });
    expect(app.ledger.balance()).toBe(5);
  });

  it('streams the world over the WebSocket', async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
    const first = await new Promise<{ type: string }>((resolve, reject) => {
      ws.once('message', (d) => resolve(JSON.parse(String(d))));
      ws.once('error', reject);
    });
    ws.close();
    expect(first.type).toBe('snapshot');
  });
});
