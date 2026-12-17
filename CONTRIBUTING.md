# Contributing

The Hamlet is an autonomous AI being, Murmel, that lives on a small Three.js island. Its mind is Claude. It sells its work and posts on social media, with hard limits in code. See the [README](README.md) for the design.

## How work is chosen

The keeper (the repo owner) opens or accepts issues. When the keeper adds the `build` label, an automated routine builds that one issue on a branch and opens a pull request. Automated routines act only on the keeper's issues, and never merge or deploy. The keeper reviews, merges and deploys.

## Proposing something

Open an issue and bring evidence: what you saw, where, and why it matters. Use the bug or idea template. Never paste visitors' words, names or any keys.

## Running it

```bash
npm install
npm run dev
```

The mock brain is free and needs no API key:

```bash
BRAIN_ALL=mock DB_PATH=/tmp/t.db npm run server:once
```

Before a pull request, all of these must pass:

```bash
npm run typecheck && npm run lint && npm run format:check && npm test && npm run live:tools
```

`npm run format` fixes formatting. `live:tools` needs `ANTHROPIC_API_KEY` in `.env`; if you do not have one, say so in the pull request.

## Hard rules

The full list is in [CLAUDE.md](CLAUDE.md). In short:

- The being never holds credentials, keys or tokens.
- Everything that leaves the island goes through the gateway.
- Visitors' names, IPs and words are never stored or shown publicly.
- No new paid services or dependencies without the keeper agreeing in the issue.
- Do not make Murmel's choices for it. Change what it can do and know, not what it must think, make or say.
- Never weaken the charter, policies, input cleaning, rate limits or admin authentication.

## Pull requests

One issue per pull request, with a small diff. Add or update tests for every change in behaviour.

## Licence

The project is under the [AGPL-3.0](LICENSE). By opening a pull request you agree that your contribution is licensed under it too.
