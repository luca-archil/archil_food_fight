/** GitHub OAuth callback: check state, exchange the code, read the user's public profile, set the session cookie. */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { makeSession, safeNext, sessionCookie, siteOrigin } from "@/server/auth";
import { recordSignIn } from "@/server/limits";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const state = jar.get("sff_oauth_state")?.value;
  const next = safeNext(jar.get("sff_oauth_next")?.value);
  const fail = (why: string) => NextResponse.redirect(new URL(`/?signin_error=${encodeURIComponent(why)}`, siteOrigin(req)));
  if (!state || state !== url.searchParams.get("state")) return fail("state");
  const code = url.searchParams.get("code");
  if (!code) return fail("code");

  const tok = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: process.env.SFF_GITHUB_CLIENT_ID, client_secret: process.env.SFF_GITHUB_CLIENT_SECRET, code, redirect_uri: `${siteOrigin(req)}/api/auth/callback/github` }),
  }).then((r) => r.json() as Promise<{ access_token?: string }>);
  if (!tok.access_token) return fail("token");
  const gh = await fetch("https://api.github.com/user", { headers: { authorization: `Bearer ${tok.access_token}`, accept: "application/vnd.github+json", "user-agent": "sf-food-fights" } }).then(
    (r) => (r.ok ? (r.json() as Promise<{ login: string; name?: string; avatar_url?: string }>) : null),
  );
  if (!gh?.login) return fail("profile");

  await recordSignIn(gh.login, "github").catch(() => {}); // admin funnel; never blocks sign-in
  const res = NextResponse.redirect(new URL(next, siteOrigin(req)));
  res.cookies.set(sessionCookie(await makeSession({ login: gh.login, name: gh.name ?? undefined, avatar: gh.avatar_url, provider: "github" })));
  res.cookies.delete("sff_oauth_state");
  res.cookies.delete("sff_oauth_next");
  return res;
}
