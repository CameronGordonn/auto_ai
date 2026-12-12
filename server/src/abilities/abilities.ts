// The being decides what it can do next. Two kinds of new ability:
//  - ritual:  a named sequence of actions it already has (with up to 3 parameters). Rituals cannot do
//             anything its existing actions cannot, so once they pass the charter check they become
//             usable right away (unless ABILITY_AUTO_APPROVE_RITUALS=0, then the keeper approves them).
//  - request: a genuinely new capability that needs code. It goes to the keeper, who accepts or
//             declines it; a developer then builds it, and the keeper marks it built.
// Nothing the being writes here is ever executed as code.
import { MURMEL, type BeingId } from '../../../shared/beings.js';
import { ofBeing, ownedByBeing, type DB } from '../db.js';
import { charterConcerns } from './charter.js';

export type AbilityKind = 'ritual' | 'request';
export type AbilityStatus = 'pending' | 'active' | 'declined' | 'accepted' | 'built' | 'retired';

export interface RitualStep {
  tool: string;
  input: Record<string, unknown>;
}

export interface Ability {
  id: number;
  at: number;
  name: string;
  kind: AbilityKind;
  description: string;
  why: string;
  params: string[];
  steps: RitualStep[];
  status: AbilityStatus;
  note: string;
  decidedAt: number | null;
  uses: number;
}

/** Actions a ritual may contain: things inside the world that are already validated and cheap. */
export const RITUAL_TOOLS = [
  'look_around',
  'say',
  'write_journal',
  'remember',
  'set_goal',
  'pick_up',
  'drop',
  'eat',
  'build',
  'plant',
  'leave_note',
  'give_gift',
  'perform',
  'recall_visitor',
  'check_shop',
] as const;
export const MAX_RITUAL_STEPS = 6;
export const MAX_ABILITY_PROPOSALS_PER_DAY = 2;
const NAME = /^[a-z][a-z0-9_]{2,31}$/;
const PARAM = /^[a-z][a-z0-9_]{0,19}$/;

export interface AbilityInput {
  name?: unknown;
  kind?: unknown;
  description?: unknown;
  why?: unknown;
  params?: unknown;
  steps?: unknown;
}

export type AbilityNotice = (text: string, importance: number) => void;

export class AbilityBook {
  /** Told when a request waits for the keeper (phone alerts). */
  onPending?: (a: { id: number; name: string; kind: string }) => void;

  /** The SQL condition for this being's abilities (#266): each being has its own book, in one table. */
  private readonly mine: string;

  constructor(
    private db: DB,
    private notify: AbilityNotice,
    private autoApproveRituals = process.env.ABILITY_AUTO_APPROVE_RITUALS !== '0',
    readonly being: BeingId = MURMEL,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS abilities (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
      description TEXT NOT NULL, why TEXT NOT NULL, params TEXT NOT NULL, steps TEXT NOT NULL,
      status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', decided_at INTEGER, uses INTEGER NOT NULL DEFAULT 0
    )`);
    ownedByBeing(db, 'abilities');
    this.mine = ofBeing(being);
  }

  private row(r: Record<string, unknown>): Ability {
    return {
      id: r.id as number,
      at: r.at as number,
      name: r.name as string,
      kind: r.kind as AbilityKind,
      description: r.description as string,
      why: r.why as string,
      params: JSON.parse(r.params as string),
      steps: JSON.parse(r.steps as string),
      status: r.status as AbilityStatus,
      note: r.note as string,
      decidedAt: (r.decided_at as number | null) ?? null,
      uses: r.uses as number,
    };
  }

  get(id: number): Ability | undefined {
    const r = this.db.prepare(`SELECT * FROM abilities WHERE id = ? AND ${this.mine}`).get(id) as Record<string, unknown> | undefined;
    return r ? this.row(r) : undefined;
  }

  list(limit = 100): Ability[] {
    return (
      this.db.prepare(`SELECT * FROM abilities WHERE ${this.mine} ORDER BY id DESC LIMIT ?`).all(limit) as Record<string, unknown>[]
    ).map((r) => this.row(r));
  }

  activeRitual(name: string): Ability | undefined {
    const r = this.db
      .prepare(`SELECT * FROM abilities WHERE name = ? AND kind = 'ritual' AND status = 'active' AND ${this.mine}`)
      .get(name) as Record<string, unknown> | undefined;
    return r ? this.row(r) : undefined;
  }

  /** What the being should know about its own abilities. */
  summary(): { rituals: Ability[]; requests: Ability[] } {
    const all = this.list(200);
    return {
      rituals: all.filter((a) => a.kind === 'ritual' && (a.status === 'active' || a.status === 'pending')),
      requests: all.filter((a) => a.kind === 'request' && a.status !== 'retired').slice(0, 8),
    };
  }

  propose(input: AbilityInput, now = Date.now()): { ok: boolean; result: string } {
    const name = String(input.name ?? '')
      .trim()
      .toLowerCase();
    const kind = String(input.kind ?? '') as AbilityKind;
    const description = String(input.description ?? '')
      .trim()
      .slice(0, 600);
    const why = String(input.why ?? '')
      .trim()
      .slice(0, 600);
    const errs: string[] = [];
    if (!NAME.test(name)) errs.push('name must be 3-32 chars of lowercase letters, digits and _ (starting with a letter)');
    if (kind !== 'ritual' && kind !== 'request') errs.push('kind must be "ritual" or "request"');
    if (description.length < 10) errs.push('describe the ability in at least a sentence');
    if (why.length < 10) errs.push('say why you want it');
    const taken = this.db
      .prepare(`SELECT 1 FROM abilities WHERE name = ? AND status IN ('pending','active','accepted','built') AND ${this.mine}`)
      .get(name);
    if (taken) errs.push(`you already have or asked for an ability called "${name}"`);
    const recent = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM abilities WHERE at >= ? AND ${this.mine}`).get(now - 86400_000) as { n: number }
    ).n;
    if (recent >= MAX_ABILITY_PROPOSALS_PER_DAY) errs.push(`at most ${MAX_ABILITY_PROPOSALS_PER_DAY} ability proposals a day`);

    let params: string[] = [];
    const steps: RitualStep[] = [];
    if (kind === 'ritual') {
      params = Array.isArray(input.params) ? input.params.map((p) => String(p)) : [];
      if (params.length > 3 || params.some((p) => !PARAM.test(p))) errs.push('params: up to 3 short lowercase names');
      if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > MAX_RITUAL_STEPS) {
        errs.push(`a ritual needs 1 to ${MAX_RITUAL_STEPS} steps`);
      } else {
        for (const [i, s] of (input.steps as unknown[]).entries()) {
          const st = s as Partial<RitualStep> | null;
          const tool = String(st?.tool ?? '');
          if (!(RITUAL_TOOLS as readonly string[]).includes(tool)) {
            errs.push(`step ${i + 1}: "${tool}" cannot be part of a ritual (allowed: ${RITUAL_TOOLS.join(', ')})`);
            continue;
          }
          const raw = st?.input && typeof st.input === 'object' && !Array.isArray(st.input) ? (st.input as Record<string, unknown>) : {};
          const entries = Object.entries(raw);
          if (entries.length > 8) {
            errs.push(`step ${i + 1}: too many inputs`);
            continue;
          }
          const inp: Record<string, unknown> = {};
          for (const [k, v] of entries) {
            if (!/^[a-z_]{1,32}$/.test(k)) errs.push(`step ${i + 1}: bad input name "${k.slice(0, 40)}"`);
            else if (typeof v === 'string') {
              if (v.length > 2000) errs.push(`step ${i + 1}: ${k} is too long`);
              else if (v.startsWith('$') && !params.includes(v.slice(1))) errs.push(`step ${i + 1}: unknown parameter ${v.slice(0, 40)}`);
              else inp[k] = v;
            } else if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') inp[k] = v;
            else errs.push(`step ${i + 1}: ${k} must be text, a number or true/false`);
          }
          steps.push({ tool, input: inp });
        }
      }
    }
    const concerns = charterConcerns(`${name.replace(/_/g, ' ')} ${description} ${why} ${JSON.stringify(steps)}`);
    if (concerns.length) errs.push(`this goes against your charter (${concerns.join(', ')})`);
    if (errs.length) return { ok: false, result: `ability not accepted: ${errs.join('; ')}` };

    const status: AbilityStatus = kind === 'ritual' && this.autoApproveRituals ? 'active' : 'pending';
    const info = this.db
      .prepare(
        'INSERT INTO abilities (at, name, kind, description, why, params, steps, status, decided_at, being) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        now,
        name,
        kind,
        description,
        why,
        JSON.stringify(params),
        JSON.stringify(steps),
        status,
        status === 'active' ? now : null,
        this.being,
      );
    const id = Number(info.lastInsertRowid);
    if (status === 'active') return { ok: true, result: `ritual "${name}" (#${id}) is now part of you. Use it with perform_ritual.` };
    this.onPending?.({ id, name, kind });
    return {
      ok: true,
      result:
        kind === 'request'
          ? `request #${id} "${name}" is with your keeper. New abilities need someone to build them, so this may take days, and they may say no.`
          : `ritual #${id} "${name}" is waiting for your keeper's approval`,
    };
  }

  /** Substitute $params in a ritual's steps. */
  expand(ability: Ability, args: Record<string, unknown>): RitualStep[] | string {
    for (const p of ability.params) if (args[p] === undefined) return `missing argument "${p}"`;
    return ability.steps.map((s) => ({
      tool: s.tool,
      input: Object.fromEntries(
        Object.entries(s.input).map(([k, v]) => [k, typeof v === 'string' && v.startsWith('$') ? args[v.slice(1)] : v]),
      ),
    }));
  }

  used(id: number): void {
    this.db.prepare(`UPDATE abilities SET uses = uses + 1 WHERE id = ? AND ${this.mine}`).run(id);
  }

  /** Keeper decisions. */
  decide(id: number, decision: 'approve' | 'decline' | 'built' | 'retire', note = '', now = Date.now()): Ability {
    const a = this.get(id);
    if (!a) throw new Error('no such ability');
    const said = note ? ` Your keeper said: "${note}"` : '';
    let status: AbilityStatus;
    if (decision === 'approve') {
      if (a.status !== 'pending') throw new Error('not pending');
      status = a.kind === 'ritual' ? 'active' : 'accepted';
      this.notify(
        a.kind === 'ritual'
          ? `Your keeper approved your ritual "${a.name}". You can perform it now.${said}`
          : `Your keeper accepted your request for "${a.name}". It will be built for you; it is not available yet.${said}`,
        7,
      );
    } else if (decision === 'decline') {
      if (a.status !== 'pending' && a.status !== 'accepted') throw new Error('not pending');
      status = 'declined';
      this.notify(`Your keeper declined "${a.name}".${said}`, 6);
    } else if (decision === 'built') {
      if (a.kind !== 'request' || a.status !== 'accepted') throw new Error('only accepted requests can be marked built');
      status = 'built';
      this.notify(`The ability you asked for, "${a.name}", now exists. Look at your tools.${said}`, 8);
    } else {
      status = 'retired';
      this.notify(`Your ability "${a.name}" was retired.${said}`, 5);
    }
    this.db.prepare(`UPDATE abilities SET status = ?, note = ?, decided_at = ? WHERE id = ? AND ${this.mine}`).run(status, note, now, id);
    return this.get(id)!;
  }
}
