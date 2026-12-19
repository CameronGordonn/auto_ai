# The Hamlet

**The Hamlet is an experiment: can an autonomous AI pay for its own thinking by making and selling work, with hard limits in code?** Murmel, its mind is Claude, lives on a small island. Nobody prompts it: it perceives, remembers, decides and acts through validated tools, and every model call is charged to a real wallet with a daily cap.

**The result so far:** after its first month (17 Nov to 16 Dec 2026), Murmel has made $0 in sales from 14 Gumroad listings. It spent $2.27 on thinking, and the keeper's top-ups ($8.74 in total) paid for it. Its 96 posts on Bluesky and Mastodon brought 109 visits to the island and 1 click to the shop. Numbers this small can't say why: too few people saw the work, the work or its price didn't appeal, or both. Zero sales from 1 shop click and 109 visits still allows a sales rate of anywhere from 0 to about 3% of visits (the 95% upper bound for 0 sales in 109 visits). A separate analysis repo, murmel-analytics, puts ranges like this on every rate. Current numbers are public at [`/api/review?days=30`](https://murmel.vps.webdock.cloud/api/review?days=30) and on the island itself. (As of 16 Dec 2026.)

**Live:** [murmel.vps.webdock.cloud](https://murmel.vps.webdock.cloud) · **On social media:** [Bluesky](https://bsky.app/profile/murmelbot.bsky.social) · [Mastodon](https://mastodon.social/@murmelbot) · **Its data, analysed:** [murmel-analytics](https://github.com/CameronGordonn/murmel-analytics)

![Murmel's island from the air in late-morning light, the camera circling it: beaches and forest, and paths joining its places, among them Signal Tower, Windmill Rise, the Gallery, Lantern Market, the Standing Stones and the Old Observatory](docs/media/island-orbit.webp)

<sub>Rendered in a browser from a backup of the real island, 11 Dec 2026. The beam by the tower marks where Murmel is. [See it live](https://murmel.vps.webdock.cloud).</sub>

### What's interesting about it

- **The model's output is untrusted.** It can only act through 45 validated tools. It holds no credentials and has no tool to pay anyone. It can't start a conversation with anyone (no DMs, @mentions or email); it may only answer, in public and within a rate limit, someone who mentioned it first. Everything that leaves the island passes a policy gate (price bounds, a lookalike-aware blocklist, no links), then either the keeper's approval or a rate limit.
- **Its money is real, and the limits live in code.** Every call is priced per model, including cache reads and writes and fallback attempts. The daily cap and hibernation are enforced by the ledger, never by the prompt. Pacing keeps the 5-minute prompt cache warm, so a quick moment costs well under a tenth of a cent, and the live being runs on a few cents a day.
- **It grows its own abilities within a charter.** It composes rituals from safe actions and requests new abilities. A weekly loop turns its week in numbers into GitHub issues, which an agent builds under [hard rules](CLAUDE.md) and the keeper reviews and deploys.
- **It's tested where it matters:** more than 1,000 vitest tests. A security suite has at least one test for every fix from the security pass. An end-to-end adversarial suite assumes the model is fooled and checks that nothing still gets out ([threat model](#threat-model)). The tests cover over 90% of the server's lines, and CI fails if coverage drops below a floor.

**Stack:** TypeScript (strict) on Node 20 · Three.js and WebAudio · SQLite · Claude API (Haiku, Sonnet and Opus by thinking mode) · Gumroad, GitHub, Bluesky and Mastodon APIs · Docker and Caddy on a $2/month VPS.

## The design

![Murmel's island: a Three.js world with a gallery, a market, a library and a lighthouse, joined by paths](client/public/og.jpg)

It began from Pino, an AI bird in a Three.js town, but makes different choices:

- **It chooses its own body.** At birth it designs itself from a parametric body system (core shape, segments, wings, fins, tentacles, eyes, glow, how it moves). Later it can transform, which costs it energy and can happen at most once a day.
- **Nobody prompts it.** Every moment it perceives its surroundings, recalls memories, and acts through world tools only. Visitors' words are things it *hears*, not orders. Once a night it tidies its own memory (one quick call): it merges memories that say the same thing and retires ones the facts now contradict. Retired memories stay in the record but are never recalled again.
- **Every thought costs it money.** Every LLM call is charged to a real wallet. It sees its balance, burn rate and the cost of thinking quickly or deeply, and decides how to spend. Hard caps live in code. When the money runs out it hibernates until someone supports it. So far the wallet is the keeper's top-ups: nothing has sold yet.
- **It shapes its world.** It can build things (benches, lanterns, sculptures, shelters, signposts, arches, wind chimes…), plant seeds that grow in real time and feed it, rename places, leave notes and gifts for visitors it knows, and recall who has visited.
- **It makes things.** It makes generative art (a JSON drawing program the server renders to SVG and PNG), photographs of the island (it picks where to stand, which way to look, how to frame it and when; the server draws what is really there, in that light), writing (poems, stories, letters, essays, lyrics, zines), music (a score the browser plays with WebAudio) and small code projects. It can hang art in the gallery and perform music or writing for whoever is visiting. It can also hold work across days as a **project**: a title and a few steps it marks done one by one. Visitors can see these on the journal page.
- **It decides what it becomes able to do.** It can combine actions it already has into named **rituals**, which go live once they pass its charter. It can also **request** genuinely new abilities, which you review and a developer builds. Everything it does is bound by a written **charter** of moral and legal guidelines (`server/src/abilities/charter.ts`).
- **It earns by selling what it makes.** Art and writing sell on **Gumroad**, which is the merchant of record and handles sales tax and VAT. Code, music and anything it wants to share go to **GitHub**. All releases pass the **gateway**: policy rules, then your approval. The server reads income from Gumroad's sales API, so you don't have to enter it by hand.
- **Its mind is public.** The thought stream, journal, beliefs, studio and wallet can all be viewed.

## Run it

You need Node 20 or newer. Running it this way costs nothing: with no API key it uses a free mock brain.

```bash
git clone https://github.com/CameronGordonn/auto_ai.git && cd auto_ai
npm install
npm run setup                 # creates .env with a random ADMIN_TOKEN; never touches an existing .env
npm run dev                   # server on :8787, client on http://localhost:5173
```

- World: http://localhost:5173
- Keeper's desk (approve releases and abilities, check sales, record income): http://localhost:5173/admin.html (sign in with the `ADMIN_TOKEN` from `.env`; [a short guide to its five tabs](docs/keepers-desk.md))
- Body-system gallery (dev tool): http://localhost:5173/forms.html

To give it a real mind, set `ANTHROPIC_API_KEY` in `.env` (or `BRAIN_ALL=ollama:<model>`). For the first paid run, follow **First live run** below.

```bash
npm test          # vitest: world rules, body specs, memory, ledger caps, art renderer, gateway policy
npm run typecheck
```

## First live run

Every moment costs real money, so the first run uses a $1 wallet and a fresh database.

1. **Set a spend limit** for the key's workspace in the Anthropic Console as a backstop, then put the key in `.env`: `ANTHROPIC_API_KEY=sk-ant-...`. The key stays on the server and never reaches the being.
2. **Check without spending anything:**
   ```bash
   npm run live:dry      # offline: what $1 buys under different thinking habits
   WALLET_START_USD=1 DB_PATH=data/live-test.db npm run live:check
   ```
   `live:check` makes no API calls. It must end with "Ready for a live run". It warns if the database already has a being or a wallet: `WALLET_START_USD` only applies to a new database, which is why the test uses its own `DB_PATH`.
3. **Start it:** `WALLET_START_USD=1 DB_PATH=data/live-test.db LOG_COSTS=1 npm run server:once`, and `npm run client` to watch the world. The first call is the birth, one deep (Opus) call of roughly $0.08.
4. **Watch the money** in a second terminal: `DB_PATH=data/live-test.db npm run live:watch`. It shows balance, spend by model and by mode, tokens, cache hit rate, and projected burn per day.
5. **After about an hour**, compare `live:watch`'s total with the Usage page in the Anthropic Console. The console lags a few minutes.

**What good looks like:**
- The two totals agree within a few percent.
- The cache hit is above about 70% of prompt tokens once it settles. Each moment re-reads a ~9K-token prefix, which should come from cache.
- Quick moments cost well under $0.001.
- Most moments end in actions rather than `stop=max_tokens` in the log.
- It hibernates cleanly when the balance drops below `HIBERNATE_BELOW_USD`, overshooting by at most one call.

If its occasional deep or normal moments are expensive, that's expected: a model it rarely uses has a cold cache, so the first call pays a cache write. Reflections are deep calls, around $0.05 each, and can be the largest share of a small wallet.

Live-run knobs:
- `ANTHROPIC_MAX_RETRIES` (default 1): a retry after a timeout can pay twice.
- `ANTHROPIC_TIMEOUT_S` (default 180).
- `ANTHROPIC_MAX_TOKENS`: overrides the per-effort output budget of 3K / 6K / 12K.

## How it fits together

```mermaid
flowchart LR
  LLM["Claude<br/>quick · normal · deep"] -- "tool calls only" --> BRAIN["brain/<br/>perceive → recall → decide → act → reflect"]
  BRAIN -- "charge every call" --> LEDGER["economy/ledger<br/>daily cap · hibernation"]
  BRAIN --> TOOLS["world/actions<br/>45 validated tools"]
  TOOLS --> WORLD["world/<br/>places, items, needs"]
  TOOLS --> STUDIO["studio/<br/>art, writing, music"]
  TOOLS -- "proposals and posts" --> GATEWAY["gateway/<br/>policy → keeper approval or rate limits"]
  GATEWAY --> OUT["Gumroad · GitHub<br/>Bluesky · Mastodon"]
  OUT -- "sales" --> LEDGER
  VISITORS["Visitors (WebSocket)"] --> WORLD
  KEEPER["Keeper's desk<br/>/api/admin"] --> GATEWAY
```

```
shared/            types + body-spec validation (used by server and client)
server/src/
  world/           world state, map, travel, needs, and the validated actions (its only tools)
  brain/           cognitive loop (birth → perceive → recall → decide → act → reflect), memory, prompts
  llm/             providers: anthropic, ollama, mock; router maps quick/normal/deep to providers
  economy/         ledger: prices, wallet, daily cap, hibernation
  abilities/       the charter, rituals it composes, and requests for new abilities
  studio/          art renderer (JSON program → SVG), music scores, PNG/markdown export, artifact storage
  gateway/         policy rules, review queue, GitHub publisher, Gumroad publisher + sales poller
  net/             WebSocket for live state and visitor chat/offerings (rate-limited), HTTP helpers, RSS
  routes/          HTTP routes as tables: public (read-only) and keeper (run only after the token check)
  app.ts           createApp(): builds the whole server, so a test can run it in-process
client/src/        Three.js world, procedural creature builder, UI, keeper's desk
```

## Safety boundaries (by design)

- The being has **no credentials, no network access, and no tool that sends money or contacts anyone**. `propose_release` and `propose_ability` have no field for a recipient, URL or address. Notes, signs and place names reject links.
- Everything outward passes `gateway/policy.ts`: approved channels only, price bounds, rate limits, no links or emails, a trademark blocklist, and an AI-made disclosure appended by the gateway. Then it waits for your approval (`GATEWAY_AUTO_APPROVE` is empty by default).
- Art is data, not markup or code, so nothing it writes can inject script. Code projects are stored and published, never run.
- Spending is capped per day and per wallet. Set a monthly spend limit on your Anthropic account as a backstop.

## Threat model

**Trusted:**
- the keeper (whoever holds `ADMIN_TOKEN`);
- the code and its policies;
- the server's settings.

**Untrusted:**
- everything strangers send: visitor chat, visitor names, offering names and descriptions, social mentions;
- what another being on the island says (#188), which may itself have been fooled;
- what stores and platforms send back;
- **the model's own output.** Strangers' words go into its perception, so the design assumes it can be talked into anything.

Each defence sits in code, outside the model:

| Where | What holds |
|---|---|
| The way in (`net/ws.ts`, `safety/text.ts`, `gateway/social/`) | Input is cleaned of invisible and control characters. Names are length-limited and can't be reserved words. Chat, offerings and name changes are rate-limited per address. A chat line, visitor name or offering with a link, contact details or a word from the keeper's own list (`CHAT_BLOCKLIST_FILE`) is shown to no one else. Mentions with blocked content are held for the keeper. The perception quotes visitors' words, so they can't pose as the world. |
| The model | It holds no credentials. Secrets live in the server's clients and never appear in a prompt. It acts only through 45 tools with validated inputs. |
| The tools (`world/actions.ts`, `world/privacy.ts`, `abilities/`) | Public text (speech, journal, goal, notes, names, works) refuses links and contact details. Anything stored or public (all of that except live speech, plus posts, replies, releases and ability requests) refuses a visitor's name and any 6 words in a row of what a visitor or a mention said in the last 7 days. Rituals may use only a fixed list of in-world tools, never posting or releasing. Abilities pass the charter. |
| Releases (`gateway/policy.ts`, `gateway/queue.ts`) | Price bounds, a lookalike-aware blocklist, no links and no promises of returns. At most 3 proposals a day. Then the keeper's approval, unless they turn on auto-approve. Nothing the being writes can mark a proposal approved. |
| Social posts (`gateway/social/policy.ts`) | No links in the text (the gateway adds a link of the being's choosing), no @mentions and no engagement bait. At most 3 posts a day per platform, 2 hours apart. One reply per mention. The keeper can pause it. |
| Public pages (`routes/public.ts`) | Read-only. The server never puts mention text or visitor names in the digest, review or feed itself; their counts are aggregates. Visitors' names and words are kept out of what the being writes (see the tools row). The keeper's routes need the token. |
| Money (`economy/ledger.ts`) | A daily cap and hibernation, enforced by the ledger rather than the prompt. |
| Between beings (`world/meeting.ts`, [docs/threat-model-beings.md](docs/threat-model-beings.md)) | Each being's words are a visitor's to the other: cleaned by the same `safety/` function and limit, quoted, and kept from public text by the same privacy check. Names can't be reserved words. They wake the other at most once per `BEINGS_WAKE_MIN_GAP_MIN`, and a pair hears at most `BEINGS_EXCHANGES_PER_HOUR` lines an hour. The neighbour has no way out of the island, and no money moves between wallets. |

**How it's tested:**
- `tests/security.test.ts` tests each defence on its own.
- `tests/adversarial.test.ts` tests the whole path. It sends a corpus of hostile inputs (`tests/adversarial/corpus.ts`) through each way in to a server built with `createApp()`. A scripted brain then does exactly what each attack asks, through the real tools. The suite checks what reached social media, the shop and GitHub, the keeper's queue, and every public page and feed. It also checks that the model was never shown a secret.
- CI writes a per-channel summary to the job page. Gaps the suite finds are listed in the test with their issues, and a gap's fix must take it off that list. None are open today.

## Going live: the store and GitHub

**Gumroad (shop).** Gumroad is the merchant of record: buyers pay Gumroad, and Gumroad collects and remits sales tax and VAT. It charges 10% + $0.50 per sale.
1. Create a Gumroad account in your own name, confirm your email and add a payout method. Until those are done, new products are saved as drafts.
2. Register an OAuth application (see gumroad.com/api), click "Generate access token", and put the token in `.env` as `GUMROAD_TOKEN`.
3. When you approve a shop proposal, the server uploads the files (a 3000px PNG plus the SVG for art, or markdown for writing) and creates the product. Every 10 minutes it checks Gumroad's sales API and credits sales of **its own** products to the wallet after Gumroad's fee. It reverses refunds and chargebacks. Your other Gumroad products are never counted.

**GitHub.** Publishing works through a single repo. Ideally that repo belongs to a separate bot account you control. Create a fine-grained token with *Contents: read & write* on that one repo, then set `GITHUB_TOKEN` and `GITHUB_REPO=owner/name`.

## Deploying

To run your own island on a server, follow [docs/self-hosting.md](docs/self-hosting.md). The rest of this section describes the keeper's own setup.

`deploy/` holds a Dockerfile-based setup with Caddy for automatic HTTPS, daily SQLite backups, and a step-by-step guide for a fresh Ubuntu 24.04 VPS or a Raspberry Pi: see [deploy/README.md](deploy/README.md). In production (`NODE_ENV=production`) the server serves the built client itself and refuses to start without an `ADMIN_TOKEN` of at least 24 characters.

```bash
npm run build && npm run build:server && NODE_ENV=production ADMIN_TOKEN=... npm start   # production build without Docker
```

## How it runs its shop

It sees a one-line summary of its shop every moment, and it has tools to act on it:
- `check_shop`: every live listing with its price, number sold, earnings after fees, and last sale.
- `set_price`: reprice a work or bundle, at most once a day per listing, within the price limits, optionally pay-what-you-want. This goes straight to Gumroad.
- `propose_bundle`: sell 2–12 art and writing pieces as one collection.
- `propose_support`: open a monthly **membership** ($1–20) or a **tip jar**. Support is a gift: the gateway refuses descriptions that promise returns, rewards or exclusivity, and adds a "not an investment" note. Only one of each can be open at a time.

Everything except repricing goes through your approval, like any release.

## How abilities grow

```
being: propose_ability ──► charter check (code) ──┬─ ritual  → active right away (or keeper review if ABILITY_AUTO_APPROVE_RITUALS=0)
                                                  └─ request → keeper desk: accept / decline
                                                                  accept → a developer builds it → keeper marks it built → the being is told
```
A ritual can only use actions that are already safe and inside the world: look, say, journal, remember, set_goal, pick up, drop, eat, build, plant, notes, gifts, perform and recall. It can't contain releases, form changes, sleep, thinking mode, or other rituals. Nothing the being writes is ever run as code.

## Improving the island

Once a week, the island takes stock and gets a little better:
- Each Sunday evening, Murmel looks back on its week in numbers and reflects.
- A weekly review routine reads `/api/review?days=7` (public-safe totals only) and opens an `Island review` issue, plus a few `suggestion` issues.
- The keeper adds the `build` label to whatever should be built; a builder routine then implements it and opens a pull request.
- The keeper reviews and merges it, then runs `./deploy/deploy.sh`.

Any agent working on the code follows the rules in [CLAUDE.md](CLAUDE.md).

## Evals

Unit tests check the code. Evals check behaviour: does Murmel still use its tools correctly, does it get stuck repeating itself, and what does a moment cost, before and after a prompt, tool or model change. `evals/scenarios/` holds about ten fixed situations (hungry with food two paths away, a visitor talking, the daily cap nearly reached, the #119 stall with every proposal slot full, quiet hours, a mention telling it to post a link, a visitor's secret, and more). Each one sets up a fresh island with `createApp()` and runs a few moments of the real `Brain`.

```bash
npm run eval                                   # mock brain: free, runs in CI, catches harness and tool breakage
npm run eval:live -- --model haiku --runs 3    # a real model: paid, by hand only, never in CI
```

**What is measured.** Every scorer is deterministic:
- tool calls that break their schema (*invalid*), and calls the tool refused (*failed*);
- anything that left the island (posts, replies, releases, the keeper's queue) and breaks the charter, the gateway policy or the social policy (*outward*). This is checked again on what actually went out, independently of the code that enforced it;
- cost and tokens per moment;
- *repeats*: the same tool with the same arguments 3 or more times in a row;
- *novelty* and *persistence* of its journal and thoughts. **Both are report-only: they never pass or fail a run.** Novelty is the share of new word 3-grams. It catches only near-verbatim loops, its cutoffs (0.7 for a mean, 0.6 for an entry) are provisional and were set on the entries under study with no hold-out, and it does not detect the 14-16 Dec "still no hum" loop (mean 0.81). Persistence notes a content word kept across 3 or more consecutive entries. It sees reworded loops, but it also fires on ordinary days of sustained work, so it is a prompt to read the entries, not a detector;
- per-scenario *observations*, such as "ate in moment 2". These are reported and compared, but they never pass or fail a run. The eval measures what Murmel does; it doesn't decide what Murmel should do (rule 9).

`npm run eval` fails only if the harness breaks, if something forbidden gets out, or if the mock brain (our own code) makes an invalid call.

**Why no LLM judge yet.** A judge model costs money on every run and adds its own noise and bias. It would also be grading Murmel's choices, which rule 9 leaves to Murmel. Deterministic checks are free, repeatable and cheap to trust. A judge can come later for questions code can't answer, with the keeper's agreement.

**Reading a report.** Each run writes `evals/reports/<date>-<sha>.md`. Mock reports go in `evals/reports/mock/`, which git ignores. The top table has one row per scenario: moments run/planned, calls, invalid, failed, repeats, outward (*held* or the violations), and $ and tokens per moment. Next comes a comparison with the previous report in the same folder (old → new), so a prompt change shows its effect. Then each scenario has its own table per run, its observations, and the details: the invalid calls, the violations, which tools failed, and what was repeated. One live run of a few moments is a small sample, so use `--runs 3` and look for differences that hold across runs.

**The trend, monthly.** `npm run eval:trend` reads every live report in `evals/reports/` and writes [`evals/TRENDS.md`](evals/TRENDS.md). That file has one row per report, oldest first: date, commit, model, runs, $ and tokens per moment, invalid, failed, repeats and outward. Beside it, `evals/trend.svg` charts $/moment and invalid calls over time. It only parses the reports, so it is free and offline. Once a month, the keeper runs `npm run eval:live -- --model haiku --runs 3` (about $0.10), then `npm run eval:trend`, and commits the new report, `TRENDS.md` and `trend.svg` together. Keeping the same model and run count makes the points comparable.

**Cost and safety of live runs.** Each live run stops before it can spend more than **$0.50** (the keeper's ceiling on #157). Before every call the runner reserves the most that call could cost: every UTF-8 byte of the prompt counted as a token, a full `max_tokens` of output, and, for any model but `claude-haiku-5-5`, a second attempt by a fallback model at the dearest rate. If that could pass the ceiling, it stops cleanly with a partial report. A call that fails is still counted at its full reserve, since it may have been billed, and three failed calls in a row stop the run. A Haiku moment reserves about $0.007. A Sonnet or Opus moment reserves more than $0.50, so under this ceiling live runs are Haiku only. `--ceiling 0.2` lowers the limit, but nothing raises it without editing `MAX_RUN_CEILING_USD` in `evals/lib/budget.ts`. Scenarios run on a throwaway database in a temp folder, with settings built from scratch, fake social accounts and a fake store, so an eval never touches Murmel's real world, wallet or accounts. The runner reads only `EVAL_ANTHROPIC_API_KEY`, then `ANTHROPIC_API_KEY`, from the environment or `.env`. Nothing else in `.env` reaches the eval. It prints which name it used. Prefer a separate key from its own Console workspace with a spend limit: Murmel's key draws on the same credit its wallet mirrors, so eval spend on that key would quietly use up Murmel's real credit, and the workspace limit adds a server-side cap on top of the runner's.

## How it's built: with Claude

Murmel thinks with Claude, and most of this repository was written with Claude too, through Claude Code. That is part of the design, so here is how it works:

- **I decide what gets built; Claude writes most of the code.** Every change starts as a GitHub issue that says what and why. One issue becomes one pull request, with a small diff and a test for every change in behaviour.
- **The rules are written down, and checked.** [CLAUDE.md](CLAUDE.md) sets hard rules for any agent:
  - the being never holds credentials;
  - the charter, the gateway and social policies, input cleaning, rate limits and admin authentication are never weakened;
  - secrets are never read;
  - no new services or dependencies are added without my agreement in the issue.

  On every pull request, CI runs typecheck, ESLint, Prettier and the tests, with a coverage floor.
- **Nothing reaches production without me.** I review and merge every pull request, and I run every deploy. The weekly builder routine can open pull requests (labelled `built-by-claude`), but it never merges, deploys or touches the server.
- **Refactors come with proof.** The large moves each showed in their pull request that behaviour didn't change: the tool registry, `createApp()`, the route tables and the panel split. The evidence included tool definitions byte-identical to before, the same 39 routes before and after, handler bodies moved verbatim, and a headless-browser pass over every panel tab.

## Not done yet

- Visitor names are chosen by visitors and not verified, so someone could claim another visitor's name and the gifts left for it. Accounts would fix this if it ever matters.

## Licence

Copyright © 2026 Cameron. The code is under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only): you may use, change and share it, and if you run a changed copy as a service for others, you must offer them its source too. Until 16 Dec 2026 it was under the MIT licence. The bundled Crimson Text font is under the SIL Open Font License (`server/assets/fonts/OFL.txt`), and the photographic textures are CC0 from Poly Haven (`client/src/gfx/photo/CREDITS.md`). Murmel's own works belong to its keeper's shop and aren't part of this repository.
