// Everything the being makes. Content stays inside the world until the gateway releases it.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';

export type ArtifactKind = 'art' | 'code' | 'writing' | 'music';
export const WRITING_FORMS = ['poem', 'story', 'letter', 'essay', 'lyrics', 'journal_zine'] as const;
export type ArtifactStatus = 'draft' | 'proposed' | 'released' | 'rejected';

export interface CodeFile {
  path: string;
  content: string;
}

export interface Artifact {
  id: number;
  at: number;
  kind: ArtifactKind;
  title: string;
  statement: string; // the being's own words about the piece
  content: string; // art: SVG · code: JSON CodeFile[] · writing: the text · music: JSON Score
  source: string; // art: the JSON program · writing: its form (poem, story…) · otherwise ''
  status: ArtifactStatus;
  exhibitSlot: number | null; // 0..GALLERY_SLOTS-1 when hanging in the gallery
}

export const GALLERY_SLOTS = 3;
const SAFE_PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_\-./]{1,80}$/;
const MAX_FILES = 10;
const MAX_FILE_BYTES = 20_000;

export function validateCodeFiles(input: unknown): { ok: true; files: CodeFile[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || !input.length) return { ok: false, error: 'files must be a non-empty array' };
  if (input.length > MAX_FILES) return { ok: false, error: `at most ${MAX_FILES} files` };
  const files: CodeFile[] = [];
  const seen = new Set<string>();
  for (const f of input) {
    const path = String((f as CodeFile)?.path ?? '');
    const content = String((f as CodeFile)?.content ?? '');
    if (!SAFE_PATH.test(path) || path.startsWith('.git')) return { ok: false, error: `unsafe path "${path}"` };
    if (seen.has(path)) return { ok: false, error: `duplicate path "${path}"` };
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) return { ok: false, error: `${path} is larger than ${MAX_FILE_BYTES} bytes` };
    seen.add(path);
    files.push({ path, content });
  }
  return { ok: true, files };
}

/**
 * One being's studio (#187): every read and write is of its own works only. Murmel's studio is the one the gateway,
 * the shop and the public routes are given, so another being's works can never be released, sold or posted: to them
 * they do not exist (`get` of its id answers undefined).
 */
export class Studio {
  /** The SQL condition for this being's works. */
  private readonly mine: string;

  constructor(
    private db: DB,
    readonly being: BeingId = MURMEL,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS artifacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
      title TEXT NOT NULL, statement TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft', exhibit_slot INTEGER
    )`);
    ownedByBeing(db, 'artifacts');
    this.mine = ofBeing(being);
  }

  private row(r: Record<string, unknown> | undefined): Artifact | undefined {
    if (!r) return undefined;
    return {
      id: r.id as number,
      at: r.at as number,
      kind: r.kind as ArtifactKind,
      title: r.title as string,
      statement: r.statement as string,
      content: r.content as string,
      source: r.source as string,
      status: r.status as ArtifactStatus,
      exhibitSlot: (r.exhibit_slot as number | null) ?? null,
    };
  }

  create(a: Pick<Artifact, 'kind' | 'title' | 'statement' | 'content' | 'source'>, now = Date.now()): Artifact {
    const info = this.db
      .prepare('INSERT INTO artifacts (at, kind, title, statement, content, source, being) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now, a.kind, a.title, a.statement, a.content, a.source, this.being);
    return this.get(Number(info.lastInsertRowid))!;
  }

  /** The earliest other work with this title (trimmed, ignoring case), if there is one. */
  sameTitle(title: string, exceptId: number): Pick<Artifact, 'id' | 'kind' | 'title'> | undefined {
    const t = title.trim();
    if (!t) return undefined;
    return this.db
      .prepare(`SELECT id, kind, title FROM artifacts WHERE lower(trim(title)) = lower(?) AND id <> ? AND ${this.mine} ORDER BY id LIMIT 1`)
      .get(t, exceptId) as Pick<Artifact, 'id' | 'kind' | 'title'> | undefined;
  }

  get(id: number): Artifact | undefined {
    return this.row(
      this.db.prepare(`SELECT * FROM artifacts WHERE id = ? AND ${this.mine}`).get(id) as Record<string, unknown> | undefined,
    );
  }

  list(limit = 50): Artifact[] {
    return (
      this.db.prepare(`SELECT * FROM artifacts WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit) as Record<string, unknown>[]
    ).map((r) => this.row(r)!);
  }

  exhibited(): Artifact[] {
    return (
      this.db.prepare(`SELECT * FROM artifacts WHERE exhibit_slot IS NOT NULL AND ${this.mine} ORDER BY exhibit_slot`).all() as Record<
        string,
        unknown
      >[]
    ).map((r) => this.row(r)!);
  }

  /** Hang an artwork in a gallery slot, replacing whatever was there. */
  exhibit(id: number, slot: number): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`UPDATE artifacts SET exhibit_slot = NULL WHERE (exhibit_slot = ? OR id = ?) AND ${this.mine}`).run(slot, id);
      this.db.prepare(`UPDATE artifacts SET exhibit_slot = ? WHERE id = ? AND ${this.mine}`).run(slot, id);
    });
    tx();
  }

  setStatus(id: number, status: ArtifactStatus): void {
    this.db.prepare(`UPDATE artifacts SET status = ? WHERE id = ? AND ${this.mine}`).run(status, id);
  }

  countSince(at: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM artifacts WHERE at >= ? AND ${this.mine}`).get(at) as { n: number }).n;
  }
}

/** Which outward channels each kind of work may use. */
export const CHANNELS_FOR_KIND: Record<ArtifactKind, Array<'shop' | 'github'>> = {
  art: ['shop', 'github'],
  writing: ['shop', 'github'],
  music: ['shop', 'github'],
  code: ['github'],
};
