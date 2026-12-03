# Eval trend

How live evals have moved over time, oldest first: one row per report in `evals/reports/`. Made by `npm run eval:trend`,
which only reads the reports (free, no model call). See "Evals" in the README for what each column means.

No live reports yet. Run `npm run eval:live -- --model haiku --runs 3`, then `npm run eval:trend`.
