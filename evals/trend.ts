// npm run eval:trend: reads the committed live reports in evals/reports/ and writes evals/TRENDS.md and
// evals/trend.svg. Free and offline: it parses reports only, and never calls a model. See "Evals" in the README.
import { writeFileSync } from 'node:fs';
import { readTrend, trendMarkdown, trendSvg } from './lib/trend.js';

const runs = readTrend('evals/reports');
writeFileSync('evals/TRENDS.md', trendMarkdown(runs));
if (runs.length) writeFileSync('evals/trend.svg', trendSvg(runs));
console.log(
  `[eval:trend] ${runs.length} live report${runs.length === 1 ? '' : 's'} → evals/TRENDS.md${runs.length ? ' and evals/trend.svg' : ''}`,
);
