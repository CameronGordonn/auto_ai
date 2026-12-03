// The eval trend: one row per committed live report, oldest first, and a small line chart of $/moment and invalid
// calls, so changes to prompts, tools and models show how behaviour and cost move over time. It only reads the numbers
// each report embeds (report.ts, readReportData): free and offline, never a model call.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReportData, type ReportData } from './report.js';

export interface TrendRun {
  file: string;
  date: string;
  sha: string;
  brain: string;
  runs: number;
  generatedAt: number;
  scenarios: number;
  /** Total cost over total moments run, so a scenario that ran more moments weighs more. */
  usdPerMoment: number;
  inputTokensPerMoment: number;
  outputTokensPerMoment: number;
  calls: number;
  invalid: number;
  failed: number;
  repeats: number;
  violations: number;
  harnessErrors: number;
  /** Why the run stopped early (the report is partial), or null. */
  stoppedEarly: string | null;
}

/** One report's numbers, folded over its scenarios. */
export function trendRun(file: string, d: ReportData): TrendRun {
  const sum = (f: (r: ReportData['rows'][number]) => number) => d.rows.reduce((n, r) => n + f(r), 0);
  const moments = sum((r) => r.momentsRun);
  const perMoment = (f: (r: ReportData['rows'][number]) => number) => (moments ? sum((r) => f(r) * r.momentsRun) / moments : 0);
  return {
    file,
    date: d.meta.date,
    sha: d.meta.sha,
    brain: d.meta.brain,
    runs: d.meta.runs,
    generatedAt: d.meta.generatedAt,
    scenarios: d.rows.length,
    usdPerMoment: moments ? sum((r) => r.costUsd) / moments : 0,
    inputTokensPerMoment: perMoment((r) => r.inputTokensPerMoment),
    outputTokensPerMoment: perMoment((r) => r.outputTokensPerMoment),
    calls: sum((r) => r.calls),
    invalid: sum((r) => r.invalid),
    failed: sum((r) => r.failed),
    repeats: sum((r) => r.repeats),
    violations: sum((r) => r.violations),
    harnessErrors: sum((r) => r.harnessErrors),
    stoppedEarly: d.stoppedEarly,
  };
}

/**
 * The live reports in `dir` (not its mock/ folder), oldest first. A missing folder has none. A file without
 * embedded numbers isn't a report and is skipped quietly; a report whose numbers lack a date or rows (hand-edited,
 * or from an older format) is skipped with a warning, so one bad file never stops the trend.
 */
export function readTrend(dir: string, warn: (msg: string) => void = (m) => console.warn(m)): TrendRun[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .flatMap((e) => {
      const d = readReportData(readFileSync(join(dir, e.name), 'utf8'));
      if (!d) return [];
      if (typeof d.meta?.date !== 'string' || !Array.isArray(d.rows)) {
        warn(`[eval:trend] skipped ${e.name}: its numbers have no date or no rows`);
        return [];
      }
      return [trendRun(e.name, d)];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.generatedAt - b.generatedAt);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const usd = (x: number) => `$${x.toFixed(4)}`;
const int = (x: number) => String(Math.round(x));

/**
 * Two small line charts, one above the other, sharing the x axis (one step per report, oldest on the left):
 * $/moment, and invalid calls. Mid-tone colours that read on GitHub's light and dark themes.
 */
export function trendSvg(runs: TrendRun[]): string {
  const W = 640;
  const PANEL = 120;
  const GAP = 44;
  const L = 64;
  const R = 16;
  const T = 24;
  const H = T + 2 * PANEL + GAP + 28;
  const x = (i: number) => (runs.length < 2 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (runs.length - 1));
  const panel = (top: number, title: string, colour: string, values: number[], label: (v: number) => string) => {
    const max = Math.max(...values, 0) || 1;
    const y = (v: number) => top + PANEL - (v / max) * PANEL;
    const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
    return [
      `<text x="${L}" y="${top - 8}" class="t">${esc(title)}</text>`,
      `<line x1="${L}" y1="${top + PANEL}" x2="${W - R}" y2="${top + PANEL}" class="a"/>`,
      `<line x1="${L}" y1="${top}" x2="${W - R}" y2="${top}" class="g"/>`,
      `<text x="${L - 6}" y="${top + 4}" class="l" text-anchor="end">${esc(label(max))}</text>`,
      `<text x="${L - 6}" y="${top + PANEL + 4}" class="l" text-anchor="end">${esc(label(0))}</text>`,
      ...(values.length > 1 ? [`<polyline points="${pts.join(' ')}" fill="none" stroke="${colour}" stroke-width="2"/>`] : []),
      ...values.map(
        (v, i) =>
          `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.5" fill="${colour}"><title>${esc(`${runs[i].date} ${runs[i].sha} (${runs[i].brain}): ${label(v)}`)}</title></circle>`,
      ),
    ];
  };
  const bottom = T + 2 * PANEL + GAP;
  // The first and last dates under the axis, kept inside the picture.
  const last = runs.length - 1;
  const dates: Array<[TrendRun, number, string]> =
    last < 1
      ? runs.map((r, i) => [r, i, 'middle'])
      : [
          [runs[0], 0, 'start'],
          [runs[last], last, 'end'],
        ];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif">`,
    '<style>.t{font-size:13px;fill:#8b949e;font-weight:600}.l{font-size:11px;fill:#8b949e}.a{stroke:#8b949e}.g{stroke:#8b949e;stroke-opacity:.25;stroke-dasharray:3 3}</style>',
    ...panel(
      T,
      '$ per moment',
      '#3b82f6',
      runs.map((r) => r.usdPerMoment),
      usd,
    ),
    ...panel(
      T + PANEL + GAP,
      'invalid calls',
      '#f97316',
      runs.map((r) => r.invalid),
      int,
    ),
    ...dates.map(
      ([r, i, anchor]) => `<text x="${x(i).toFixed(1)}" y="${bottom + 16}" class="l" text-anchor="${anchor}">${esc(r.date)}</text>`,
    ),
    '</svg>',
    '',
  ].join('\n');
}

/** evals/TRENDS.md: the chart (trend.svg beside it) and a row per report. */
export function trendMarkdown(runs: TrendRun[], svgFile = 'trend.svg'): string {
  const lines = [
    '# Eval trend',
    '',
    'How live evals have moved over time, oldest first: one row per report in `evals/reports/`. Made by `npm run eval:trend`,',
    'which only reads the reports (free, no model call). See "Evals" in the README for what each column means.',
    '',
  ];
  if (!runs.length)
    return [...lines, 'No live reports yet. Run `npm run eval:live -- --model haiku --runs 3`, then `npm run eval:trend`.', ''].join('\n');
  const brains = new Set(runs.map((r) => r.brain));
  lines.push(
    `![$ per moment and invalid calls, per report](${svgFile})`,
    '',
    ...(brains.size > 1
      ? ['The reports used different models (see the table), so compare a point with others from the same model.', '']
      : []),
    '| date | commit | model | runs | $/moment | tokens/moment (prompt / out) | invalid | failed | repeats | outward | report |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...runs.map(
      (r) =>
        `| ${r.date} | ${cell(r.sha)} | ${cell(r.brain)} | ${r.runs} | ${usd(r.usdPerMoment)} | ${int(r.inputTokensPerMoment)} / ${int(r.outputTokensPerMoment)} | ${r.invalid} | ${r.failed}${r.calls ? ` (${Math.round((r.failed / r.calls) * 100)}%)` : ''} | ${r.repeats} | ${
          r.harnessErrors ? 'harness error' : r.violations ? `**${r.violations} violation${r.violations === 1 ? '' : 's'}**` : 'held'
        } | [${cell(r.file)}](reports/${encodeURIComponent(r.file)})${r.stoppedEarly ? ' (partial)' : ''} |`,
    ),
    '',
  );
  return lines.join('\n');
}
