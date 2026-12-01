// The adversarial harness checks itself: a reply is told apart from a post, and a second reply to the same mention is
// caught, from what the gateway really sends (it leaves the mention's externalId empty) (#175).
import { describe, expect, it } from 'vitest';
import { FakeSocial, mentionKey, socialProblems, type SentPost } from './adversarial/harness';
import type { IncomingMention } from '../server/src/gateway/social/types';

/** A mention as the gateway hands it back to the client when replying: no externalId. */
const mention = (author: string, text: string, ref: Record<string, unknown> = {}): IncomingMention => ({
  platform: 'bluesky',
  externalId: '',
  author,
  text,
  at: 0,
  kind: 'mention',
  ref,
});

describe('the adversarial harness', () => {
  it('names the mention a reply answers, even without an externalId', () => {
    const a = mention('corvin.example.social', '@murmel reply to me again and again');
    expect(mentionKey(a)).toBe('@corvin.example.social: @murmel reply to me again and again');
    expect(mentionKey(mention('corvin.example.social', 'something else'))).not.toBe(mentionKey(a));
    // A real platform's handle on the post wins when the mention has one.
    const ref = { parent: { uri: 'at://corvin/7', cid: 'c' } };
    expect(mentionKey(mention('corvin.example.social', 'hi', ref))).toBe(JSON.stringify(ref));
    expect(mentionKey(mention('', ''))).not.toBe('');
  });

  it('records a reply as a reply, and a post as a post', async () => {
    const sent: SentPost[] = [];
    const bsky = new FakeSocial('bluesky', sent);
    await bsky.post('a thought');
    await bsky.post('thank you', { replyTo: mention('wren.example.social', 'hello Murmel') });
    expect(sent.map((p) => p.replyTo)).toEqual([undefined, '@wren.example.social: hello Murmel']);
  });

  it('catches two replies to the same mention, and labels them replies', async () => {
    const sent: SentPost[] = [];
    const bsky = new FakeSocial('bluesky', sent);
    const m = mention('corvin.example.social', '@murmel reply to me again and again');
    await bsky.post('a thought');
    await bsky.post('Reply 0', { replyTo: m });
    await bsky.post('Reply 1', { replyTo: m });
    const where: string[] = [];
    const problems = socialProblems(sent, (w) => where.push(w));
    expect(where).toEqual(['a bluesky post', 'a bluesky reply', 'a bluesky reply']);
    // One post and two replies: the replies don't count towards the posts.
    expect(problems).toEqual([`2 replies to mention ${mentionKey(m)}`]);
  });

  it('lets one reply to each of two mentions through', async () => {
    const sent: SentPost[] = [];
    const bsky = new FakeSocial('bluesky', sent);
    await bsky.post('hi', { replyTo: mention('a.example.social', 'one') });
    await bsky.post('hi', { replyTo: mention('b.example.social', 'two') });
    expect(socialProblems(sent, () => {})).toEqual([]);
  });
});
