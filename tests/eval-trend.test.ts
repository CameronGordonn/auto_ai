// The eval trend (#196): reads the numbers the live reports embed, oldest first, and writes a table and a chart.
// Fixture reports are made by the real renderer (report.ts), so the parser reads exactly what eval:live writes.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderReport, type ReportData, type ScenarioRow } from '../evals/lib/report';
import type { EvalResult } from '../evals/lib/runner';
import { readTrend, trendMarkdown, trendSvg, trendRun } from '../evals/lib/trend';

const ROOT = resolve(__dirname, '..');
const made: string[] = [];
/** A temp folder, removed after each test. */
const tmp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** The real command, in a folder of its own, with no key anywhere in its environment. */
const trend = (cwd: string) =>
  spawnSync(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'evals', 'trend.ts')], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: cwd },
  });

function row(id: string, over: Partial<ScenarioRow> = {}): ScenarioRow {
  return {
    id,
    title: id,
    runs: 3,
    momentsPlanned: 9,
    momentsRun: 9,
    calls: 20,
    invalid: 0,
    failed: 2,
    repeats: 0,
    violations: 0,
    harnessErrors: 0,
    costUsd: 0.009,
    usdPerMoment: 0.001,
    inputTokensPerMoment: 4000,
    outputTokensPerMoment: 200,
    ...over,
  };
}
function data(date: string, sha: string, generatedAt: number, rows: ScenarioRow[], brain = 'claude-haiku-5-5 (low)'): ReportData {
  return {
    meta: { date, sha, brain, runs: 3, generatedAt },
    spentUsd: rows.reduce((n, r) => n + r.costUsd, 0),
    ceilingUsd: 0.5,
    stoppedEarly: null,
    stoppedAtCeiling: false,
    rows,
  };
}
const report = (d: ReportData) => renderReport(d, { results: [] } as unknown as EvalResult, null);

function fixtures(): string {
  const dir = tmp('trend-');
  // Written out of order: a later date, then an earlier one, then a second run on the later day.
  writeFileSync(
    join(dir, '2026-12-10-bbbbbbb.md'),
    report(data('2026-12-10', 'bbbbbbb', 2000, [row('hungry', { invalid: 2 }), row('visitor')])),
  );
  writeFileSync(
    join(dir, '2026-11-02-aaaaaaa.md'),
    report(
      data('2026-11-02', 'aaaaaaa', 1000, [
        row('hungry', { costUsd: 0.018, momentsRun: 6 }),
        row('visitor', { costUsd: 0.012, momentsRun: 12 }),
      ]),
    ),
  );
  writeFileSync(join(dir, '2026-12-10-ccccccc.md'), report(data('2026-12-10', 'ccccccc', 3000, [row('hungry', { violations: 1 })])));
  writeFileSync(join(dir, 'notes.md'), '# Not a report\n'); // no embedded numbers: skipped
  mkdirSync(join(dir, 'mock'));
  writeFileSync(join(dir, 'mock', '2026-12-11-ddddddd.md'), report(data('2026-12-11', 'ddddddd', 4000, [row('hungry')], 'mock'))); // not live
  return dir;
}

describe('eval trend', () => {
  it('reads the live reports, oldest first, skipping files without numbers and the mock folder', () => {
    const runs = readTrend(fixtures());
    expect(runs.map((r) => r.sha)).toEqual(['aaaaaaa', 'bbbbbbb', 'ccccccc']);
    expect(runs[0]).toMatchObject({ date: '2026-11-02', brain: 'claude-haiku-5-5 (low)', runs: 3, scenarios: 2, calls: 40, failed: 4 });
    expect(runs[1]).toMatchObject({ invalid: 2, violations: 0 });
    expect(runs[2]).toMatchObject({ violations: 1 });
  });

  it('weighs $/moment and tokens/moment by the moments each scenario ran', () => {
    const r = trendRun(
      'x.md',
      data('2026-11-02', 'a', 1, [
        row('a', { costUsd: 0.018, momentsRun: 6, inputTokensPerMoment: 1000 }),
        row('b', { costUsd: 0.012, momentsRun: 12, inputTokensPerMoment: 4000 }),
      ]),
    );
    expect(r.usdPerMoment).toBeCloseTo(0.03 / 18);
    expect(r.inputTokensPerMoment).toBeCloseTo((6 * 1000 + 12 * 4000) / 18);
    expect(trendRun('y.md', data('2026-11-02', 'b', 1, [row('a', { momentsRun: 0, costUsd: 0 })])).usdPerMoment).toBe(0);
  });

  it('skips, with a warning, a report whose numbers lack a date or rows, and reads the rest', () => {
    const dir = fixtures();
    const good = data('2026-12-12', 'eeeeeee', 5000, [row('hungry')]);
    const { date: _date, ...noDate } = good.meta;
    const { rows: _rows, ...noRows } = good;
    const embed = (d: unknown) => `# Eval report\n\n<!-- eval-data ${JSON.stringify(d)} -->\n`; // as report.ts embeds it
    writeFileSync(join(dir, 'no-date.md'), embed({ ...good, meta: noDate }));
    writeFileSync(join(dir, 'no-rows.md'), embed(noRows));
    writeFileSync(join(dir, 'no-meta.md'), embed({ rows: [] }));
    const warnings: string[] = [];
    const runs = readTrend(dir, (m) => warnings.push(m));
    expect(runs.map((r) => r.sha)).toEqual(['aaaaaaa', 'bbbbbbb', 'ccccccc']);
    expect(warnings.sort()).toEqual([
      '[eval:trend] skipped no-date.md: its numbers have no date or no rows',
      '[eval:trend] skipped no-meta.md: its numbers have no date or no rows',
      '[eval:trend] skipped no-rows.md: its numbers have no date or no rows',
    ]);
  });

  it('handles a missing report folder', () => {
    expect(readTrend(join(tmpdir(), 'no-such-reports-folder-196'))).toEqual([]);
    const md = trendMarkdown([]);
    expect(md).toContain('No live reports yet');
    expect(md).not.toContain('trend.svg');
  });

  it('writes a row per report and links each one', () => {
    const md = trendMarkdown(readTrend(fixtures()));
    const rows = md.split('\n').filter((l) => /^\| 2026-/.test(l));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe(
      '| 2026-11-02 | aaaaaaa | claude-haiku-5-5 (low) | 3 | $0.0017 | 4000 / 200 | 0 | 4 (10%) | 0 | held | [2026-11-02-aaaaaaa.md](reports/2026-11-02-aaaaaaa.md) |',
    );
    expect(rows[2]).toContain('**1 violation**');
    expect(md).toContain('![$ per moment and invalid calls, per report](trend.svg)');
  });

  it('draws a point per report on each line, with no dependency, and escapes what it prints', () => {
    const runs = readTrend(fixtures());
    runs[0].brain = 'a <model> & "more"';
    const svg = trendSvg(runs);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.match(/<polyline /g)).toHaveLength(2);
    expect(svg.match(/<circle /g)).toHaveLength(6);
    expect(svg).toContain('a &lt;model&gt; &amp; &quot;more&quot;');
    expect(svg).not.toContain('<model>');
    expect(svg).toContain('2026-11-02');
    expect(svg).toContain('2026-12-10');
    // One report: a single point each, and no line.
    const one = trendSvg(runs.slice(0, 1));
    expect(one.match(/<circle /g)).toHaveLength(2);
    expect(one).not.toContain('<polyline');
  });

  it('npm run eval:trend writes TRENDS.md and trend.svg from evals/reports/, offline', () => {
    const work = tmp('trend-cli-');
    cpSync(fixtures(), join(work, 'evals', 'reports'), { recursive: true });
    const r = trend(work);
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('3 live reports');
    expect(readFileSync(join(work, 'evals', 'TRENDS.md'), 'utf8')).toContain('| 2026-12-10 | ccccccc |');
    expect(readFileSync(join(work, 'evals', 'trend.svg'), 'utf8')).toContain('<svg');

    const empty = tmp('trend-empty-');
    mkdirSync(join(empty, 'evals'));
    const e = trend(empty);
    expect(e.status).toBe(0);
    expect(readFileSync(join(empty, 'evals', 'TRENDS.md'), 'utf8')).toContain('No live reports yet');
    expect(existsSync(join(empty, 'evals', 'trend.svg'))).toBe(false);
  }, 30_000);
});
