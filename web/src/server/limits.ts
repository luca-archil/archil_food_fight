/**
 * Limits (spec §12): per-user and global daily runs, counted from one small file per run on the registry disk
 * (`usage/<YYYY-MM-DD>/<login>/<run>.json`) — counting is a listObjects, so concurrent starts never lose a count and
 * the numbers survive restarts and deploys. Plus a per-IP rate limit for public POST endpoints (in memory: fine for
 * one server; swap for a shared store when there are several).
 */
import { putJson } from "../../../src/lib/archil.js";
import { getUser, hasArchil, putUser, registryDisk, showsName } from "../../../src/registry/registry.js";

export const USER_DAILY = Number(process.env.SFF_USER_DAILY_RUNS ?? "3");
export const GLOBAL_DAILY = Number(process.env.SFF_DAILY_RUN_CAP ?? "10");
/** extra runs per day for people who say they have an Archil account (honor system) */
export const ARCHIL_BONUS = Number(process.env.SFF_ARCHIL_BONUS_RUNS ?? process.env.SFF_CONNECTED_BONUS_RUNS ?? "5");

const today = () => new Date().toISOString().slice(0, 10);
const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60);

export type Usage = { user: number; total: number; user_cap: number; global_cap: number; base_cap: number; bonus: number; archil: boolean; show_name: boolean };

export async function usageToday(login: string): Promise<Usage> {
  const reg = await registryDisk();
  const [listing, u] = await Promise.all([reg.listObjects(`usage/${today()}/`, { recursive: true }), getUser(login).catch(() => null)]);
  const keys = listing.objects.map((o) => o.key).filter((k) => k.endsWith(".json"));
  const archil = hasArchil(u);
  return {
    user: keys.filter((k) => k.startsWith(`usage/${today()}/${safe(login)}/`)).length,
    total: keys.length,
    user_cap: USER_DAILY + (archil ? ARCHIL_BONUS : 0),
    global_cap: GLOBAL_DAILY,
    base_cap: USER_DAILY,
    bonus: ARCHIL_BONUS,
    archil,
    show_name: showsName(u),
  };
}

/** Why this user can't start another run today, or null if they can. */
export async function overLimit(login: string): Promise<string | null> {
  const u = await usageToday(login);
  if (u.total >= u.global_cap) return "Today's fights are used up — explore past fights or come back tomorrow.";
  if (u.user >= u.user_cap)
    return u.archil
      ? `You've used your ${u.user_cap} runs for today — come back tomorrow, or explore past fights.`
      : `You've used your ${u.user_cap} runs for today. Have an Archil account? Tick the box for +${u.bonus} a day.`;
  return null;
}

export async function recordUsage(login: string, entry: { kind: "fight" | "fork"; id: string; disk?: string; detail?: string }) {
  const reg = await registryDisk();
  await putJson(reg, `usage/${today()}/${safe(login)}/${safe(entry.id)}.json`, { login, ...entry, at: new Date().toISOString() });
}

export async function usageList(day = today()) {
  const reg = await registryDisk();
  const objs = (await reg.listObjects(`usage/${day}/`, { recursive: true })).objects.filter((o) => o.key.endsWith(".json"));
  return Promise.all(objs.map(async (o) => JSON.parse(new TextDecoder().decode(await reg.getObject(o.key))) as { login: string; kind: string; id: string; disk?: string; detail?: string; at: string }));
}

// ---- per-IP rate limit (token bucket) ----
const buckets = new Map<string, { tokens: number; at: number }>();
/** `perMinute` requests per minute per key (IP + route). Returns false when the caller should get a 429. */
export function rateLimit(key: string, perMinute = 6): boolean {
  const now = Date.now();
  const b = buckets.get(key) ?? { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60_000) * perMinute);
  b.at = now;
  if (b.tokens < 1) return (buckets.set(key, b), false);
  b.tokens -= 1;
  buckets.set(key, b);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.at > 600_000) buckets.delete(k);
  return true;
}

export const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "local";

// ---- people + activation funnel (admin) ----
export type Person = { login: string; provider: string; first_seen: string; last_seen: string; sign_ins: number; archil_user_at?: string; show_name?: boolean; connected_at?: string };

/** One file per person on the registry disk (users/<login>.json), updated on every sign-in. */
export async function recordSignIn(login: string, provider: string) {
  const now = new Date().toISOString();
  const prev = await getUser(login);
  await putUser({ ...(prev ?? {}), login, provider, first_seen: prev?.first_seen ?? now, last_seen: now, sign_ins: (prev?.sign_ins ?? 0) + 1 });
}

async function readAll<T>(prefix: string): Promise<T[]> {
  const reg = await registryDisk();
  const objs = (await reg.listObjects(prefix, { recursive: true })).objects.filter((o) => o.key.endsWith(".json"));
  return Promise.all(objs.map(async (o) => JSON.parse(new TextDecoder().decode(await reg.getObject(o.key))) as T));
}

/** Signed in → started a fight or what-if → said they have an Archil account → opted into public credit. */
export async function funnel() {
  const [people, runs] = await Promise.all([readAll<Person>("users/"), readAll<{ login: string; kind: string; at: string }>("usage/")]);
  const byPerson = new Map<string, { person?: Person; fights: number; whatifs: number }>();
  const row = (login: string) => {
    let r = byPerson.get(login);
    if (!r) byPerson.set(login, (r = { fights: 0, whatifs: 0 }));
    return r;
  };
  for (const p of people) row(p.login).person = p;
  for (const u of runs) u.kind === "fork" ? row(u.login).whatifs++ : row(u.login).fights++;
  const rows = [...byPerson.entries()].map(([login, r]) => ({ login, ...r, archil: hasArchil(r.person), show_name: showsName(r.person) }));
  return {
    steps: [
      { label: "Signed in", n: rows.filter((r) => r.person).length },
      { label: "Started a fight or what-if", n: rows.filter((r) => r.fights + r.whatifs > 0).length },
      { label: "Say they have an Archil account", n: rows.filter((r) => r.archil).length },
      { label: "Show their name on their fights", n: rows.filter((r) => r.show_name).length },
    ],
    rows: rows.sort((x, y) => (y.person?.last_seen ?? "").localeCompare(x.person?.last_seen ?? "")),
  };
}
