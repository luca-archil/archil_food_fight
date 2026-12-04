/**
 * The registry disk (`sff-registry`): the app's index, on Archil like everything else. One small JSON file per
 * fight and per restaurant, so concurrent writers never touch the same file (no read-modify-write races):
 *
 *   fights/<matchup-id>.json       → { id, disk, a, b, category, created_at, featured? }
 *   restaurants/<slug>.json        → { slug, name, disk, profile?: { rev, status, updated_at, questions_version, … } }
 *
 * Read and written through the S3 API (no sandbox). An org can hold many unrelated disks, so nothing lists disks.
 * The disk id comes from SFF_REGISTRY_DISK; `ensureRegistry()` creates the disk once and prints the id to save.
 */
import type { Disk } from "disk";
import { archil, getJson, putJson } from "../lib/archil.js";
import type { PlaceCheck } from "../lib/sf-check.js";

export type FightEntry = {
  id: string; disk: string; a: string; b: string; category: string; created_at: string; featured?: boolean;
  /** filled in by the orchestrator when a run ends (resumes add up) */
  created_by?: string; cost_usd?: number; runs?: number; last_outcome?: string;
};

export type ProfileInfo = {
  rev: string; // profiles/<rev>/ on the restaurant disk, e.g. 20261201
  status: "researching" | "done";
  questions_version: number;
  started_at: string;
  updated_at?: string; // when research finished
  tasks?: number;
  run_id?: string;
};

export type RestaurantEntry = { slug: string; name: string; disk: string; created_at: string; profile?: ProfileInfo };

let registry: Promise<Disk> | undefined;

export function registryDisk(): Promise<Disk> {
  const id = process.env.SFF_REGISTRY_DISK;
  if (!id) throw new Error("SFF_REGISTRY_DISK is not set (run: npm run registry -- --init)");
  // Don't keep a failed lookup: one API hiccup would otherwise break every later request on this server.
  return (registry ??= archil().disks.get(id).catch((e) => {
    registry = undefined;
    throw e;
  }));
}

/** Create the registry disk (once). Returns its id; put it in .env as SFF_REGISTRY_DISK. */
export async function ensureRegistry(): Promise<string> {
  if (process.env.SFF_REGISTRY_DISK) return process.env.SFF_REGISTRY_DISK;
  const { disk } = await archil().disks.create({ name: "sff-registry" });
  await putJson(disk, "README.json", { what: "SF Food Fights registry: fights/<id>.json and restaurants/<slug>.json", created_at: new Date().toISOString() });
  return disk.id;
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

// ---- fights ----
export async function putFight(e: FightEntry) {
  await putJson(await registryDisk(), `fights/${e.id}.json`, e);
}

export async function listFights(): Promise<FightEntry[]> {
  const reg = await registryDisk();
  const keys = (await reg.listObjects("fights/", { recursive: true })).objects.map((o) => o.key).filter((k) => k.endsWith(".json"));
  const all = await Promise.all(keys.map((k) => getJson<FightEntry>(reg, k)));
  return all.filter((x): x is FightEntry => !!x).sort((x, y) => y.created_at.localeCompare(x.created_at));
}

// ---- restaurants ----
export async function getRestaurant(slug: string): Promise<RestaurantEntry | null> {
  return getJson<RestaurantEntry>(await registryDisk(), `restaurants/${slug}.json`);
}

export async function putRestaurant(e: RestaurantEntry) {
  await putJson(await registryDisk(), `restaurants/${e.slug}.json`, e);
}

export async function listRestaurants(): Promise<RestaurantEntry[]> {
  const reg = await registryDisk();
  const keys = (await reg.listObjects("restaurants/", { recursive: true })).objects.map((o) => o.key).filter((k) => k.endsWith(".json"));
  return (await Promise.all(keys.map((k) => getJson<RestaurantEntry>(reg, k)))).filter((x): x is RestaurantEntry => !!x);
}

// ---- people (users/<login>.json): sign-ins + their two opt-ins (has an Archil account, show my name) ----
export type UserRecord = {
  login: string;
  provider: string;
  first_seen: string;
  last_seen: string;
  sign_ins: number;
  /** self-declared "I have an Archil account" (honor system): unlocks bonus runs. Unset when they untick it. */
  archil_user_at?: string;
  /** opt-in: show their GitHub name ("Run by @login") on the fights and what-ifs they run */
  show_name?: boolean;
  /** older records: sent a fight to their own Archil disk (counts as both opt-ins until they change a setting) */
  connected_at?: string;
  connected_disks?: string[];
};

/** Bonus runs: self-declared Archil account, or an older record that delivered a fight to its own disk. */
export const hasArchil = (u: UserRecord | null | undefined) => !!(u?.archil_user_at || u?.connected_at);
/** Public credit: explicit opt-in; older connected records keep the credit they had until they change it. */
export const showsName = (u: UserRecord | null | undefined) => u?.show_name ?? !!u?.connected_at;

/** Update the two opt-ins for a signed-in person (creates the record if their sign-in wasn't recorded). */
export async function setPerks(login: string, perks: { archil?: boolean; show_name?: boolean }) {
  const now = new Date().toISOString();
  const u = (await getUser(login)) ?? { login, provider: login.startsWith("dev-") ? "dev" : "github", first_seen: now, last_seen: now, sign_ins: 0 };
  const next: UserRecord = { ...u };
  if (perks.archil !== undefined) {
    // Unticking also clears an older "connected" flag, so the setting always does what it says.
    if (perks.archil) next.archil_user_at = u.archil_user_at ?? now;
    else delete next.archil_user_at, delete next.connected_at;
  }
  if (perks.show_name !== undefined) next.show_name = perks.show_name;
  await putUser(next);
  return next;
}

export const userKey = (login: string) => `users/${login.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60)}.json`;

export async function getUser(login: string): Promise<UserRecord | null> {
  return getJson<UserRecord>(await registryDisk(), userKey(login));
}

export async function putUser(u: UserRecord) {
  await putJson(await registryDisk(), userKey(u.login), u);
}

// ---- correction requests ("Owner? Request a correction") ----
export type CorrectionRequest = { at: string; disk: string; name: string; contact: string; message: string };

export async function addCorrection(c: CorrectionRequest) {
  const key = `corrections/${c.at.replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}.json`;
  await putJson(await registryDisk(), key, c);
}

export async function listCorrections(): Promise<CorrectionRequest[]> {
  const reg = await registryDisk();
  const keys = (await reg.listObjects("corrections/", { recursive: true })).objects.map((o) => o.key).filter((k) => k.endsWith(".json"));
  const all = await Promise.all(keys.map((k) => getJson<CorrectionRequest>(reg, k)));
  return all.filter((x): x is CorrectionRequest => !!x).sort((x, y) => y.at.localeCompare(x.at));
}

// ---- "is it in San Francisco?" answers (src/lib/sf-check.ts), cached per typed name ----
export type CachedPlace = PlaceCheck & { checked_at: string };
const placeKey = (name: string) => `places/${slugify(name) || "x"}.json`;
/** Places in SF are re-checked after 30 days (they can close); a "no" after a day (typos get fixed, places open). */
export async function getCachedPlace(name: string): Promise<CachedPlace | null> {
  const p = await getJson<CachedPlace>(await registryDisk(), placeKey(name));
  if (!p) return null;
  const maxAge = (p.status === "in_sf" ? 30 : 1) * 86_400_000;
  return Date.now() - Date.parse(p.checked_at) < maxAge ? p : null;
}
export async function putCachedPlace(p: PlaceCheck) {
  await putJson(await registryDisk(), placeKey(p.query), { ...p, checked_at: new Date().toISOString() });
}

