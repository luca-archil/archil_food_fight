"use client";
/** Who's signed in (from /api/me) + sign-in buttons. Browsing never needs this; starting fights and what-ifs does. */
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./site.module.css";

export type Me = {
  user: { login: string; name?: string; avatar?: string; provider: "github" | "dev" } | null;
  admin: boolean;
  providers: { github: boolean; dev: boolean };
  runs_enabled: boolean;
  usage: { user: number; total: number; user_cap: number; global_cap: number; base_cap: number; bonus: number; connected: boolean } | null;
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
        <span className={styles.runsLeft} title={me.usage.connected ? "Runs left today (connected: +bonus)" : "Runs left today — connect your Archil disk for more"}>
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

/** "2 of 3 runs left today · connect your Archil disk for +5" — shown wherever a run can be started. */
export function RunsLeft({ me }: { me: Me | null }) {
  const u = me?.usage;
  if (!me?.user || !u) return null;
  const left = Math.max(0, u.user_cap - u.user);
  return (
    <span className={styles.runsLine}>
      <b>
        {left} of {u.user_cap}
      </b>{" "}
      runs left today
      {u.connected ? (
        <span className="muted"> · includes +{u.bonus} for connecting your Archil disk</span>
      ) : (
        <span className="muted">
          {" "}
          · <b className={styles.gold}>+{u.bonus} a day</b> when you connect your Archil disk (send any fight to it — &ldquo;Take it home&rdquo; on a fight page)
        </span>
      )}
    </span>
  );
}
