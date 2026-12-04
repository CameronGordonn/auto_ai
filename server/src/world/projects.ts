// Projects (#192): work it holds across days, as a title and a few steps it marks done one at a time. Kept in the
// database, so they outlive a restart; finished and set-aside ones stay in the record. Titles and steps are public
// (the panel's journal page), so the tools that write them check them as public text. Step notes and reasons are not.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';

export const MAX_OPEN_PROJECTS = 2;
export const MIN_PROJECT_STEPS = 2;
export const MAX_PROJECT_STEPS = 8;
export const MAX_STEP_CHARS = 120;
export const MAX_PROJECT_TITLE_CHARS = 80;

export type ProjectStatus = 'open' | 'finished' | 'set_aside';

export interface ProjectStep {
  text: string;
  /** When it marked the step done, or null. */
  doneAt: number | null;
}

export interface Project {
  id: number;
  title: string;
  steps: ProjectStep[];
  status: ProjectStatus;
  startedAt: number;
  /** When it was finished or set aside. */
  endedAt: number | null;
}

/** What visitors may see of a project: its title and progress, never its notes or reasons. */
export interface PublicProject {
  id: number;
  title: string;
  steps: Array<{ text: string; done: boolean }>;
  status: ProjectStatus;
  startedAt: number;
  endedAt: number | null;
}

export const doneCount = (p: Project) => p.steps.filter((s) => s.doneAt !== null).length;

function startedAgo(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  return days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

/**
 * Its open projects as one plain line of fact for its perception, or '' when it has none:
 * `Projects: #1 "Tide zine", step 3 of 5 ("lay out the pages"), started 4 days ago.`
 */
export function projectsLine(open: Project[], now: number): string {
  if (!open.length) return '';
  const one = (p: Project) => {
    const k = Math.min(doneCount(p) + 1, p.steps.length);
    return `#${p.id} "${p.title}", step ${k} of ${p.steps.length} ("${p.steps[k - 1].text}"), started ${startedAgo(now - p.startedAt)}`;
  };
  return `Projects: ${open.map(one).join('; ')}.`;
}

export class Projects {
  /** The SQL condition for this being's rows. */
  private readonly mine: string;

  /** One being's projects (#186); Murmel's unless another is named. */
  constructor(
    private db: DB,
    readonly being: BeingId = MURMEL,
  ) {
    this.mine = ofBeing(being);
    db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, steps TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER, reason TEXT
    )`);
    ownedByBeing(db, 'projects');
  }

  private row(r: Record<string, unknown>): Project {
    return {
      id: Number(r.id),
      title: String(r.title),
      steps: JSON.parse(String(r.steps)) as ProjectStep[],
      status: r.status as ProjectStatus,
      startedAt: Number(r.started_at),
      endedAt: r.ended_at === null ? null : Number(r.ended_at),
    };
  }

  get(id: number): Project | undefined {
    const r = this.db.prepare(`SELECT * FROM projects WHERE id = ? AND ${this.mine}`).get(id) as Record<string, unknown> | undefined;
    return r ? this.row(r) : undefined;
  }

  /** Open projects, oldest first. */
  open(): Project[] {
    return (
      this.db.prepare(`SELECT * FROM projects WHERE ${this.mine} AND status = 'open' ORDER BY id`).all() as Array<Record<string, unknown>>
    ).map((r) => this.row(r));
  }

  /** Every project, newest first. */
  list(limit = 20): Project[] {
    return (
      this.db.prepare(`SELECT * FROM projects WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit) as Array<Record<string, unknown>>
    ).map((r) => this.row(r));
  }

  start(title: string, steps: string[], now: number): Project {
    const info = this.db
      .prepare("INSERT INTO projects (title, steps, status, started_at, being) VALUES (?, ?, 'open', ?, ?)")
      .run(title, JSON.stringify(steps.map((text) => ({ text, doneAt: null }))), now, this.being);
    return this.get(Number(info.lastInsertRowid))!;
  }

  /** Marks the next step done; the project is finished when its last step is. */
  advance(id: number, now: number): Project {
    const p = this.get(id)!;
    const next = p.steps.find((s) => s.doneAt === null);
    if (next) next.doneAt = now;
    const finished = doneCount(p) === p.steps.length;
    this.db
      .prepare(`UPDATE projects SET steps = ?, status = ?, ended_at = ? WHERE id = ? AND ${this.mine}`)
      .run(JSON.stringify(p.steps), finished ? 'finished' : 'open', finished ? now : null, id);
    return this.get(id)!;
  }

  setAside(id: number, reason: string, now: number): Project {
    this.db
      .prepare(`UPDATE projects SET status = 'set_aside', ended_at = ?, reason = ? WHERE id = ? AND ${this.mine}`)
      .run(now, reason, id);
    return this.get(id)!;
  }

  /** For the public route and the panel: every open project (there are at most 2), then the newest closed ones. */
  publicList(closed = 20): PublicProject[] {
    const rows = this.db
      .prepare(`SELECT * FROM projects WHERE ${this.mine} AND status != 'open' ORDER BY id DESC LIMIT ?`)
      .all(closed) as Array<Record<string, unknown>>;
    return [...this.open().reverse(), ...rows.map((r) => this.row(r))].map((p) => ({
      id: p.id,
      title: p.title,
      steps: p.steps.map((s) => ({ text: s.text, done: s.doneAt !== null })),
      status: p.status,
      startedAt: p.startedAt,
      endedAt: p.endedAt,
    }));
  }
}
