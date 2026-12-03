/**
 * Sign-in (spec §12, M7): browsing is anonymous; starting a fight or a what-if needs a signed-in user.
 *
 * Sessions are a small signed cookie (HMAC-SHA256 with SFF_SESSION_SECRET), holding the GitHub login, name and
 * avatar, with an expiry — no session store. Providers:
 *  - GitHub OAuth (SFF_GITHUB_CLIENT_ID / SFF_GITHUB_CLIENT_SECRET; callback /api/auth/callback/github)
 *  - a local dev sign-in, only when NODE_ENV !== "production" and SFF_DEV_LOGIN=1, so the whole flow can be tested
 *    without registering an OAuth app.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cookies } from "next/headers";

export type User = { login: string; name?: string; avatar?: string; provider: "github" | "dev" };

export const SESSION_COOKIE = "sff_session";
const MAX_AGE_S = 14 * 24 * 3600;

let secret: Promise<Buffer> | undefined;
/** SFF_SESSION_SECRET in production; locally a random secret is created once in .data/ so sessions survive restarts. */
function getSecret(): Promise<Buffer> {
  return (secret ??= (async () => {
    if (process.env.SFF_SESSION_SECRET) return Buffer.from(process.env.SFF_SESSION_SECRET);
    if (process.env.NODE_ENV === "production") throw new Error("SFF_SESSION_SECRET is required in production");
    const file = path.join(process.cwd(), ".data/session-secret");
    try {
      return Buffer.from((await readFile(file, "utf8")).trim());
    } catch {
      const s = randomBytes(32).toString("hex");
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, s, { mode: 0o600 });
      return Buffer.from(s);
    }
  })());
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");
async function sign(payload: string) {
  return createHmac("sha256", await getSecret()).update(payload).digest("base64url");
}

export async function makeSession(u: User): Promise<string> {
  const body = b64(JSON.stringify({ ...u, exp: Math.floor(Date.now() / 1000) + MAX_AGE_S }));
  return `${body}.${await sign(body)}`;
}

export async function readSession(value: string | undefined): Promise<User | null> {
  if (!value) return null;
  const [body, sig] = value.split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(await sign(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const u = JSON.parse(Buffer.from(body, "base64url").toString()) as User & { exp: number };
    if (u.exp < Date.now() / 1000) return null;
    return { login: u.login, name: u.name, avatar: u.avatar, provider: u.provider };
  } catch {
    return null;
  }
}

/** The signed-in user for this request (server components and route handlers). */
export async function currentUser(): Promise<User | null> {
  return readSession((await cookies()).get(SESSION_COOKIE)?.value);
}

export const sessionCookie = (value: string) => ({
  name: SESSION_COOKIE,
  value,
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: MAX_AGE_S,
});

export const githubConfigured = () => !!(process.env.SFF_GITHUB_CLIENT_ID && process.env.SFF_GITHUB_CLIENT_SECRET);
export const devLoginAllowed = () => process.env.NODE_ENV !== "production" && process.env.SFF_DEV_LOGIN === "1";

export function isAdmin(u: User | null) {
  if (!u) return false;
  if (u.provider === "dev") return devLoginAllowed();
  return (process.env.SFF_ADMINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).includes(u.login.toLowerCase());
}

/**
 * The site's public origin for OAuth callbacks and redirects. Behind a host's proxy the request URL can carry an
 * internal address (http://localhost:3000), so production uses SFF_SITE_URL.
 */
export function siteOrigin(req: Request): string {
  const env = process.env.SFF_SITE_URL?.trim().replace(/\/+$/, "");
  return env ? new URL(env).origin : new URL(req.url).origin;
}

/** Only allow same-site relative redirects after sign-in. */
export function safeNext(next: string | null | undefined) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}
