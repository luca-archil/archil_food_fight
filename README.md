# SF Food Fights

AI agents settle head-to-head San Francisco restaurant fights — *La Taqueria vs El Farolito*, *Yank Sing vs Kokkari
for a 30-person company dinner* — and the verdict plays out as a 3D boxing match.

Two research teams build a cited case for each restaurant from public sources, each side's lead writes an opening
case and a rebuttal, and a locked-down judge scores every round. The app (never the judge) computes the winner from
those scores, weighted for the fight's question, so you can re-weight a fight instantly without re-running anything.

Every fight, every restaurant's research and the index that ties them together live on
[Archil](https://archil.com) disks.

## How a fight works

1. **Plan** — a planner checks both places are open, writes 1–2 questions about the fight's focus ("best Mission
   burrito", "host a 30-person dinner", or just "Overall"), and sets how much each criterion counts for that focus.
2. **Research** — every restaurant has a standard profile (one question per criterion: food quality, cooking style,
   value, experience, consistency, convenience). It's researched once on the restaurant's own disk and reused by every
   later fight while it's fresh (30 days). New restaurants and the focus questions are researched live.
   Agents may only cite pages they actually fetched; every quote is checked against the saved page and uncited or
   misquoted claims are thrown out. Review platforms (Yelp, Google Maps reviews, Beli, Tripadvisor) are blocked.
3. **Argue** — each side's lead writes a case, reads the other side's, and fires back.
4. **Judge** — a judge with no web access scores each criterion from what's on the disk, calls fouls (outdated,
   unsupported or unverifiable claims) and picks each side's best punch. The app turns the scores into a decision.
5. **What if…?** — fork any finished fight from its research or rebuttal checkpoint with one change ("budget is $20
   per person"). The fork runs on an Archil branch of the fight's disk, so the original stays untouched, and the
   page shows whether the verdict held or flipped.
6. **Watch** — the site replays it: each corner says its best claim, the round winner lands the punch, the referee
   (the judge) calls the round, and the loser hits the canvas.

## How it uses Archil

| Archil feature | Where |
|---|---|
| One disk per fight | Plan, research, cases, rebuttals, verdict and event log; frozen once judged |
| One disk per restaurant | Its research library; each refresh is a new `profiles/<rev>/` folder |
| A registry disk | One small JSON per fight and per restaurant — the app's index |
| Conditional mounts | Every agent mounts the fight disk from its own sandbox at the same time |
| `archil checkout` / `checkin` | Task claiming (a lost race costs a few ms), each agent's evidence folder, each lead's case file |
| Subdirectory mounts | Profile researchers mount only `profiles/<rev>/` of a restaurant disk |
| Checkpoints | After `planned`, `research_done`, `rebuttals_done`, `verdict` |
| Branches | "What if…?" forks: a writable branch from a checkpoint; agents mount it with a per-fork token that's revoked before they start |
| S3 API | The orchestrator and the website read and write disks without a sandbox |
| Sandboxes | One per agent, forked from a template with Claude Code installed; egress firewall + brokered API key |

### Measured (aws-us-west-2)

| | |
|---|---|
| Checkout / checkin (in-guest, median) | ~6–7 ms / ~4–11 ms |
| Checkpoint | 12–29 ms |
| Branch from a checkpoint / per-fork token / revoke | ~50 ms / ~40 ms / ~45 ms |
| What-if fork | re-judge ~$0.14 · re-argue + re-judge ~$0.45 |
| Sandbox from template, disk mounted | ~4 s |
| Full fight, both restaurants new | ~4 min, ~$1.70 (≈99% of it LLM; sandboxes ~$0.01–0.04) |
| Fight with both profiles reused | estimated ~$0.85 |

## Repo layout

```
src/run/                  the orchestrators (a fight, a what-if), shared by the CLI and the site
scripts/matchup.ts        CLI: npm run matchup -- --a "…" --b "…" --category "…"  (npm run fork for a what-if)
src/                      agents, Archil helpers, registry, profiles, validation, verdict math
sandbox/bin/              runs inside agent sandboxes: task/agent wrappers (all locking + syncing), sff-fetch
prompts/                  every agent prompt, as editable markdown
data/                     rubric, standard profile questions
web/                      Next.js site: home, live fight view, 3D fight (React Three Fiber), scorecard, evidence
tools/glb/                asset pipeline: Mixamo FBX → one compressed GLB with named animation clips
```

## Running it

Requires Node 24, an Archil account (API key; custom network policies need a paid plan) and an Anthropic API key.

```bash
cp .env.example .env            # ARCHIL_API_KEY, ARCHIL_REGION, ANTHROPIC_API_KEY
npm install
npm run registry -- --init      # creates the registry disk; put the id in .env as SFF_REGISTRY_DISK

# a fight from the CLI (--firewall --broker: egress policy + brokered key, paid plans)
npm run matchup -- --a "La Taqueria" --b "El Farolito" --category "Mission burrito" --firewall --broker

# the site
cd web && npm install && npm run dev    # http://localhost:3100
```

Starting fights from the website is off unless `SFF_RUNS_ENABLED=1` (it's the kill switch; there's also a daily cap,
`SFF_DAILY_RUN_CAP`). Re-weight an existing fight for its focus with `npm run reweigh -- --disk dsk-…`.

## Deploying (Vercel)

The site runs each fight inside the request that started it (Next.js `after()`), so a run needs a long function
timeout: the routes that start runs set `maxDuration = 800` (Vercel Pro). A fight takes 4–6 minutes, a what-if ~2.

- Root Directory: `web`. `web/vercel.json` also installs the repo root's dependencies (the shared `src/` needs them).
- Environment variables:
  - `ARCHIL_API_KEY`, `ARCHIL_REGION`, `ANTHROPIC_API_KEY`, `SFF_REGISTRY_DISK`
  - `SFF_SESSION_SECRET` (e.g. `openssl rand -hex 32`), `SFF_SITE_URL` (the public URL, for the sign-in redirect)
  - `SFF_GITHUB_CLIENT_ID`, `SFF_GITHUB_CLIENT_SECRET` (a GitHub OAuth app; callback `<SFF_SITE_URL>/api/auth/callback/github`)
  - `SFF_ADMINS` (GitHub logins, comma-separated: they see `/admin`)
  - `SFF_RUNS_ENABLED=1` to allow new runs; optional `SFF_USER_DAILY_RUNS`, `SFF_DAILY_RUN_CAP`, `SFF_ARCHIL_BONUS_RUNS`,
    `SFF_RUN_FLAGS` (default `--firewall --broker`)
- Run logs are in the host's function logs. Everything else (fights, usage, correction requests) lives on Archil disks.

## Fair play

Both places must be in the city of San Francisco: the site looks each one up (Claude with web search) before a
fight is created, and the planner checks again. Verdicts are the agents' read of public, cited sources — a fun argument, not objective truth. Claims are about food
and places, never about people; no health or safety allegations. Only short quotes and links are shown publicly. Every
fight page has a "request a correction" form for owners.

The 3D boxer uses a [Mixamo](https://www.mixamo.com) character and animations.
