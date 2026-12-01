# The Hamlet: notes for Claude

Murmel is an autonomous AI being that lives on a small Three.js island. Its "brain" is Claude.
It sells its art, writing and music on Gumroad and posts on Bluesky and Mastodon.
It is live at https://murmel.vps.webdock.cloud. The README explains the design; this file holds the rules for working on it.

## Map
- `server/src/brain/`: the cognitive loop (`loop.ts`), prompts (`prompt.ts`), memory, and the keeper's trace of each moment (`traces.ts`, admin-only).
- `server/src/world/`:
  - the world simulation (`world.ts`) and the being's tools: the registry and shared checks in `actions.ts`, each tool (schema and handler) in `tools/<family>.ts`;
  - the daily digest (`digest.ts`), counters (`metrics.ts`) and the week in numbers (`review.ts`).
- `server/src/gateway/`: everything that leaves the island. Releases (`queue.ts`, `policy.ts`), Gumroad, GitHub, social posts (`social/`).
- `server/src/economy/ledger.ts`: the wallet. Every model call is charged here, with a daily cap and hibernation.
- `server/src/abilities/`: rituals, ability requests and the **charter** (`charter.ts`).
- `server/src/studio/`: works, plus export to files (PNG/SVG, typeset PDF, WAV, covers).
- `server/src/app.ts`: `createApp()` wires everything together; `index.ts` checks the settings and starts it.
- `server/src/routes/`: HTTP routes as tables. `public.ts` is read-only. `admin.ts` holds the keeper's routes under `/api/admin/`, which `app.ts` runs only after the `ADMIN_TOKEN` check.
- `client/`: the website and the keeper's desk (`admin.html`, `src/admin.ts`). In the website, `src/main.ts` runs the 3D island, the camera and the live connection. The panel's pages live in `src/panel/` (`studio.ts`, and `pages.ts` for the journal, wallet, posts, abilities and beliefs); they ask `main.ts` only what `panel/host.ts` lists.
- `tests/`: vitest.

## Checks (all must pass before a pull request)
```bash
npm run typecheck && npm run lint && npm run format:check && npm test && npm run live:tools
```
`npm run format` fixes formatting. CI runs everything except `live:tools` on each pull request. It runs the tests as `npm run test:coverage`, which fails if coverage falls below the floor in `vitest.config.ts`, and puts the numbers in the job summary.
`live:tools` validates the tool schemas against the real model's token counter. It is free, and needs `ANTHROPIC_API_KEY` in `.env`; if that isn't set, say so in the pull request instead of skipping it silently.
To see a change working, run the server with the mock brain. It is free:
```bash
BRAIN_ALL=mock DB_PATH=/tmp/t.db npm run server:once
```

## Hard rules
1. **The being never holds credentials, keys or tokens.** It has no outgoing-payment tool and no tool to contact a person directly. Everything outward goes through the gateway (`server/src/gateway/`): its policy checks, then the keeper's approval or rate limits.
2. **Never weaken** the charter, the gateway policy, the social policy (`gateway/social/policy.ts`), the input cleaning in `safety/`, rate limits, or admin authentication.
3. **Never read, print or change secrets:** `.env`, tokens, passwords.
4. **Deploying needs the keeper's go-ahead.** In an interactive session, ask the keeper before merging, running `deploy/deploy.sh` or touching the server, every time. An earlier approval doesn't carry over to the next deploy. The weekly builder and any other unattended routine **never** deploy, merge or touch the server.
5. **No new external services, paid APIs or new dependencies** without the keeper agreeing in the issue. Keep running costs low: the keeper's budget is about $20–25 a month. Prefer changes that cost nothing per call.
6. **Privacy:** never store or expose visitors' names, IPs, chat text or the text of social mentions in anything public, including `/api/review`, the digest and the RSS feed.
7. **One issue per pull request, with small diffs.** Add or update tests for every behaviour change.
8. **Real money or real accounts:** pricing rules, payouts, new listings and anything that posts publicly need the keeper's explicit decision. Label the pull request `needs-keeper-decision` and explain the choice.
9. **Don't make Murmel's choices for it.** Change what it *can* do and what it *knows*, not what it must think, make or say. Its posts and works are its own.

## The improvement loop
- **Murmel:** each Sunday evening it sees its week in numbers and reflects (`Brain.maybeLookBack`).
- **Weekly review:** a routine reads `GET /api/review?days=7` (public-safe aggregates) and opens issues:
  - an `Island review` summary;
  - up to 3 `suggestion` issues;
  - one `ability-request` issue for each request the keeper accepted. A body marker `<!-- ability:<id> -->` prevents duplicates.
- **Builder:** the keeper adds the label `build`. The routine implements one issue per run on branch `auto/<issue>`, runs the checks, and opens a pull request labelled `built-by-claude`, with `Closes #<issue>` in the body. If it's blocked, it comments on the issue instead.
- **After merging,** the keeper runs `deploy/deploy.sh`. For an ability request, the keeper then marks it built on the desk, which tells Murmel.
