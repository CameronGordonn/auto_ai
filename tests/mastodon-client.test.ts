// Covers MastodonClient: image posts (media upload then status), replies, deletes, HTTP errors,
// mentions edge cases, followers and fromEnv's URL handling. Uses a fake fetch that records requests.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MastodonClient } from '../server/src/gateway/social/mastodon.js';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fake(responses: Array<[RegExp, () => Response]>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: init.body });
    const hit = responses.find(([re]) => re.test(`${init.method} ${url}`));
    return hit ? hit[1]() : new Response('no route', { status: 404 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

describe('MastodonClient.post', () => {
  it('uploads the PNG as multipart with alt text, then posts the status with the media id and link', async () => {
    const { fn, calls } = fake([
      [/POST .*\/api\/v2\/media$/, () => json({ id: 'm1' })],
      [/POST .*\/api\/v1\/statuses$/, () => json({ id: '9', url: 'https://m.test/@a/9' })],
    ]);
    const c = new MastodonClient('https://m.test///', 'tok', 'a@m.test', fn);
    const r = await c.post('look', {
      image: { png: Buffer.from([1, 2, 3]), width: 1, height: 1, alt: 'x'.repeat(2000) },
      link: 'https://shop.test/p',
    });
    expect(r).toEqual({ id: '9', url: 'https://m.test/@a/9' });
    const [up, st] = calls;
    expect(up.url).toBe('https://m.test/api/v2/media');
    expect(up.headers.authorization).toBe('Bearer tok');
    expect(up.headers['content-type']).toBeUndefined();
    const form = up.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const file = form.get('file') as File;
    expect(file.type).toBe('image/png');
    expect(file.name).toBe('art.png');
    expect(file.size).toBe(3);
    expect((form.get('description') as string).length).toBe(1500);
    expect(st.headers['content-type']).toBe('application/json');
    expect(st.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(st.body as string)).toEqual({
      visibility: 'public',
      language: 'en',
      media_ids: ['m1'],
      status: 'look\nhttps://shop.test/p',
    });
  });

  it('posts text only without a media upload', async () => {
    const { fn, calls } = fake([[/POST .*statuses$/, () => json({ id: '1', url: 'u' })]]);
    await new MastodonClient('https://m.test', 't', '', fn).post('hi');
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].body as string)).not.toHaveProperty('media_ids');
  });

  it('replies with in_reply_to_id and names the author in the text', async () => {
    const { fn, calls } = fake([[/POST .*statuses$/, () => json({ id: '2', url: 'u' })]]);
    const mention = {
      platform: 'mastodon',
      externalId: '77',
      author: 'sam@else.social',
      text: 'hey',
      at: 0,
      kind: 'reply',
      ref: { statusId: '77' },
    };
    await new MastodonClient('https://m.test', 't', '', fn).post('thanks', { replyTo: mention as never, link: 'https://l.test' });
    expect(JSON.parse(calls[0].body as string)).toMatchObject({ in_reply_to_id: '77', status: '@sam@else.social thanks\nhttps://l.test' });
  });

  it('throws with the HTTP status and body when the server refuses', async () => {
    const { fn } = fake([[/media/, () => new Response('too big', { status: 422 })]]);
    const c = new MastodonClient('https://m.test', 't', '', fn);
    await expect(c.post('x', { image: { png: Buffer.from([1]), width: 1, height: 1, alt: 'a' } })).rejects.toThrow(
      /Mastodon POST \/api\/v2\/media failed: HTTP 422 too big/,
    );
  });
});

describe('MastodonClient other calls', () => {
  it('deletes a status by encoded id and tolerates a 204 or empty reply', async () => {
    const { fn, calls } = fake([[/DELETE/, () => new Response(null, { status: 204 })]]);
    await new MastodonClient('https://m.test', 't', '', fn).delete('a/b');
    expect(calls[0].method).toBe('DELETE');
    expect(calls[0].url).toBe('https://m.test/api/v1/statuses/a%2Fb');
    expect(calls[0].body).toBeUndefined();
  });

  it('surfaces a failed delete with its status', async () => {
    const { fn } = fake([[/DELETE/, () => new Response('', { status: 404 })]]);
    await expect(new MastodonClient('https://m.test', 't', '', fn).delete('1')).rejects.toThrow(/HTTP 404/);
  });

  it('reports followers and keeps a configured handle', async () => {
    const { fn } = fake([[/verify_credentials/, () => json({ id: '1', acct: 'ilo', followers_count: 12 })]]);
    const c = new MastodonClient('https://m.test', 't', 'mine', fn);
    expect(await c.followers()).toBe(12);
    expect(c.handle).toBe('mine');
  });

  it('filters own and non-mention notifications, tags plain mentions, and advances the cursor', async () => {
    const note = (id: string, type: string, acct: string, accId: string, reply: string | null) => ({
      id,
      type,
      created_at: '2027-01-01T00:00:00Z',
      account: { id: accId, acct },
      status: { id: `s${id}`, content: '<p>@ilo @bob hello</p>', in_reply_to_account_id: reply },
    });
    const { fn, calls } = fake([
      [/verify_credentials/, () => json({ id: '1', acct: 'ilo', followers_count: 0 })],
      [
        /notifications/,
        () =>
          json([note('5', 'mention', 'sam', '9', null), note('20', 'favourite', 'x', '8', null), note('7', 'mention', 'ilo', '1', null)]),
      ],
    ]);
    const c = new MastodonClient('https://m.test', 't', '', fn);
    const { items, cursor } = await c.mentions(null);
    expect(cursor).toBe('20');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ author: 'sam@m.test', text: 'hello', kind: 'mention' });
    expect(calls.find((x) => x.url.includes('notifications'))!.url).not.toContain('since_id');
  });
});

describe('MastodonClient.fromEnv', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns null with nothing set, without warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(MastodonClient.fromEnv({})).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns null and warns when the token or a valid https URL is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(MastodonClient.fromEnv({ MASTODON_URL: 'https://m.test' })).toBeNull();
    expect(MastodonClient.fromEnv({ MASTODON_TOKEN: 't' })).toBeNull();
    expect(MastodonClient.fromEnv({ MASTODON_URL: 'http://m.test', MASTODON_TOKEN: 't' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('normalises the server URL to its origin and accepts a bare host', async () => {
    const { fn, calls } = fake([[/DELETE/, () => new Response(null, { status: 204 })]]);
    const a = MastodonClient.fromEnv(
      { MASTODON_URL: ' https://mastodon.social/@name ', MASTODON_TOKEN: 't', MASTODON_HANDLE: ' me@x ' },
      fn,
    )!;
    expect(a.handle).toBe('me@x');
    await a.delete('1');
    expect(calls[0].url).toBe('https://mastodon.social/api/v1/statuses/1');
    const b = MastodonClient.fromEnv({ MASTODON_URL: 'mastodon.social/', MASTODON_TOKEN: 't' }, fn)!;
    await b.delete('2');
    expect(calls[1].url).toBe('https://mastodon.social/api/v1/statuses/2');
  });
});
