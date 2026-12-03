"use client";
/** Who's signed in (from /api/me) + sign-in buttons. Browsing never needs this; starting fights and what-ifs does. */
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./site.module.css";

type Usage = { user: number; total: number; user_cap: number; global_cap: number; base_cap: number; bonus: number; archil: boolean; show_name: boolean };

export type Me = {
  user: { login: string; name?: string; avatar?: string; provider: "github" | "dev" } | null;
  admin: boolean;
  providers: { github: boolean; dev: boolean };
  runs_enabled: boolean;
  usage: Usage | null;
};

export function useMe() {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    fetch("/api/me", { cache: "no-store" }).then((r) => r.json()).then(setMe).catch(() => setMe(null));
  }, []);
  return me;
}

/** Sign-in options for the current page (GitHub when configured; "dev" sign-in only on a local dev server). */
export function SignInButtons({ me, compact }: { me: Me | null; compact?: boolean }) {
  const next = encodeURIComponent(usePathname() ?? "/");
  if (!me) return null;
  if (!me.providers.github && !me.providers.dev) return <span className="muted">Sign-in isn&rsquo;t configured on this server.</span>;
  return (
    <span className={styles.signins}>
      {me.providers.github && (
        <a className={compact ? styles.navCtaLink : styles.secondary} href={`/api/auth/github?next=${next}`}>
          Sign in with GitHub
        </a>
      )}
      {me.providers.dev && (
        <a className={compact ? styles.navCtaLink : styles.secondary} href={`/api/auth/dev?next=${next}`} title="Local testing only">
          Sign in as dev
        </a>
      )}
    </span>
  );
}

export function AuthMenu() {
  const me = useMe();
  const path = usePathname() ?? "/";
  const next = encodeURIComponent(path.startsWith("/admin") ? "/" : path); // admin pages 404 once signed out
  if (!me) return null;
  if (!me.user) {
    // one short button in the header; forms on the page offer every provider
    const href = me.providers.github ? `/api/auth/github?next=${next}` : me.providers.dev ? `/api/auth/dev?next=${next}` : null;
    return href ? (
      <a className={styles.navCtaLink} href={href}>
        Sign in
      </a>
    ) : null;
  }
  return (
    <span className={styles.who}>
      {me.user.avatar ? <img src={me.user.avatar} alt="" width={28} height={28} className={styles.avatar} /> : <i className={styles.avatarDot} aria-hidden />}
      <span className={styles.whoName}>{me.user.login}</span>
      {me.usage && (
        <span className={styles.runsLeft} title={me.usage.archil ? `Runs left today (includes +${me.usage.bonus} for your Archil account)` : "Runs left today"}>
          {Math.max(0, me.usage.user_cap - me.usage.user)} left
        </span>
      )}
      {me.admin && (
        <a href="/admin" className={styles.whoLink}>
          Admin
        </a>
      )}
      <form method="post" action={`/api/auth/signout?next=${next}`}>
        <button className={styles.whoLink}>Sign out</button>
      </form>
    </span>
  );
}

/**
 * "2 of 3 runs left today" plus the two opt-ins, shown wherever a run can be started:
 *  - "I have an Archil account" — honor system, +bonus runs a day
 *  - "Show my GitHub name on fights I run" — public "Run by @you" credit
 * Each box saves when ticked; the count updates from the server's answer.
 */
export function RunsLeft({ me }: { me: Me | null }) {
  const [usage, setUsage] = useState<Usage | null>(me?.usage ?? null);
  const [busy, setBusy] = useState<"archil" | "show_name" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setUsage(me?.usage ?? null), [me]);
  if (!me?.user || !usage) return null;
  const u = usage;
  const left = Math.max(0, u.user_cap - u.user);

  const save = async (key: "archil" | "show_name", value: boolean) => {
    setBusy(key);
    setError(null);
    setUsage({ ...u, [key]: value }); // optimistic; replaced by the server's numbers
    const r = await fetch("/api/me/perks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ [key]: value }) }).catch(() => null);
    const body = r ? ((await r.json().catch(() => ({}))) as { usage?: Usage; error?: string }) : {};
    if (r?.ok && body.usage) setUsage(body.usage);
    else {
      setUsage(u);
      setError(body.error ?? "Couldn't save that — try again.");
    }
    setBusy(null);
  };

  return (
    <div className={styles.runsBox}>
      <span className={styles.runsLine}>
        <b>
          {left} of {u.user_cap}
        </b>{" "}
        runs left today
        {u.archil && <span className="muted"> · includes +{u.bonus} for your Archil account</span>}
      </span>
      <div className={styles.optins} role="group" aria-label="Your options">
        <div className={styles.optin}>
          <label>
            <input type="checkbox" checked={u.archil} disabled={busy !== null} onChange={(e) => save("archil", e.target.checked)} />
            <span>
              I have an Archil account <b className={styles.gold}>+{u.bonus} runs a day</b>
            </span>
          </label>
          {!u.archil && (
            <small className={styles.optinHint}>
              Honor system. No account?{" "}
              <a href="https://disk.new" target="_blank" rel="noopener noreferrer">
                disk.new
              </a>{" "}
              makes one, free.
            </small>
          )}
        </div>
        <div className={styles.optin}>
          <label>
            <input type="checkbox" checked={u.show_name} disabled={busy !== null} onChange={(e) => save("show_name", e.target.checked)} />
            <span>Show my GitHub name on fights I run</span>
          </label>
          <small className={styles.optinHint}>&ldquo;Run by @{me.user.login}&rdquo; on the fight page. Off: you stay anonymous.</small>
        </div>
      </div>
      <p className={styles.optinStatus} aria-live="polite">
        {busy ? "Saving…" : error}
      </p>
    </div>
  );
}
