/**
 * Server-side reads of matchup disks (S3 API via the Archil SDK; the disk is the source of truth — spec §3).
 * Disk credentials (ARCHIL_API_KEY) never leave this module; the browser only sees MatchupView JSON.
 */
import { archil, getJson, getText } from "../../../src/lib/archil.js";
import { getUser, listFights, showsName, type FightEntry } from "../../../src/registry/registry.js";
import type { Disk } from "disk";
import { decide } from "../lib/decide";
import type { Claim, Criterion, ForkSummary, MatchupEvent, MatchupStatus, MatchupSummary, MatchupView, Preset, RunBy, Side, Verdict } from "../lib/types";

// The index lives on the registry disk (sff-registry: fights/<id>.json), shared by the CLI and every web server.
export async function readIndex(): Promise<FightEntry[]> {
  return listFights();
}

// ---- which disks the site may touch: only fight disks listed in the registry ----
// The server's API key can read every disk in the org, and every page/API route takes a disk id from the URL. Only
// ids in the registry (fights/*.json, written when a fight's disk is created) are ever read or branched,
// so nothing else in the org is reachable through the site, even with a guessed id.
let known: { at: number; ids: Promise<Set<string>> } | undefined;
const KNOWN_TTL_MS = 30_000;
const KNOWN_MISS_REFRESH_MS = 5_000; // an unknown id refreshes the list at most this often (no hammering by probing)
function knownDisks(force = false): Promise<Set<string>> {
  const age = known ? Date.now() - known.at : Infinity;
  if (!known || age > KNOWN_TTL_MS || (force && age > KNOWN_MISS_REFRESH_MS)) {
    const ids = listFights().then((fs) => new Set(fs.map((f) => f.disk)));
    known = { at: Date.now(), ids };
    ids.catch(() => (known = undefined));
  }
  return known.ids;
}
export class NotAFight extends Error {}
async function assertFightDisk(id: string) {
  if (!/^dsk-[0-9a-f]+$/.test(id)) throw new NotAFight("bad disk id");
  if ((await knownDisks()).has(id) || (await knownDisks(true)).has(id)) return;
  throw new NotAFight("not a fight on this site");
}

// ---- disk reads, cached briefly (live matchups ~1 s, judged ones longer) ----
const disks = new Map<string, Disk>();
/** A fight disk the site may read (registry-listed); throws NotAFight otherwise. */
export async function getDisk(id: string) {
  await assertFightDisk(id);
  let d = disks.get(id);
  if (!d) disks.set(id, (d = await archil().disks.get(id)));
  return d;
}

const cache = new Map<string, { at: number; view: Promise<MatchupView> }>();

export async function getMatchup(diskId: string): Promise<MatchupView> {
  const hit = cache.get(diskId);
  if (hit) {
    const view = await hit.view.catch(() => null);
    // Long cache only once the latest run has finished: verdict.json lands a few seconds before the verdict
    // checkpoint and run_finished, and caching that gap left a page stuck on "Verdict · in progress".
    const ttl = view?.finished ? 60_000 : 1_000; // 1 min: rubric.json can change after a fight (npm run reweigh)
    if (view && Date.now() - hit.at < ttl) return view;
  }
  const view = loadMatchup(diskId);
  cache.set(diskId, { at: Date.now(), view });
  view.catch(() => cache.delete(diskId));
  return view;
}

type RawMatchup = { id: string; category: string; restaurant_a: string; restaurant_b: string; created_at: string; created_by?: string };

/** Public attribution is opt-in ("Show my GitHub name on fights I run"); everyone else stays anonymous. */
async function runBy(login: string | undefined): Promise<RunBy | undefined> {
  if (!login || login === "cli") return undefined;
  const u = await getUser(login).catch(() => null);
  if (!u || !showsName(u)) return undefined;
  const gh = u.provider === "github";
  return { login, provider: u.provider, avatar: gh ? `https://github.com/${encodeURIComponent(login)}.png?size=64` : undefined, profile: gh ? `https://github.com/${encodeURIComponent(login)}` : undefined };
}
type RawRubric = { criteria: Criterion[]; presets: Record<string, Preset> };
type RawClaim = Omit<Claim, "source"> & { validation?: string; task?: string };

async function loadMatchup(diskId: string): Promise<MatchupView> {
  const disk = await getDisk(diskId);
  const [m, rubric, verdict, registry, eventsText, listing] = await Promise.all([
    getJson<RawMatchup>(disk, "matchup.json"),
    getJson<RawRubric>(disk, "rubric.json"),
    getJson<Verdict>(disk, "verdict.json"),
    getJson<{ claims: RawClaim[] }>(disk, "claims/index.json"),
    getText(disk, "log/events.jsonl"),
    disk.listObjects("", { recursive: true }),
  ]);
  if (!m) throw new Error("not a matchup disk");
  const events = (eventsText ?? "")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as MatchupEvent];
      } catch {
        return [];
      }
    })
    .sort((x, y) => x.ts.localeCompare(y.ts));

  const files = listing.objects
    .filter((o) => !o.key.endsWith("/") && !/snapshots\/|^log\/agents\/|^tasks\/locks\/|^forks\//.test(o.key))
    .map((o) => ({ key: o.key, size: o.size }));

  // Claims: while live, read the per-task claim files directly; once compiled, use the registry (has validation).
  let raw: RawClaim[] = registry?.claims ?? [];
  if (!registry) {
    // Live run: read each task's claims file. Claims get their ids when compiled for the judge (<task>-c<n>); give
    // them the same ids now so the page has stable, unique keys while the fight is in progress.
    const files_ = await Promise.all(files.filter((f) => f.key.endsWith(".claims.json")).map((f) => getJson<{ task_id?: string; side?: Side; claims?: RawClaim[] } | RawClaim[]>(disk, f.key).then((x) => ({ key: f.key, x })).catch(() => ({ key: f.key, x: null }))));
    raw = files_.flatMap(({ key, x }) => {
      const list = Array.isArray(x) ? x : (x?.claims ?? []);
      const task = (!Array.isArray(x) && x?.task_id) || key.split("/").pop()!.replace(".claims.json", "");
      const side = ((!Array.isArray(x) && x?.side) || task.slice(0, 1)) as Side;
      return list.map((c, n) => ({ ...c, id: c.id ?? `${task}-c${n + 1}`, side: c.side ?? side }));
    });
  }
  const claims: Claim[] = raw
    .filter((c) => !c.validation || c.validation === "valid")
    .map((c) => ({ id: c.id, side: c.side, criterion: c.criterion, stance: c.stance, jab: c.jab, claim: c.claim, quote: c.quote, url: c.url, source: host(c.url), source_date: c.source_date ?? null }));

  const taskKeys = files.filter((f) => /^tasks\/[ab]-\d+\.json$/.test(f.key));
  const tasks = (await Promise.all(taskKeys.map((f) => getJson<{ id: string; side: Side; criterion: string; question: string }>(disk, f.key)))).flatMap((t) => (t ? [{ id: t.id, side: t.side, criterion: t.criterion, question: t.question }] : []));

  const lastStart = events.findLastIndex((e) => e.type === "run_started");
  const finished = events.slice(lastStart + 1).some((e) => e.type === "run_finished") || silentSince(events, m.created_at);
  // Product decision: one shared card — Balanced — plus each viewer's own Custom weights.
  // Older disks also carry Purist/Late Night/Cheap Eats/Date Night; they aren't shown.
  const all = rubric?.presets ?? {};
  const presets = all.balanced ? { balanced: all.balanced } : Object.fromEntries(Object.entries(all).slice(0, 1));
  const status = deriveStatus(events, verdict, m.created_at);
  const balanced = verdict ? decide(verdict, (presets.balanced ?? Object.values(presets)[0])?.weights ?? {}) : null;
  return {
    disk: diskId,
    id: m.id,
    a: m.restaurant_a,
    b: m.restaurant_b,
    category: m.category,
    created_at: m.created_at,
    status,
    winner: balanced?.winner,
    score: balanced ? { a: balanced.a, b: balanced.b } : undefined,
    criteria: rubric?.criteria ?? [],
    presets,
    verdict,
    claims,
    events,
    files,
    tasks: tasks.sort((x, y) => x.id.localeCompare(y.id)),
    finished,
    forks: await listForks(disk, listing.objects.map((o) => o.key)),
    run_by: await runBy(m.created_by),
    fetched_at: new Date().toISOString(),
  };
}

/**
 * A run whose orchestrator died (server restart, crash) never logs run_finished. Every stage logs well within this
 * (agents time out after ≤ 7 min), so a run that has been silent this long is treated as stopped — the page stops
 * saying "live" and the same fight can be started again. A resume brings it back to life.
 */
const STALE_MS = 30 * 60_000;
const silentSince = (events: MatchupEvent[], fallback: string) => Date.now() - Date.parse(events.at(-1)?.ts ?? fallback) > STALE_MS;

function deriveStatus(events: MatchupEvent[], verdict: Verdict | null, createdAt: string): MatchupStatus {
  if (verdict) return "judged";
  if (silentSince(events, createdAt)) return "failed";
  const has = (t: string) => events.some((e) => e.type === t);
  const last = events.at(-1);
  if (last?.type === "run_finished" || last?.type === "error") return "failed";
  if (has("judge_started")) return "judging";
  if (has("case_written") || has("rebuttal_written")) return "arguing";
  if (has("planned")) return "researching";
  if (has("run_started")) return "planning";
  return "queued";
}

function host(u: string) {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export async function listMatchups(): Promise<MatchupSummary[]> {
  const idx = await readIndex();
  const views = await Promise.all(
    idx.map(async (e) => {
      try {
        const v = await getMatchup(e.disk);
        const { disk, id, a, b, category, created_at, status, winner, score } = v;
        return [{ disk, id, a, b, category, created_at, status, winner, score, featured: e.featured }];
      } catch {
        return [];
      }
    }),
  );
  return views.flat();
}

// ---- forks ("what if…?" runs on an Archil branch; outputs mirrored to forks/<name>/ on the parent disk) ----

async function listForks(disk: Disk, keys: string[]): Promise<ForkSummary[]> {
  const recs = await Promise.all(keys.filter((k) => /^forks\/[^/]+\/fork\.json$/.test(k)).map((k) => getJson<ForkSummary>(disk, k).catch(() => null)));
  return recs.filter((r): r is ForkSummary => !!r).sort((x, y) => y.created_at.localeCompare(x.created_at));
}

const parseEvents = (text: string | null) =>
  (text ?? "")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as MatchupEvent];
      } catch {
        return [];
      }
    })
    .sort((x, y) => x.ts.localeCompare(y.ts));

/**
 * A fork as a MatchupView: the parent's claims and tasks (the branch started from the parent's checkpoint, after
 * research), with the fork's own verdict, cases/rebuttals and event log from forks/<name>/.
 */
export async function getFork(diskId: string, name: string): Promise<MatchupView> {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(name)) throw new Error("bad fork name");
  const parent = await getMatchup(diskId);
  const disk = await getDisk(diskId);
  const base = `forks/${name}`;
  const [rec, verdict, eventsText, listing] = await Promise.all([
    getJson<ForkSummary>(disk, `${base}/fork.json`),
    getJson<Verdict>(disk, `${base}/verdict.json`),
    getText(disk, `${base}/events.jsonl`),
    disk.listObjects(`${base}/`, { recursive: true }),
  ]);
  const fork: ForkSummary = rec ?? { name, parent_disk: diskId, from: "research_done", checkpoint: "", instruction: "", branch: name, status: "starting", created_at: new Date().toISOString() };
  const events = parseEvents(eventsText);
  const stalled = !verdict && fork.status === "running" && silentSince(events, fork.created_at);
  const status: MatchupStatus = verdict ? "judged" : fork.status === "failed" || stalled ? "failed" : events.some((e) => e.type === "judge_started") ? "judging" : events.length ? "arguing" : "queued";
  const balanced = verdict ? decide(verdict, (parent.presets.balanced ?? Object.values(parent.presets)[0])?.weights ?? {}) : null;
  return {
    ...parent,
    status,
    verdict,
    events,
    winner: balanced?.winner,
    score: balanced ? { a: balanced.a, b: balanced.b } : undefined,
    files: listing.objects.filter((o) => !o.key.endsWith("/") && !/\/log\/agents\//.test(o.key)).map((o) => ({ key: o.key.slice(base.length + 1), size: o.size })),
    finished: fork.status === "judged" || fork.status === "failed" || stalled,
    fork,
    run_by: await runBy(fork.forked_by),
    fetched_at: new Date().toISOString(),
  };
}
