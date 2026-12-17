// The Bluesky client's own requests, against a fake server: an artwork's image goes up as a blob with its alt text,
// replies thread under the right post, mentions skip its own and the old, the bot label is added once, and it gives up
// rather than loop when it can't log in.
import { describe, expect, it } from 'vitest';
import { BlueskyClient, type IncomingMention } from '../server/src/gateway/social';

const DID = 'did:plc:murmel';
type Req = { nsid: string; method: string; query: URLSearchParams; json?: Record<string, unknown>; body?: unknown; type?: string };

function fakeBluesky(answer: (r: Req) => Response | undefined = () => undefined) {
  const reqs: Req[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const nsid = u.pathname.replace('/xrpc/', '');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const type = headers['content-type'];
    const r: Req = {
      nsid,
      method: init?.method ?? 'GET',
      query: u.searchParams,
      json: type === 'application/json' && init?.body ? JSON.parse(String(init.body)) : undefined,
      body: type !== 'application/json' ? init?.body : undefined,
      type,
    };
    reqs.push(r);
    const own = answer(r);
    if (own) return own;
    if (nsid === 'com.atproto.server.createSession')
      return Response.json({ accessJwt: 'a', refreshJwt: 'r', did: DID, handle: 'murmel.test' });
    if (nsid === 'com.atproto.repo.uploadBlob') return Response.json({ blob: { $type: 'blob', ref: 'img1' } });
    if (nsid === 'com.atproto.repo.createRecord') return Response.json({ uri: `at://${DID}/app.bsky.feed.post/3abc`, cid: 'c1' });
    return Response.json({});
  };
  return { client: new BlueskyClient('murmel.test', 'app-pass', 'https://bsky.test', fn), reqs };
}
const sent = (reqs: Req[], nsid: string) => reqs.filter((r) => r.nsid === nsid);

describe('Bluesky client', () => {
  it('posts an artwork as an uploaded image with its alt text and shape', async () => {
    const { client, reqs } = fakeBluesky();
    const png = Buffer.from('png-bytes');
    const r = await client.post('Frost on the jars.', { image: { png, width: 1200, height: 800, alt: 'x'.repeat(1500) } });
    expect(r).toEqual({ id: '3abc', url: 'https://bsky.app/profile/murmel.test/post/3abc' });
    const [up] = sent(reqs, 'com.atproto.repo.uploadBlob');
    expect(up!.type).toBe('image/png');
    expect(Buffer.from(up!.body as Uint8Array).toString()).toBe('png-bytes');
    const record = sent(reqs, 'com.atproto.repo.createRecord')[0]!.json!.record as Record<string, unknown>;
    expect(record.embed).toEqual({
      $type: 'app.bsky.embed.images',
      images: [{ alt: 'x'.repeat(1000), image: { $type: 'blob', ref: 'img1' }, aspectRatio: { width: 1200, height: 800 } }],
    });
  });

  it('threads a reply under the post it answers, in its thread', async () => {
    const { client, reqs } = fakeBluesky();
    const mention = (ref: Record<string, unknown>): IncomingMention => ({
      platform: 'bluesky',
      externalId: 'x',
      author: 'sam.test',
      text: 'hi',
      at: 1,
      kind: 'reply',
      ref,
    });
    const parent = { uri: 'at://sam/post/2', cid: 'p' };
    const root = { uri: 'at://murmel/post/1', cid: 'r' };
    await client.post('Hello back.', { replyTo: mention({ parent, root }) });
    await client.post('Hello.', { replyTo: mention({ parent }) }); // a post that starts its own thread
    const records = sent(reqs, 'com.atproto.repo.createRecord').map((r) => (r.json!.record as { reply: unknown }).reply);
    expect(records).toEqual([
      { root, parent },
      { root: parent, parent },
    ]);
  });

  it('deletes its own post by its key', async () => {
    const { client, reqs } = fakeBluesky();
    await client.delete('3abc');
    expect(sent(reqs, 'com.atproto.repo.deleteRecord')[0]!.json).toEqual({ repo: DID, collection: 'app.bsky.feed.post', rkey: '3abc' });
  });

  it('takes in new mentions, replies and quotes only, never its own, without the leading @-names', async () => {
    const n = (uri: string, reason: string, at: string, did = 'did:plc:sam', text = '@murmel.test hello there') => ({
      uri,
      cid: 'c',
      reason,
      indexedAt: at,
      author: { handle: did === DID ? 'murmel.test' : 'sam.test', did },
      record: { text },
    });
    const { client } = fakeBluesky((r) =>
      r.nsid === 'app.bsky.notification.listNotifications'
        ? Response.json({
            notifications: [
              n('at://sam/app.bsky.feed.post/new', 'mention', '2027-01-02T00:00:00Z'),
              n('at://sam/app.bsky.feed.post/like', 'like', '2027-01-03T00:00:00Z'),
              n('at://murmel/app.bsky.feed.post/mine', 'reply', '2027-01-02T12:00:00Z', DID),
              n('at://sam/app.bsky.feed.post/old', 'reply', '2026-12-31T00:00:00Z'),
            ],
          })
        : undefined,
    );
    const r = await client.mentions('2027-01-01T00:00:00Z');
    expect(r.items.map((m) => [m.externalId, m.text, m.url])).toEqual([
      ['at://sam/app.bsky.feed.post/new', 'hello there', 'https://bsky.app/profile/sam.test/post/new'],
    ]);
    expect(r.cursor).toBe('2027-01-03T00:00:00Z'); // past everything seen, even what it skipped
  });

  it('adds the bot label once, keeping the profile as it was, and creates a profile when there is none', async () => {
    const profile = { $type: 'app.bsky.actor.profile', displayName: 'Murmel', labels: { values: [{ val: 'calm' }] } };
    const labelled = fakeBluesky((r) =>
      r.nsid === 'com.atproto.repo.getRecord' ? Response.json({ value: profile, cid: 'v1' }) : undefined,
    );
    await labelled.client.prepare();
    const put = sent(labelled.reqs, 'com.atproto.repo.putRecord')[0]!.json!;
    expect(put.swapRecord).toBe('v1');
    expect(put.record).toMatchObject({ displayName: 'Murmel', labels: { values: [{ val: 'calm' }, { val: 'bot' }] } });

    const already = fakeBluesky((r) =>
      r.nsid === 'com.atproto.repo.getRecord'
        ? Response.json({ value: { ...profile, labels: { values: [{ val: 'bot' }] } }, cid: 'v2' })
        : undefined,
    );
    await already.client.prepare();
    expect(sent(already.reqs, 'com.atproto.repo.putRecord')).toHaveLength(0);

    const none = fakeBluesky((r) =>
      r.nsid === 'com.atproto.repo.getRecord' ? new Response('{"error":"RecordNotFound"}', { status: 400 }) : undefined,
    );
    await none.client.prepare();
    const created = sent(none.reqs, 'com.atproto.repo.putRecord')[0]!.json!;
    expect(created.swapRecord).toBeUndefined();
    expect(created.record).toEqual({ $type: 'app.bsky.actor.profile', labels: expect.objectContaining({ values: [{ val: 'bot' }] }) });

    const down = fakeBluesky((r) => (r.nsid === 'com.atproto.repo.getRecord' ? new Response('down', { status: 502 }) : undefined));
    await expect(down.client.prepare()).rejects.toThrow(/502/);
  });

  it('reads its follower count, and gives up after logging in again once', async () => {
    const counted = fakeBluesky((r) => (r.nsid === 'app.bsky.actor.getProfile' ? Response.json({ followersCount: 7 }) : undefined));
    expect(await counted.client.followers()).toBe(7);
    expect(await fakeBluesky().client.followers()).toBeNull();

    const expired = fakeBluesky((r) =>
      r.nsid === 'app.bsky.actor.getProfile' ? new Response('{"error":"ExpiredToken"}', { status: 400 }) : undefined,
    );
    await expect(expired.client.followers()).rejects.toThrow(/getProfile failed: HTTP 400/); // not a third try
    expect(sent(expired.reqs, 'com.atproto.server.createSession')).toHaveLength(2);
  });
});
