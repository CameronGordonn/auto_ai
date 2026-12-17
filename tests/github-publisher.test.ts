// The GitHub publisher's own requests: replacing a file that is already there, hosting a preview image and waiting
// until it is served, and failing loudly rather than reporting a release that didn't happen.
import { describe, expect, it, vi } from 'vitest';
import { GitHubPublisher } from '../server/src/gateway/github';

type Call = { url: string; method: string; body?: { sha?: string; branch?: string; content?: string } };

function fakeGitHub(answer: (c: Call, n: number) => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    const c: Call = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return answer(c, calls.length);
  }) as typeof fetch;
  return { fn, calls };
}

describe('GitHub publisher', () => {
  it('is only set up with a token and a repo, and refuses a repo that is not owner/name', () => {
    expect(GitHubPublisher.fromEnv({})).toBeNull();
    expect(GitHubPublisher.fromEnv({ GITHUB_TOKEN: 't' })).toBeNull();
    expect(GitHubPublisher.fromEnv({ GITHUB_TOKEN: 't', GITHUB_REPO: 'bot/works' })).toBeInstanceOf(GitHubPublisher);
    expect(() => new GitHubPublisher('t', 'not a repo')).toThrow(/owner\/name/);
    expect(() => new GitHubPublisher('t', 'a/b/../c')).toThrow(/owner\/name/);
  });

  it('replaces a file that is already there with its current sha, and hosts a preview once it is served', async () => {
    const { fn, calls } = fakeGitHub((c) => {
      if (c.method === 'PUT' && !c.body?.sha) return new Response('exists', { status: 422 });
      if (c.method === 'GET') return Response.json({ sha: 'abc123' });
      if (c.method === 'HEAD') return new Response(null, { status: 200 });
      return Response.json({}, { status: 201 });
    });
    const gh = new GitHubPublisher('t', 'bot/works', 'main', fn);
    const url = await gh.hostPreview('tide.png', Buffer.from('png'));
    expect(url).toBe('https://raw.githubusercontent.com/bot/works/main/previews/tide.png');
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'GET', 'PUT', 'HEAD']);
    expect(calls[1]!.url).toBe('https://api.github.com/repos/bot/works/contents/previews/tide.png?ref=main');
    expect(calls[2]!.body).toMatchObject({ sha: 'abc123', branch: 'main', content: Buffer.from('png').toString('base64') });
  });

  it('keeps checking until the preview is served, then gives its address anyway', async () => {
    vi.useFakeTimers();
    try {
      let heads = 0;
      const { fn } = fakeGitHub((c) => {
        if (c.method === 'HEAD') return new Response(null, { status: ++heads < 3 ? 404 : 200 });
        return Response.json({}, { status: 201 });
      });
      const done = new GitHubPublisher('t', 'bot/works', 'main', fn).hostPreview('a.png', Buffer.from('x'));
      await vi.runAllTimersAsync();
      await expect(done).resolves.toMatch(/previews\/a\.png$/);
      expect(heads).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails with what GitHub said when a file cannot be written', async () => {
    const { fn } = fakeGitHub((c) =>
      c.method === 'GET'
        ? new Response('gone', { status: 404 })
        : new Response('Bad credentials', { status: c.method === 'PUT' ? 401 : 200 }),
    );
    await expect(new GitHubPublisher('t', 'bot/works', 'main', fn).hostPreview('a.png', Buffer.from('x'))).rejects.toThrow(
      /github 401 on previews\/a\.png: Bad credentials/,
    );
    // A 422 whose file can't be read back stays a failure.
    const conflict = fakeGitHub((c) => (c.method === 'GET' ? new Response('', { status: 404 }) : new Response('nope', { status: 422 })));
    await expect(new GitHubPublisher('t', 'bot/works', 'main', conflict.fn).hostPreview('a.png', Buffer.from('x'))).rejects.toThrow(
      /github 422/,
    );
    expect(conflict.calls.map((c) => c.method)).toEqual(['PUT', 'GET']);
  });
});
