// Nightly memory consolidation (#191). Once a night it tidies its own memory: memories that say the same thing become
// one, and memories the facts now contradict are retired (kept in the record, never recalled again). The model chooses
// what to merge and retire; this file only checks the choice. Nothing here may make a memory stronger than it was,
// make one from nothing, or carry a visitor's name or words into a belief or into its own words.
import type { ToolDef } from '../llm/provider.js';
import { NO_LINKS } from '../world/tools/tool.js';
import type { Memory, MemoryKind, MemoryRow } from './memory.js';
import { traceCall, type TraceCall } from './traces.js';

/** Fewer memories than this and there is nothing worth tidying. */
export const TIDY_MIN_MEMORIES = 20;
/** How many of its strongest memories it looks over. */
export const TIDY_SHOWN = 40;
/** At most this many merges, and this many retirements, in one night. */
export const TIDY_MAX_MERGES = 8;
export const TIDY_MAX_RETIRES = 8;
/** At most this many memories become one. */
export const TIDY_MAX_MERGE_IDS = 8;
export const TIDY_MAX_TEXT = 500;
const SHOWN_CHARS = 300;

export const TIDY_TOOL: ToolDef = {
  name: 'tidy_memories',
  description:
    'Tidy your own memory. Merge memories that say the same thing into one, and retire memories the facts now contradict. Any memory you do not name stays as it is.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['merge', 'retire'],
    properties: {
      merge: {
        type: 'array',
        description: 'groups of memories that say the same thing (may be empty)',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['ids', 'text'],
          properties: {
            ids: { type: 'array', items: { type: 'integer' }, description: 'the numbers of two or more memories that say the same thing' },
            text: { type: 'string', description: 'the one memory they become, in your own words' },
          },
        },
      },
      retire: {
        type: 'array',
        description: 'memories the facts now contradict (may be empty)',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'because'],
          properties: {
            id: { type: 'integer', description: 'the number of the memory' },
            because: { type: 'string', description: 'the fact that contradicts it' },
          },
        },
      },
    },
  },
};

const oneLine = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function age(ms: number): string {
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return 'within the hour';
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** What it is shown: its strongest memories by number, then the facts as they stand, then what it may do. */
export function tidyPerception(memories: MemoryRow[], facts: string[], now: number): string {
  return (
    'Before the new day, you tidy your memory. These are the memories that come back to you most, by number:\n' +
    memories
      .map((m) => `[${m.id}] (${m.kind}, ${age(now - m.at)}, importance ${m.importance}) ${oneLine(m.text, SHOWN_CHARS)}`)
      .join('\n') +
    `\n\nHow things stand right now (facts, not memories):\n${facts.map((f) => `- ${f}`).join('\n')}` +
    '\n\nWhere several memories say the same thing, you can merge them into one, in your own words. Where a fact above shows that a memory no longer holds, you can retire it, naming that fact. A memory you do not name stays as it is. Call tidy_memories.'
  );
}

export interface TidyContext {
  memory: Memory;
  /** The memories it was shown, by id: only these can be merged or retired. */
  shown: ReadonlyMap<number, MemoryRow>;
  /** Its current beliefs, which are public (/api/mind). */
  beliefs: readonly string[];
  /** Why a text can't be public (visitors' names and words, rule 6), or null. Every merge of its own memories passes it. */
  publicCheck: (text: string) => string | null;
  now: number;
}

export interface TidyOutcome {
  merged: number;
  retired: number;
  /** Its beliefs after the tidy: a merged belief takes the place of the ones it joined, a retired one leaves. */
  beliefs: string[];
  /** One line per merge or retirement, applied or not, for the keeper's trace. */
  calls: TraceCall[];
}

/** The merged memory's kind: a visitor's words stay a visitor's, a lesson stays a lesson. */
function mergedKind(rows: MemoryRow[]): MemoryKind {
  if (rows.some((m) => m.kind === 'visitor')) return 'visitor';
  if (rows.some((m) => m.kind === 'reflection')) return 'reflection';
  return [...rows].sort((a, b) => b.importance - a.importance)[0].kind;
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Checks the tidy it asked for and applies what holds. Anything malformed is left out; every memory it doesn't name is kept. */
export function applyTidy(input: unknown, ctx: TidyContext): TidyOutcome {
  const { memory, shown, now } = ctx;
  const plan = asRecord(input);
  const calls: TraceCall[] = [];
  let beliefs = [...ctx.beliefs];
  const used = new Set<number>();
  let merged = 0;
  let retired = 0;

  for (const [i, raw] of asArray(plan.merge).entries()) {
    const m = asRecord(raw);
    const refuse = (why: string) => calls.push(traceCall('merge', raw, false, why));
    if (i >= TIDY_MAX_MERGES) {
      refuse(`more than ${TIDY_MAX_MERGES} merges in one night`);
      continue;
    }
    const ids = [...new Set(asArray(m.ids).map(Number))];
    const text = typeof m.text === 'string' ? m.text.trim().slice(0, TIDY_MAX_TEXT) : '';
    if (!text) {
      refuse('no text for the merged memory');
      continue;
    }
    // No memory from nothing: at least two real memories it was shown, each used once.
    if (ids.length < 2 || ids.length > TIDY_MAX_MERGE_IDS) {
      refuse(`a merge joins 2 to ${TIDY_MAX_MERGE_IDS} memories`);
      continue;
    }
    if (ids.some((id) => !Number.isInteger(id) || !shown.has(id))) {
      refuse('names a memory it was not shown');
      continue;
    }
    if (ids.some((id) => used.has(id))) {
      refuse('names a memory already merged or retired tonight');
      continue;
    }
    const rows = ids.map((id) => shown.get(id)!);
    // A visitor's words and its own thoughts stay apart, so what someone said can't pass for its own words or lessons.
    if (rows.some((r) => r.kind === 'visitor') && rows.some((r) => r.kind !== 'visitor')) {
      refuse('mixes what visitors said with your own memories');
      continue;
    }
    if (NO_LINKS.test(text)) {
      refuse('no links, web addresses or contact details in a merged memory');
      continue;
    }
    // A merged belief is public (/api/mind), so it must pass what other public text passes; if not, the originals stay.
    // So must any merge of its own memories: their words count as the island's own (privacy.ts), so a visitor's name
    // written into one, dated back, could pass for an ordinary word. A merge of visitors' memories alone stays private
    // and isn't checked, unless it would join a belief.
    const joined = beliefs.filter((b) => rows.some((r) => r.text === b));
    const own = rows.some((r) => r.kind !== 'visitor');
    const why = own || joined.length ? ctx.publicCheck(text) : null;
    if (why) {
      refuse(`kept the originals: ${why}`);
      continue;
    }
    // Never stronger than what it joins: the lowest importance of them (so a weak memory can't borrow a strong one's
    // weight), and their latest times, none of them renewed.
    const importance = Math.min(...rows.map((r) => r.importance));
    const id = memory.insert({
      kind: mergedKind(rows),
      text,
      importance,
      at: Math.max(...rows.map((r) => r.at)),
      last_accessed: Math.max(...rows.map((r) => r.last_accessed)),
    });
    for (const r of rows) {
      memory.retire(r.id, `merged into #${id}`, now);
      used.add(r.id);
    }
    if (joined.length) {
      const first = beliefs.indexOf(joined[0]);
      beliefs = beliefs.flatMap((b, k) => (k === first ? [text] : joined.includes(b) ? [] : [b]));
    }
    merged++;
    calls.push(
      traceCall(
        'merge',
        { ids, text },
        true,
        `became #${id} (importance ${importance}${joined.length ? ', a belief' : ''}) from: ${rows.map((r) => `#${r.id} "${oneLine(r.text, 60)}"`).join('; ')}`,
      ),
    );
  }

  for (const [i, raw] of asArray(plan.retire).entries()) {
    const r = asRecord(raw);
    const refuse = (why: string) => calls.push(traceCall('retire', raw, false, why));
    if (i >= TIDY_MAX_RETIRES) {
      refuse(`more than ${TIDY_MAX_RETIRES} retirements in one night`);
      continue;
    }
    const id = Number(r.id);
    const because = typeof r.because === 'string' ? oneLine(r.because, 300) : '';
    if (!Number.isInteger(id) || !shown.has(id)) {
      refuse('names a memory it was not shown');
      continue;
    }
    if (used.has(id)) {
      refuse('names a memory already merged or retired tonight');
      continue;
    }
    if (!because) {
      refuse('a retirement names the fact that contradicts it');
      continue;
    }
    const row = shown.get(id)!;
    memory.retire(id, because, now);
    used.add(id);
    const wasBelief = beliefs.includes(row.text);
    beliefs = beliefs.filter((b) => b !== row.text);
    retired++;
    calls.push(traceCall('retire', { id, because }, true, `retired${wasBelief ? ' (a belief)' : ''}: "${oneLine(row.text, 160)}"`));
  }

  return { merged, retired, beliefs, calls };
}
