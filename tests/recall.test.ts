// Recall quality (#167): which memory comes back for a situation. Each case is a tiny world of memories that are equally
// new; the distractors are a touch more important, so the expected memory only comes first if it is truly relevant.
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Memory, RELEVANCE_DAMPING, ftsQuery, relevanceFromBm25 } from '../server/src/brain/memory';
import { openDb } from '../server/src/db';

const NOW = 1_800_000_000_000;

/** The single memory recalled for a situation, among `others` (importance 5.1) and `target` (importance 5). */
function top(situation: string, target: string, others: string[]): string {
  const memory = new Memory(openDb(':memory:'));
  for (const t of others) memory.add('observation', t, 5.1, NOW - 3600_000);
  memory.add('observation', target, 5, NOW - 3600_000);
  return memory.recall(situation, 1, NOW)[0].text;
}

const FILLER = [
  'The lantern by the market glows at dusk.',
  'A gull sat on the signpost for a while.',
  'I planted seeds in the garden corner.',
  'Rain moved across the hills in the afternoon.',
];

// Cases that should come back: the target memory beats every other memory on relevance.
const SHOULD_MATCH: Array<{ name: string; situation: string; target: string; others?: string[] }> = [
  {
    name: 'plural situation finds singular memory (waves -> wave)',
    situation: 'The waves are loud tonight',
    target: 'I watched a single wave break on the rocks.',
  },
  {
    name: 'singular situation finds plural memory (wave -> waves)',
    situation: 'A wave reached the jetty',
    target: 'The waves kept coming in all morning.',
  },
  {
    name: 'plural situation finds singular memory (shops -> shop)',
    situation: 'Visitors asked about shops',
    target: 'My shop has three listings now.',
  },
  {
    name: 'verb forms (listing -> listed)',
    situation: 'I am listing a poem',
    target: 'I listed my first song for sale.',
  },
  {
    name: 'verb forms (painted -> painting)',
    situation: 'I painted the cliffs',
    target: 'Painting is how I spend quiet evenings.',
  },
  {
    name: 'rare word beats common word (print beats today)',
    situation: 'Today someone bought a print',
    target: 'I made a print of the harbour at night.',
    others: [
      'Today it rained.',
      'Today was calm.',
      'Today the gulls were loud.',
      'Today I walked to the hill.',
      'Today I rested.',
      'Today felt long.',
    ],
  },
  {
    name: 'short word counts (AI)',
    situation: 'Someone asked if I am an AI',
    target: 'I wondered what it means to be an AI.',
  },
  {
    name: 'exact words still match (shell tide pool)',
    situation: 'shell tide pool',
    target: 'Mara left me a blue shell at the tide pool.',
  },
];

// Cases that must not match: the target shares no real word with the situation, so the control (more important) wins.
const SHOULD_NOT_MATCH: Array<{ name: string; situation: string; target: string }> = [
  { name: 'no prefix match (art vs party)', situation: 'I made art', target: 'The party at the market was loud.' },
  { name: 'no substring match (ship vs worship)', situation: 'A ship passed', target: 'They worship the old stones.' },
  { name: 'stemming is not prefix matching (listening vs listed)', situation: 'I was listening', target: 'I listed a print.' },
  { name: 'stop words alone match nothing', situation: 'it was the and of', target: 'It was the best of the day.' },
];

describe('recall finds the memory that fits the situation', () => {
  it.each(SHOULD_MATCH)('$name', ({ situation, target, others }) => {
    expect(top(situation, target, others ?? FILLER)).toBe(target);
  });

  it.each(SHOULD_NOT_MATCH)('does not match: $name', ({ situation, target }) => {
    const control = 'Nothing much happened by the well.';
    expect(top(situation, target, [control])).toBe(control);
  });
});

describe('recall survives any situation text', () => {
  const HOSTILE = [
    '',
    '"',
    '""""',
    '"unclosed quote',
    'wave*',
    '*',
    'NEAR(wave shop, 2)',
    'wave AND shop',
    'wave OR',
    'NOT',
    'AND OR NOT NEAR',
    '-wave',
    'text: wave',
    'memories_fts: wave',
    '^wave',
    '(wave',
    'wave)',
    '{text}: wave',
    'wave + shop',
    "it's the shop's sign",
    '🌊🌊🌊',
    'café naïve',
    '\u0000\u0001',
    'a'.repeat(5000),
    Array.from({ length: 500 }, (_, i) => `word${i}`).join(' '),
  ];

  it.each(HOSTILE.map((s) => [JSON.stringify(s).slice(0, 40), s]))('%s', (_label, situation) => {
    const memory = new Memory(openDb(':memory:'));
    memory.add('observation', 'The waves near the shop were high.', 5, NOW);
    memory.add('observation', 'I wrote a poem.', 5, NOW);
    expect(() => memory.recall(situation, 2, NOW)).not.toThrow();
    expect(memory.recall(situation, 2, NOW)).toHaveLength(2);
  });

  it('treats query words that are FTS operators as plain words', () => {
    expect(top('NEAR', 'We sat near the shore.', FILLER)).toBe('We sat near the shore.');
  });

  it('builds the full-text query from quoted words only', () => {
    expect(ftsQuery('')).toBeUndefined();
    expect(ftsQuery('it was the and of " * -')).toBeUndefined();
    expect(ftsQuery(`Waves, waves! NEAR "the" shop's AI x`)).toBe('"waves" OR "near" OR "shop" OR "ai"');
    expect(ftsQuery('café-naïve')).toBe('"café" OR "naïve"');
  });
});

describe('relevance from BM25', () => {
  it('keeps the order, stays in 0..1, and lets only a strong best match come near 1', () => {
    const strong = relevanceFromBm25(
      new Map([
        [1, 40],
        [2, 4],
        [3, 0],
      ]),
    );
    expect(strong.get(1)).toBeCloseTo(40 / (40 + RELEVANCE_DAMPING));
    expect(strong.get(1)).toBeGreaterThan(0.75);
    expect(strong.get(2)).toBeLessThan(0.1);
    expect(strong.get(3)).toBe(0);
    const weak = relevanceFromBm25(new Map([[1, 0.5]])); // one common word, nothing better
    expect(weak.get(1)).toBeLessThan(0.05);
    expect(relevanceFromBm25(new Map()).size).toBe(0);
  });

  it('handles more matches than a spread of arguments could', () => {
    const many = new Map(Array.from({ length: 300_000 }, (_, i) => [i, i % 7] as [number, number]));
    expect(relevanceFromBm25(many).get(6)).toBeCloseTo(6 / (6 + RELEVANCE_DAMPING));
  });

  it('scores only the memories recall weighs: the newest 2000 and the important ones', () => {
    const db = openDb(':memory:');
    const memory = new Memory(db);
    memory.add('observation', 'An old kiln by the shore.', 4, NOW); // id 1: too old and not important
    memory.add('observation', 'The kiln cracked in the frost.', 8, NOW); // id 2: old but important
    const add = db.prepare("INSERT INTO memories (at, kind, text, importance, last_accessed) VALUES (?, 'observation', ?, 4, ?)");
    db.transaction(() => {
      for (let i = 0; i < 2000; i++) add.run(NOW, FILLER[i % FILLER.length], NOW);
    })();
    expect([...memory.relevance('kiln').keys()]).toEqual([2]);
  });

  it('gives no relevance when nothing matches, and recall still returns memories', () => {
    const memory = new Memory(openDb(':memory:'));
    memory.add('observation', 'The waves near the shop were high.', 5, NOW);
    expect(memory.relevance('zebra quantum').size).toBe(0);
    expect(memory.relevance('').size).toBe(0);
    expect(memory.recall('zebra quantum', 1, NOW)).toHaveLength(1);
  });
});

describe('the full-text index of memories', () => {
  const ftsCount = (db: Database.Database) => (db.prepare('SELECT count(*) AS n FROM memories_fts_docsize').get() as { n: number }).n;
  const matches = (db: Database.Database, word: string) =>
    (db.prepare('SELECT rowid FROM memories_fts WHERE memories_fts MATCH ?').all(`"${word}"`) as Array<{ rowid: number }>).map(
      (r) => r.rowid,
    );
  const check = (db: Database.Database) => db.prepare("INSERT INTO memories_fts(memories_fts) VALUES ('integrity-check')").run();
  /** The index's stored pages: any write to the index (an entry added, removed or rebuilt) changes them. */
  const indexData = (db: Database.Database) => db.prepare('SELECT id, block FROM memories_fts_data ORDER BY id').all();
  /** A world on disk, opened with raw SQLite so a test can write around the triggers. */
  function onDisk(test: (path: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), 'recall-'));
    try {
      test(join(dir, 'world.db'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('follows the memories table on insert, update and delete', () => {
    const db = openDb(':memory:');
    const memory = new Memory(db);
    memory.add('observation', 'The waves were high.', 5, NOW);
    memory.add('observation', 'I wrote a poem.', 5, NOW);
    expect(ftsCount(db)).toBe(2);
    expect(matches(db, 'wave')).toEqual([1]);

    db.prepare('UPDATE memories SET text = ? WHERE id = 1').run('The shop was quiet.');
    expect(matches(db, 'wave')).toEqual([]);
    expect(matches(db, 'shop')).toEqual([1]);

    const before = indexData(db);
    memory.recall('shop', 2, NOW + 3600_000); // touching last_accessed (and importance) leaves the index alone
    db.prepare('UPDATE memories SET importance = 9 WHERE id = 2').run();
    expect(db.prepare('SELECT count(*) AS n FROM memories WHERE last_accessed = ?').get(NOW + 3600_000)).toEqual({ n: 2 });
    expect(indexData(db)).toEqual(before);

    db.prepare('UPDATE memories SET id = 7 WHERE id = 1').run(); // a new id moves its entry too
    expect(matches(db, 'shop')).toEqual([7]);
    expect(indexData(db)).not.toEqual(before);
    expect(() => check(db)).not.toThrow();

    db.prepare('DELETE FROM memories WHERE id = 7').run();
    expect(matches(db, 'shop')).toEqual([]);
    expect(ftsCount(db)).toBe(1);
    expect(() => check(db)).not.toThrow();
  });

  it('is built on start for a world that has memories but no index, and not rebuilt when its count is in step', () => {
    onDisk((path) => {
      const old = new Database(path);
      old.exec(`CREATE TABLE memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
        importance REAL NOT NULL, last_accessed INTEGER NOT NULL
      )`);
      const add = old.prepare('INSERT INTO memories (at, kind, text, importance, last_accessed) VALUES (?, ?, ?, ?, ?)');
      for (const t of FILLER) add.run(NOW, 'observation', t, 5.1, NOW);
      add.run(NOW, 'observation', 'My shop has three listings now.', 5, NOW);
      old.close();

      const db = openDb(path);
      expect(ftsCount(db)).toBe(5);
      expect(() => check(db)).not.toThrow();
      expect(new Memory(db).recall('shops', 1, NOW)[0].text).toBe('My shop has three listings now.');
      db.close();

      // Change a text behind the triggers' back, keeping the count. The start check compares counts only, so a reopen
      // must leave the index alone: the old words still find it. Had it rebuilt, they would not.
      const raw = new Database(path);
      raw.exec('DROP TRIGGER memories_fts_update');
      raw.prepare('UPDATE memories SET text = ? WHERE id = 5').run('The kiln is warm tonight.');
      raw.close();
      const again = openDb(path);
      expect(matches(again, 'shop')).toEqual([5]);
      expect(matches(again, 'kiln')).toEqual([]);
      again.exec("INSERT INTO memories_fts (memories_fts) VALUES ('rebuild')"); // what a rebuild would have done
      expect(matches(again, 'shop')).toEqual([]);
      expect(matches(again, 'kiln')).toEqual([5]);
      again.close();
    });
  });

  it('is rebuilt on start when memories changed behind its back', () => {
    onDisk((path) => {
      const db = openDb(path);
      const memory = new Memory(db);
      for (const t of FILLER) memory.add('observation', t, 5, NOW);
      db.close();

      const raw = new Database(path); // a write the triggers never saw
      raw.exec('DROP TRIGGER memories_fts_insert');
      raw
        .prepare("INSERT INTO memories (at, kind, text, importance, last_accessed) VALUES (?, 'observation', ?, 5, ?)")
        .run(NOW, 'The kiln is warm tonight.', NOW);
      raw.close();

      const reopened = openDb(path);
      expect(ftsCount(reopened)).toBe(5);
      expect(matches(reopened, 'kiln')).toEqual([5]);
      expect(() => check(reopened)).not.toThrow();
      new Memory(reopened).add('observation', 'A second kiln was lit.', 5, NOW); // and the trigger is back
      expect(matches(reopened, 'kiln')).toEqual([5, 6]);
      reopened.close();
    });
  });
});
