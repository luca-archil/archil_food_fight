/**
 * Limits (spec §12): per-user and global daily runs, counted from one small file per run on the registry disk
 * (`usage/<YYYY-MM-DD>/<login>/<run>.json`) — counting is a listObjects, so concurrent starts never lose a count and
 * the numbers survive restarts and deploys. Plus a per-IP rate limit for public POST endpoints (in memory: fine for
 * one server; swap for a shared store when there are several).
 */
import { putJson } from "../../../src/lib/archil.js";
import { registryDisk } from "../../../src/registry/registry.js";

export const USER_DAILY = Number(process.env.SFF_USER_DAILY_RUNS ?? "3");
export const GLOBAL_DAILY = Number(process.env.SFF_DAILY_RUN_CAP ?? "10");

const today = () => new Date().toISOString().slice(0, 10);
const safe = (s: string) => s.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60);

export type Usage = { user: number; total: number; user_cap: number; global_cap: number };

export async function usageToday(login: string): Promise<Usage> {
  const reg = await registryDisk();
  const keys = (await reg.listObjects(`usage/${today()}/`, { recursive: true })).objects.map((o) => o.key).filter((k) => k.endsWith(".json"));
  return { user: keys.filter((k) => k.startsWith(`usage/${today()}/${safe(login)}/`)).length, total: keys.length, user_cap: USER_DAILY, global_cap: GLOBAL_DAILY };
}

/** Why this user can't start another run today, or null if they can. */
export async function overLimit(login: string): Promise<string | null> {
  const u = await usageToday(login);
  if (u.total >= u.global_cap) return "Today's fights are used up — explore past fights or come back tomorrow.";
  if (u.user >= u.user_cap) return `You've used your ${u.user_cap} fights for today — come back tomorrow, or explore past fights.`;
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
