// npx tsx scripts/recall-trial-calendar.ts <start YYYY-MM-DD> <days> <seed>
// Prints a recall trial's calendar (#367): the mode of each day, so the keeper can publish it before the trial starts. The
// same three values in RECALL_TRIAL (<start>:<days>:<seed>) make the server follow exactly this table.
import { MAX_RUN, longestRun, trialCalendar, trialProblem } from '../server/src/brain/recall-trial.js';

const args = process.argv.slice(2);
const [start, days, seed] = args;
const problem = args.length === 3 ? trialProblem(`${start}:${days}:${seed}`) : 'usage';
if (problem) {
  console.error('usage: tsx scripts/recall-trial-calendar.ts <start YYYY-MM-DD> <days (even)> <seed>');
  if (problem !== 'usage') console.error(problem);
  process.exit(1);
}

const cal = trialCalendar(start, Number(days), Number(seed));
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
console.log(`Recall trial: RECALL_TRIAL=${start}:${days}:${seed}\n`);
console.log('day  date        weekday  mode');
cal.forEach((d, i) => console.log(`${String(i + 1).padStart(3)}  ${d.day}  ${weekday(d.day).padEnd(7)}  ${d.mode}`));
const penalty = cal.filter((d) => d.mode === 'penalty').length;
console.log(
  `\n${penalty} penalty days, ${cal.length - penalty} today days; longest run ${longestRun(cal.map((d) => d.mode))} (limit ${MAX_RUN}).`,
);
