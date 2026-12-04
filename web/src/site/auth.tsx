"use client";
/** Who's signed in (from /api/me) + sign-in buttons. Browsing never needs this; starting fights and what-ifs does. */
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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

const GitHubMark = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden focusable="false">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
  </svg>
);

/** Header account control: "Sign in" when signed out; an avatar button with a small menu when signed in. */
export function AuthMenu() {
  const me = useMe();
  const path = usePathname() ?? "/";
  const next = encodeURIComponent(path.startsWith("/admin") ? "/" : path); // admin pages 404 once signed out
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (setOpen(false), box.current?.querySelector<HTMLElement>("button")?.focus());
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => (document.removeEventListener("pointerdown", away), document.removeEventListener("keydown", esc));
  }, [open]);

  if (!me) return <span className={styles.authSlot} aria-hidden />;
  if (!me.user) {
    // one short button in the header; forms on the page offer every provider
    const github = me.providers.github;
    const href = github ? `/api/auth/github?next=${next}` : me.providers.dev ? `/api/auth/dev?next=${next}` : null;
    return href ? (
      <a className={styles.signIn} href={href}>
        {github && <GitHubMark />}
        Sign in
      </a>
    ) : null;
  }
  const left = me.usage ? Math.max(0, me.usage.user_cap - me.usage.user) : null;
  return (
    <div className={styles.account} ref={box}>
      <button type="button" className={styles.accountBtn} aria-expanded={open} aria-haspopup="menu" aria-controls="account-menu" onClick={() => setOpen((o) => !o)}>
        {me.user.avatar ? <img src={me.user.avatar} alt="" width={28} height={28} className={styles.avatar} /> : <i className={styles.avatarDot} aria-hidden />}
        <span className={styles.whoName}>{me.user.login}</span>
        {left !== null && (
          <span className={styles.runsLeft} title={me.usage!.archil ? `Runs left today (includes +${me.usage!.bonus} for your Archil account)` : "Runs left today"}>
            {left} left
          </span>
        )}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden focusable="false" className={styles.caret}>
          <path d="M3 4.5 6 7.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div id="account-menu" className={styles.menu} role="menu" aria-label="Account">
          <p className={styles.menuHead}>
            Signed in as <b>{me.user.login}</b>
            {left !== null && (
              <>
                <br />
                {left} of {me.usage!.user_cap} fights left today
              </>
            )}
          </p>
          {me.admin && (
            <a href="/admin" role="menuitem" className={styles.menuItem}>
              Admin
            </a>
          )}
          <form method="post" action={`/api/auth/signout?next=${next}`}>
            <button role="menuitem" className={styles.menuItem}>
              Sign out
            </button>
          </form>
        </div>
      )}
    </div>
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
