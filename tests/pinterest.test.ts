// #76: Pinterest as the being's next channel. Every post is a Pin of one of its artworks, linking back to the island.
// The client refreshes its own tokens and keeps them in a file outside the world database.
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PinterestClient, readTokens, REFRESH_BEFORE_MS } from '../server/src/gateway/social/pinterest';

const IMAGE = {
  png: Buffer.from('png-bytes'),
  width: 10,
  height: 10,
  alt: 'Frost on the Jars. Three jars on a cold sill. (An AI-made artwork.)',
};
const NOW = 1_800_000_000_000;

/** Records requests and answers them from a script. */
function fake(answer: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    return answer(url, init ?? {});
  };
  return { fn, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const settings = (more: Partial<ConstructorParameters<typeof PinterestClient>[0]> = {}) => ({
  boardId: '123',
  tokens: { accessToken: 'acc-1', refreshToken: 'ref-1', expiresAt: NOW + 20 * 86400_000 },
  appId: 'app',
  appSecret: 'secret',
  tokenFile: null,
  handle: 'murmel',
  ...more,
});

describe('Pinterest settings', () => {
  it('is off without its settings, and says why when they are half there', () => {
    expect(PinterestClient.fromEnv({})).toBeNull();
    expect(PinterestClient.fromEnv({ PINTEREST_BOARD_ID: '123' })).toBeNull();
    expect(PinterestClient.fromEnv({ PINTEREST_BOARD_ID: 'my-board', PINTEREST_ACCESS_TOKEN: 'a' })).toBeNull();
    expect(PinterestClient.fromEnv({ PINTEREST_BOARD_ID: '123', PINTEREST_ACCESS_TOKEN: 'a', PINTEREST_USERNAME: '@murmel' })?.handle).toBe(
      'murmel',
    );
  });

  it('prefers the tokens a refresh saved over the ones in the settings, which go stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pin-'));
    const file = join(dir, 'pinterest-token.json');
    writeFileSync(file, JSON.stringify({ accessToken: 'saved', refreshToken: 'saved-ref', expiresAt: 5 }));
    expect(readTokens(file)).toEqual({ accessToken: 'saved', refreshToken: 'saved-ref', expiresAt: 5 });
    writeFileSync(join(dir, 'bad.json'), '{nope');
    expect(readTokens(join(dir, 'bad.json'))).toBeNull();
    expect(readTokens(join(dir, 'missing.json'))).toBeNull();
  });
});

describe('Pinterest client', () => {
  it('pins the artwork with its title, words, alt text, link and the AI label, within Pinterest’s limits', async () => {
    const { fn, calls } = fake(() => json({ id: '9876' }));
    const c = new PinterestClient(settings(), fn, () => NOW);
    const r = await c.post('Three jars on the sill, frosted overnight. #winter', {
      image: IMAGE,
      link: 'https://island.example/work/5?via=pinterest',
      title: 'x'.repeat(150),
    });
    expect(r).toEqual({ id: '9876', url: 'https://www.pinterest.com/pin/9876/' });
    const call = calls.at(-1)!;
    expect(call.url).toBe('https://api.pinterest.com/v5/pins');
    expect(call.init.headers).toMatchObject({ authorization: 'Bearer acc-1' });
    const body = JSON.parse(String(call.init.body));
    expect(body).toMatchObject({
      board_id: '123',
      description: 'Three jars on the sill, frosted overnight. #winter',
      alt_text: IMAGE.alt,
      link: 'https://island.example/work/5?via=pinterest',
      media_source: { source_type: 'image_base64', content_type: 'image/png', data: IMAGE.png.toString('base64') },
      ai_disclosures: { values: ['AI_MODIFIED'] },
    });
    expect([...body.title]).toHaveLength(100);
    await expect(c.post('no picture')).rejects.toThrow(/artworks/);
  });

  it('refreshes before the token runs out, keeps the new pair in its own file, and not again until needed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pin-'));
    const file = join(dir, 'pinterest-token.json');
    const { fn, calls } = fake((url) =>
      url.endsWith('/oauth/token')
        ? json({ access_token: 'acc-2', refresh_token: 'ref-2', expires_in: 30 * 86400 })
        : json({ username: 'murmel', follower_count: 7 }),
    );
    const c = new PinterestClient(
      settings({ tokens: { accessToken: 'acc-1', refreshToken: 'ref-1', expiresAt: NOW + REFRESH_BEFORE_MS - 1 }, tokenFile: file }),
      fn,
      () => NOW,
    );
    expect(await c.followers()).toBe(7);
    const refresh = calls[0]!;
    expect(refresh.url).toBe('https://api.pinterest.com/v5/oauth/token');
    expect(refresh.init.headers).toMatchObject({ authorization: `Basic ${Buffer.from('app:secret').toString('base64')}` });
    expect(String(refresh.init.body)).toBe('grant_type=refresh_token&refresh_token=ref-1');
    expect(calls[1]!.init.headers).toMatchObject({ authorization: 'Bearer acc-2' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      accessToken: 'acc-2',
      refreshToken: 'ref-2',
      expiresAt: NOW + 30 * 86400_000,
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await c.mentions(null);
    expect(calls.filter((x) => x.url.endsWith('/oauth/token'))).toHaveLength(1);
  });

  it('refreshes once when Pinterest says the token is no good, then tries again', async () => {
    let first = true;
    const { fn, calls } = fake((url) => {
      if (url.endsWith('/oauth/token')) return json({ access_token: 'acc-2', expires_in: 30 * 86400 });
      if (first) {
        first = false;
        return json({ message: 'Authentication failed' }, 401);
      }
      return json({ id: '1' });
    });
    const c = new PinterestClient(settings(), fn, () => NOW);
    await c.post('hello', { image: IMAGE });
    expect(calls.map((x) => x.url.split('/v5')[1])).toEqual(['/pins', '/oauth/token', '/pins']);
  });

  it('uses the token it has until it runs out when it cannot refresh, and has no mentions to read', async () => {
    const { fn, calls } = fake(() => json({}));
    const c = new PinterestClient(
      settings({ appId: null, appSecret: null, tokens: { accessToken: 'acc-1', refreshToken: null, expiresAt: null } }),
      fn,
      () => NOW,
    );
    expect(await c.mentions('cursor')).toEqual({ items: [], cursor: 'cursor' });
    await c.delete('55');
    expect(calls.map((x) => `${x.init.method} ${x.url}`)).toEqual(['DELETE https://api.pinterest.com/v5/pins/55']);
    await expect(c.refresh()).rejects.toThrow(/cannot refresh/);
  });
});
