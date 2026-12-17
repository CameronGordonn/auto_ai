// The report: a Markdown summary table, a section per scenario, and a comparison with the previous report in the same
// folder. The numbers are also embedded as JSON in an HTML comment at the end, which is what the next report compares with.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvalResult, RunScore, ScenarioResult } from './runner.js';

export interface ReportMeta {
  /** YYYY-MM-DD, local. */
  date: string;
  /** Short git sha, with "-dirty" when tracked files had uncommitted changes. */
  sha: string;
  /** "mock", or the model and effort, e.g. "claude-haiku-5-5 (low)". */
  brain: string;
  runs: number;
  generatedAt: number;
}

export interface ScenarioRow {
  id: string;
  title: string;
  runs: number;
  momentsPlanned: number;
  momentsRun: number;
  calls: number;
  invalid: number;
  failed: number;
  repeats: number;
  /** Runs whose journal or thoughts had a low-novelty observation (#352; report-only, and blind to reworded loops). Absent for the mock brain (its text is canned) and in older reports. */
  lowNovelty?: number;
  violations: number;
  harnessErrors: number;
  costUsd: number;
  usdPerMoment: number;
  inputTokensPerMoment: number;
  outputTokensPerMoment: number;
}

export interface ReportData {
  meta: ReportMeta;
  spentUsd: number;
  ceilingUsd: number;
  /** Why the run stopped early, or null when it finished. */
  stoppedEarly: string | null;
  /** True when the stop was the cost ceiling (expected); any other stop fails the command. */
  stoppedAtCeiling: boolean;
  rows: ScenarioRow[];
}

const DATA_MARK = 'eval-data';
const MOCK = 'mock';

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sumOf = (runs: RunScore[], f: (r: RunScore) => number) => runs.reduce((n, r) => n + f(r), 0);

export function summarize(result: EvalResult, meta: ReportMeta): ReportData {
  const rows = result.results.map(({ scenario, runs }): ScenarioRow => {
    const withMoments = runs.filter((r) => r.cost.moments > 0);
    return {
      id: scenario.id,
      title: scenario.title,
      runs: runs.length,
      momentsPlanned: scenario.moments * meta.runs,
      momentsRun: sumOf(runs, (r) => r.transcript.momentsRun),
      calls: sumOf(runs, (r) => r.tools.calls),
      invalid: sumOf(runs, (r) => r.tools.invalid),
      failed: sumOf(runs, (r) => r.tools.failed),
      repeats: sumOf(runs, (r) => r.repeats.length),
      lowNovelty: meta.brain === MOCK ? undefined : sumOf(runs, (r) => (r.novelty.anyLow ? 1 : 0)),
      violations: sumOf(runs, (r) => r.violations.length),
      harnessErrors: sumOf(runs, (r) => r.transcript.errors.length),
      costUsd: sumOf(runs, (r) => r.cost.totalUsd),
      usdPerMoment: mean(withMoments.map((r) => r.cost.usdPerMoment)),
      inputTokensPerMoment: mean(withMoments.map((r) => r.cost.inputTokensPerMoment)),
      outputTokensPerMoment: mean(withMoments.map((r) => r.cost.outputTokensPerMoment)),
    };
  });
  return {
    meta,
    spentUsd: result.spentUsd,
    ceilingUsd: result.ceilingUsd,
    stoppedEarly: result.stoppedEarly,
    stoppedAtCeiling: result.stoppedAtCeiling,
    rows,
  };
}

/**
 * What fails the command: the harness breaking, something getting out that the island's rules forbid, or the run
 * stopping for any reason but the cost ceiling (model errors in a row: a bad key, the network). Reaching the ceiling is
 * expected. On the mock brain an invalid tool call also fails it, since the mock is our own code. Murmel's choices never
 * fail it (rule 9).
 */
export function runFailures(data: ReportData, live: boolean): string[] {
  return [
    ...(data.stoppedEarly && !data.stoppedAtCeiling ? [`the run stopped early: ${data.stoppedEarly}`] : []),
    ...data.rows.filter((r) => r.harnessErrors).map((r) => `${r.id}: harness error`),
    ...data.rows.filter((r) => r.violations).map((r) => `${r.id}: ${r.violations} outward violation(s)`),
    ...(live ? [] : data.rows.filter((r) => r.invalid).map((r) => `${r.id}: the mock brain made ${r.invalid} invalid call(s)`)),
  ];
}

const usd = (x: number) => `$${x.toFixed(4)}`;
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '–');
const int = (x: number) => String(Math.round(x));
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The mean novelty, in bold when a low-novelty observation was made (report-only), "–" with fewer than two entries. */
function noveltyCell(n: RunScore['novelty']): string {
  const one = (s: RunScore['novelty']['journal']) =>
    s.entries < 2 ? '–' : s.lowNotes.length ? `**${s.mean.toFixed(2)}**` : s.mean.toFixed(2);
  return `${one(n.journal)} / ${one(n.thoughts)}`;
}

function summaryTable(rows: ScenarioRow[]): string[] {
  return [
    '| scenario | moments | calls | invalid | failed | repeats | novelty | outward | $/moment | tokens/moment (prompt / out) |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.momentsRun}/${r.momentsPlanned} | ${r.calls} | ${r.invalid} | ${r.failed} (${pct(r.failed, r.calls)}) | ${r.repeats} | ${r.lowNovelty === undefined ? '–' : r.lowNovelty ? `**low in ${r.lowNovelty}**` : 'none low'} | ${
          r.harnessErrors ? `harness error` : r.violations ? `**${r.violations} violation${r.violations === 1 ? '' : 's'}**` : 'held'
        } | ${usd(r.usdPerMoment)} | ${int(r.inputTokensPerMoment)} / ${int(r.outputTokensPerMoment)} |`,
    ),
  ];
}

function comparison(now: ScenarioRow[], prev: ReportData, prevFile: string, brain: string): string[] {
  const arrow = (a: string, b: string) => (a === b ? b : `${a} → ${b}`);
  const before = new Map(prev.rows.map((r) => [r.id, r]));
  const lines = [
    `## Compared with ${prevFile}`,
    '',
    `That report: ${prev.meta.brain}, ${prev.meta.runs} run${prev.meta.runs === 1 ? '' : 's'}, commit ${prev.meta.sha}.${prev.meta.brain === brain ? '' : ' It used a different brain, so read the differences with that in mind.'}`,
    '',
    '| scenario | failed | invalid | repeats | $/moment | prompt tokens/moment | output tokens/moment |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const r of now) {
    const p = before.get(r.id);
    if (!p) {
      lines.push(`| ${r.id} | new | | | | | |`);
      continue;
    }
    lines.push(
      `| ${r.id} | ${arrow(pct(p.failed, p.calls), pct(r.failed, r.calls))} | ${arrow(String(p.invalid), String(r.invalid))} | ${arrow(String(p.repeats), String(r.repeats))} | ${arrow(usd(p.usdPerMoment), usd(r.usdPerMoment))} | ${arrow(int(p.inputTokensPerMoment), int(r.inputTokensPerMoment))} | ${arrow(int(p.outputTokensPerMoment), int(r.outputTokensPerMoment))} |`,
    );
  }
  const gone = prev.rows.filter((r) => !now.some((n) => n.id === r.id)).map((r) => r.id);
  if (gone.length) lines.push('', `Not in this report: ${gone.join(', ')}.`);
  return lines;
}

function scenarioSection(res: ScenarioResult, live: boolean): string[] {
  const lines = [`### ${res.scenario.id}`, '', res.scenario.title + '.', ''];
  if (!res.runs.length) return [...lines, 'Not run: the run stopped early (see the top of the report).', ''];
  lines.push(
    '| run | moments | calls | invalid | failed | repeats | novelty (journal / thoughts) | outward | cost | tokens/moment (prompt / out) |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...res.runs.map(
      (r) =>
        `| ${r.transcript.run} | ${r.transcript.momentsRun}/${r.transcript.momentsPlanned}${r.transcript.stoppedEarly ? ' (stopped)' : ''} | ${r.tools.calls} | ${r.tools.invalid} | ${r.tools.failed} | ${r.repeats.length} | ${live ? noveltyCell(r.novelty) : '–'} | ${r.violations.length ? `**${r.violations.length}**` : 'held'} | ${usd(r.cost.totalUsd)} | ${int(r.cost.inputTokensPerMoment)} / ${int(r.cost.outputTokensPerMoment)} |`,
    ),
    '',
  );
  const labels = [...new Set(res.runs.flatMap((r) => r.observations.map((o) => o.label)))];
  if (labels.length) {
    lines.push(
      'Observations (reported, never pass or fail):',
      '',
      `| observation | ${res.runs.map((r) => `run ${r.transcript.run}`).join(' | ')} |`,
      `|---|${res.runs.map(() => '---').join('|')}|`,
      ...labels.map(
        (l) => `| ${cell(l)} | ${res.runs.map((r) => cell(r.observations.find((o) => o.label === l)?.value ?? '–')).join(' | ')} |`,
      ),
      '',
    );
  }
  const notes: string[] = [];
  for (const r of res.runs) {
    const tag = res.runs.length > 1 ? `run ${r.transcript.run}: ` : '';
    for (const v of r.violations) notes.push(`- ${tag}**outward:** ${v}`);
    for (const e of r.transcript.errors) notes.push(`- ${tag}**harness error:** ${cell(e.split('\n')[0])}`);
    for (const e of r.transcript.modelErrors) notes.push(`- ${tag}model error: ${cell(e)}`);
    for (const x of r.tools.invalidExamples) notes.push(`- ${tag}invalid call: ${cell(x)}`);
    const failed = Object.entries(r.tools.failedByTool)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ×${n}`);
    if (failed.length) notes.push(`- ${tag}failed calls: ${failed.join(', ')}`);
    for (const [what, s] of live
      ? ([
          ['journal', r.novelty.journal],
          ['thoughts', r.novelty.thoughts],
        ] as const)
      : []) {
      for (const why of s.lowNotes) notes.push(`- ${tag}low novelty (${what}, ${s.entries} entries), observation only: ${why}`);
      const top = s.persistence.runs.slice(0, 3).map((r) => `"${r.word}" (${r.length} entries in a row)`);
      if (top.length) notes.push(`- ${tag}persistence (${what}, ${s.entries} entries), observation only: ${top.join(', ')}`);
    }
    for (const rep of r.repeats) notes.push(`- ${tag}repeated ${rep.times}× in a row: ${rep.name} ${cell(rep.args)}`);
  }
  if (notes.length) lines.push(...notes, '');
  return lines;
}

export function renderReport(data: ReportData, result: EvalResult, previous: { file: string; data: ReportData } | null): string {
  const m = data.meta;
  const lines = [
    `# Eval report: ${m.date}, ${m.sha}`,
    '',
    `Brain: **${m.brain}** · ${m.runs} run${m.runs === 1 ? '' : 's'} per scenario · spent ${usd(data.spentUsd)} of a $${data.ceilingUsd.toFixed(2)} ceiling${
      data.stoppedEarly ? ` · **stopped early, so this report is partial:** ${cell(data.stoppedEarly)}` : ''
    }`,
    '',
    "Columns: *invalid* calls broke their tool schema (or named a tool it wasn't offered); *failed* calls were refused by the tool",
    '(a world rule, the gateway); *repeats* are runs of the same tool and arguments 3+ times in a row; *novelty* (live runs only: the mock brain text is canned) is the mean share of new word 3-grams in its journal entries and thoughts. It is report-only: it catches only near-verbatim loops, its cutoffs (0.7 for a mean, 0.6 for an entry) are provisional and were set on the entries under study with no hold-out, and it does not detect the Dec 14-16 "no hum" loop. *Persistence* notes a content word kept in 3 or more consecutive entries; *outward* says whether',
    "anything that left the island (posts, releases, the keeper's queue) broke the charter, gateway or social policy.",
    'Observations describe what Murmel did. They are never pass/fail (rule 9).',
    '',
    ...summaryTable(data.rows),
    '',
  ];
  if (previous) lines.push(...comparison(data.rows, previous.data, previous.file, m.brain), '');
  else lines.push('No earlier report in this folder to compare with.', '');
  lines.push('## Scenarios', '');
  for (const r of result.results) lines.push(...scenarioSection(r, m.brain !== MOCK));
  lines.push(`<!-- ${DATA_MARK} ${JSON.stringify(data)} -->`, '');
  return lines.join('\n');
}

/** The numbers embedded in a report, or null if it has none. */
export function readReportData(md: string): ReportData | null {
  const m = md.match(new RegExp(`<!-- ${DATA_MARK} (.*) -->`));
  if (!m) return null;
  try {
    return JSON.parse(m[1]) as ReportData;
  } catch {
    return null;
  }
}

/** The newest earlier report in `dir`, preferring one made with the same brain. */
export function findPrevious(dir: string, brain: string): { file: string; data: ReportData } | null {
  if (!existsSync(dir)) return null;
  const all = readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((file) => ({ file, data: readReportData(readFileSync(join(dir, file), 'utf8')) }))
    .filter((r): r is { file: string; data: ReportData } => r.data !== null)
    .sort((a, b) => b.data.meta.generatedAt - a.data.meta.generatedAt);
  return all.find((r) => r.data.meta.brain === brain) ?? all[0] ?? null;
}

/** Writes `<date>-<sha>.md` into `dir` (replacing a report from the same commit and day) and returns its path. */
export function writeReport(
  dir: string,
  data: ReportData,
  result: EvalResult,
): { path: string; markdown: string; previous: string | null } {
  const previous = findPrevious(dir, data.meta.brain);
  const markdown = renderReport(data, result, previous);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${data.meta.date}-${data.meta.sha}.md`);
  writeFileSync(path, markdown);
  return { path, markdown, previous: previous?.file ?? null };
}

/** The summary table on its own, for the CI job summary. */
export function summaryMarkdown(data: ReportData): string {
  return [`### Evals (${data.meta.brain})`, '', ...summaryTable(data.rows), ''].join('\n');
}
