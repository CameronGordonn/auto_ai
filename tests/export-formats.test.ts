import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { openDb } from '../server/src/db';
import { Ledger } from '../server/src/economy/ledger';
import { GumroadClient, GumroadPublisher } from '../server/src/gateway/gumroad';
import { checkProposal, gatewayConfigFromEnv } from '../server/src/gateway/policy';
import type { Artifact } from '../server/src/studio/artifacts';
import { coverPng, coverSky, coverSvg, wrapWords } from '../server/src/studio/cover';
import { exportFiles } from '../server/src/studio/export';
import { collectionPdf } from '../server/src/studio/pdf';
import { renderScore, scoreToWav } from '../server/src/studio/synth';

const work = (o: Partial<Artifact>): Artifact => ({
  id: 7,
  at: 0,
  kind: 'writing',
  title: 'Low Tide',
  statement: 'I wrote this at dusk.',
  content: '',
  source: 'poem',
  status: 'released',
  exhibitSlot: null,
  ...o,
});
const poem = work({
  content: 'The water hums a note I almost know —\n“patient”, café, naïve.\n\n' + 'A long line of prose that wraps. '.repeat(120) + ' 🌊',
});
const score = { instrument: 'pluck', tempo: 120, notes: ['C4', 'E4', 'G4', 'C5'].map((pitch, i) => ({ pitch, beat: i, length: 1 })) };
const song = work({ id: 8, kind: 'music', title: 'Lantern Song', source: '', content: JSON.stringify(score) });
const pngSize = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];

describe('what buyers get', () => {
  it('writing: a typeset PDF (cover + pages), the plain text, and a cover', async () => {
    const files = await exportFiles(poem, 'Made by Ilo, an AI.', 'Ilo');
    expect(files.map((f) => f.name)).toEqual(['low-tide.pdf', 'low-tide.md', 'low-tide-cover.png']);
    const pdf = files[0].data;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3); // cover, then the long text over 2+ pages
    expect(doc.getTitle()).toBe('Low Tide');
    expect(doc.getAuthor()).toBe('Ilo (an AI)');
    expect(pngSize(files[2].data)).toEqual([1500, 1000]);
  });

  it('music: a WAV of the right length, the score, and a cover', async () => {
    const files = await exportFiles(song, '', 'Ilo');
    expect(files.map((f) => f.name)).toEqual(['lantern-song.wav', 'lantern-song.score.json', 'lantern-song-cover.png']);
    const wav = files[0].data;
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.subarray(8, 12).toString()).toBe('WAVE');
    expect(wav.readUInt32LE(24)).toBe(44100);
    const seconds = wav.readUInt32LE(40) / 2 / 44100;
    expect(seconds).toBeGreaterThan(2); // 4 beats at 120 bpm, plus the tail
    expect(seconds).toBeLessThan(3.5);
    const samples = renderScore(score as never);
    expect(Math.max(...samples.map(Math.abs))).toBeLessThanOrEqual(0.9);
    expect(scoreToWav('not json')).toBeNull();
  });

  it('square covers for thumbnails, and titles that wrap without spilling', () => {
    expect(pngSize(coverPng(song, 'Ilo', true))).toEqual([1000, 1000]);
    expect(wrapWords('one two three four five six seven eight nine ten eleven twelve thirteen', 10, 2)).toHaveLength(2);
    expect(wrapWords('one two three four five six seven eight nine ten eleven twelve', 10, 2)[1]).toMatch(/…$/);
  });

  it("covers show the island's own sky at the hour the work was made", () => {
    const at = (h: number) => new Date(2026, 10, 18, h, 10).getTime();
    expect([2, 6, 9, 13, 16, 18, 21].map((h) => coverSky(at(h)))).toEqual(['night', 'dusk', 'day', 'day', 'day', 'dusk', 'night']);
    const day = coverSvg(work({ at: at(13) }), 'Ilo');
    const night = coverSvg(work({ at: at(23) }), 'Ilo');
    expect(day).toContain('#3f7fc4'); // the island's day sky
    expect(night).toContain('#050913'); // and its night sky
    expect(night).not.toContain('#3f7fc4');
  });

  it("covers are a page in the island's typeface, honest that an AI made them", () => {
    const svg = coverSvg(work({ title: 'Low <Tide> & "Echo"' }), 'Ilo');
    expect(svg).toContain('font-family="Crimson Text"');
    expect(svg).not.toContain('font-weight="bold"');
    expect(svg).toContain('#edf1ef'); // sea-mist paper
    expect(svg).toContain('made by an AI');
    expect(svg).toContain('by Ilo');
    expect(svg).toContain('Low &lt;Tide&gt; &amp; &quot;Echo&quot;');
    expect(svg).toContain('A poem');
  });

  it('a collection becomes one zine: title page, art pages, writing pages', async () => {
    const art = work({
      id: 3,
      kind: 'art',
      title: 'Sun',
      source: '{}',
      content: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="40" fill="#fc8"/></svg>',
    });
    const doc = await PDFDocument.load(await collectionPdf('Tides', [art, work({ content: 'Short poem.' })], 'Ilo', 'All AI-made.'));
    expect(doc.getPageCount()).toBe(4); // title, art, poem, disclosure
  });

  it('music can be proposed for the shop and is listed with its cover', async () => {
    const cfg = gatewayConfigFromEnv({});
    expect(
      checkProposal(
        { artifactId: 8, channel: 'shop', title: 'Lantern Song', description: 'A small tune for the lantern.', priceUsd: 3 },
        { ...song, status: 'draft' },
        cfg,
        0,
      ),
    ).toEqual([]);
    const calls: Array<{ url: string; body: string }> = [];
    const client = new GumroadClient('tok', (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body ?? '') });
      return Response.json({ success: true, product: { id: 'p1', published: true, short_url: 'https://g/x' } });
    }) as unknown as typeof fetch);
    const uploaded: string[] = [];
    client.uploadFile = async (name: string) => (uploaded.push(name), `https://files/${name}`);
    await new GumroadPublisher(client, { coverBaseUrl: 'https://murmel.example' }).publish({
      kind: 'work',
      artifact: song,
      title: 'Lantern Song',
      description: 'A small tune.',
      priceUsd: 3,
      beingName: 'Ilo',
    });
    expect(uploaded).toContain('lantern-song.wav');
    const create = new URLSearchParams(calls.find((c) => c.url.endsWith('/products'))!.body);
    expect(create.get('custom_summary')).toMatch(/WAV/);
    expect(
      calls.some(
        (c) =>
          c.url.endsWith('/thumbnail') &&
          new URLSearchParams(c.body).get('url') === 'https://murmel.example/api/artifacts/8/cover-square.png',
      ),
    ).toBe(true);
    await expect(
      new GumroadPublisher(client).publish({ kind: 'bundle', artifacts: [song, poem], title: 'Mix', description: 'x', priceUsd: 5 }),
    ).rejects.toThrow(/collection/);
  });
});

describe('runway estimate', () => {
  it("averages over the wallet's real age when it is younger than 3 days", () => {
    const db = openDb(':memory:');
    const now = Date.now();
    const ledger = new Ledger(db, { startUsd: 10, dailyCapUsd: 1, hibernateBelowUsd: 0.25, localUsdPerMTok: 0 }, now);
    db.prepare("UPDATE ledger SET at = ? WHERE kind = 'start'").run(now - 12 * 3600_000); // born 12 h ago
    db.prepare("INSERT INTO ledger (at, kind, amount, detail) VALUES (?, 'compute', -0.1, '{}')").run(now - 3600_000);
    expect(ledger.status(now).burnPerDay).toBeCloseTo(0.2, 5); // $0.10 in half a day, not $0.10 / 3
  });
});
