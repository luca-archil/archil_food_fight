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
  return (registry ??= archil().disks.get(id));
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

// ---- people (users/<login>.json): sign-ins + whether they've connected their own Archil disk ----
export type UserRecord = {
  login: string;
  provider: string;
  first_seen: string;
  last_seen: string;
  sign_ins: number;
  /** set when the person first sent a fight to their own Archil disk: unlocks bonus runs + public attribution */
  connected_at?: string;
  connected_disks?: string[];
};

export const userKey = (login: string) => `users/${login.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60)}.json`;

export async function getUser(login: string): Promise<UserRecord | null> {
  return getJson<UserRecord>(await registryDisk(), userKey(login));
}

export async function putUser(u: UserRecord) {
  await putJson(await registryDisk(), userKey(u.login), u);
}

/** Called after a successful delivery: the person has a working Archil account. */
export async function markConnected(login: string, disk: string) {
  const now = new Date().toISOString();
  const u = (await getUser(login)) ?? { login, provider: login.startsWith("dev-") ? "dev" : "github", first_seen: now, last_seen: now, sign_ins: 0 };
  await putUser({ ...u, connected_at: u.connected_at ?? now, connected_disks: [...new Set([...(u.connected_disks ?? []), disk])] });
}
