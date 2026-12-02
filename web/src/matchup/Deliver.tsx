"use client";
/**
 * "Send this fight to your Archil disk": the user creates a disk + a one-use, short-lived token in their own Archil
 * account; we mount it once, copy the fight in (no saved article copies), checkpoint it, and forget the token.
 */
import { useEffect, useState } from "react";
import { SignInButtons, useMe } from "@/site/auth";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

type Status = { status: "starting" | "running" | "delivered" | "failed"; folder?: string; checkpoint?: string; files?: number; bytes?: number; error?: string; to_disk?: string };
const REGION = "aws-us-west-2";

export function Deliver({ view }: { view: MatchupView }) {
  const me = useMe();
  const [to, setTo] = useState("");
  const [token, setToken] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [st, setSt] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Remember an in-flight delivery for this fight in this tab, so a page reload (e.g. the dev server's live-reload
  // dropping) resumes the status check instead of forgetting it. Only the delivery id is stored — never the token.
  const memo = `sff-delivery-${view.disk}`;
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(memo);
      if (saved) {
        setId(saved);
        setSt({ status: "running" });
      }
    } catch {}
  }, [memo]);
  useEffect(() => {
    try {
      if (st?.status === "delivered" || st?.status === "failed") sessionStorage.removeItem(memo);
    } catch {}
  }, [st?.status, memo]);

  useEffect(() => {
    if (!id || st?.status === "delivered" || st?.status === "failed") return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/deliveries/${id}`, { cache: "no-store" }).catch(() => null);
      if (r?.ok) setSt(await r.json());
    }, 2500);
    return () => clearInterval(t);
  }, [id, st?.status]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSt(null);
    const r = await fetch(`/api/matchups/${view.disk}/deliver`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to, token }) });
    const body = await r.json().catch(() => ({}));
    setBusy(false);
    setToken(""); // never keep it around in the page
    if (r.ok && body.id) {
      try {
        sessionStorage.setItem(memo, body.id);
      } catch {}
      setId(body.id);
      setSt({ status: "starting" });
    } else setError(body.error ?? "Couldn't start the delivery.");
  }

  const done = st?.status === "delivered";
  const mount = `archil mount ${st?.to_disk ?? to} ~/sff-fights --region ${REGION}\nls ~/sff-fights/${st?.folder ?? "sf-food-fights"}`;

  return (
    <div className={styles.deliver}>
      <h2 className={`display ${styles.h2}`}>Take this fight home</h2>
      <div className={styles.deliverBody}>
        <ul className={styles.perks}>
          <li>
            <b>+{me?.usage?.bonus ?? 5} runs a day</b>, from the first fight you send
          </li>
          <li>
            <b>Your name on the fights you run</b> &mdash; &ldquo;Run by @you&rdquo; on the page and the share cards (only once you&rsquo;ve connected)
          </li>
          <li>
            <b>The whole fight, yours to keep</b>: every claim with its quote and link, both cases and rebuttals, the verdict, what-ifs and the
            event log, checkpointed on your disk. (Saved copies of source articles stay with us.)
          </li>
        </ul>
        <details className={styles.fold} open={!!st}>
          <summary>Send it to my disk (3 steps)</summary>
        <ol className={styles.steps}>
          <li>
            In the{" "}
            <a href="https://console.archil.com" target="_blank" rel="noopener noreferrer" className={styles.src}>
              Archil console
            </a>
            , create a disk in <b>{REGION}</b>. No account yet?{" "}
            <a href="https://disk.new" target="_blank" rel="noopener noreferrer" className={styles.src}>
              disk.new
            </a>{" "}
            gets you one, free.
          </li>
          <li>
            Open the disk → <b>Authorized users</b> → add a <b>token</b>: tick <b>one use</b> and set an <b>expiry of 1 hour</b>. We mount
            it exactly once, so it&rsquo;s dead right after. Leave read-only off: we need to write the fight.
          </li>
          <li>Paste the disk ID and token below. The token is used for that one mount and never stored.</li>
        </ol>

        {me && !me.user ? (
          <div className={styles.signinRow}>
            <span className="muted">Sign in to send a fight.</span>
            <SignInButtons me={me} />
          </div>
        ) : (
          <form className={styles.forkForm} onSubmit={submit}>
            <div className={styles.deliverFields}>
              <label className={styles.forkField}>
                <span>Disk ID</span>
                <input value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="dsk-…" autoComplete="off" spellCheck={false} required />
              </label>
              <label className={styles.forkField}>
                <span>Disk token</span>
                <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="one-use, 1-hour token" autoComplete="off" spellCheck={false} required />
              </label>
            </div>
            <button className={styles.forkBtn} disabled={busy || st?.status === "starting" || st?.status === "running"}>
              {busy ? "Starting…" : st?.status === "starting" || st?.status === "running" ? "Delivering…" : "Send it to my disk"}
            </button>
          </form>
        )}
        </details>

        {error && (
          <p className={styles.hint} role="alert">
            {error}
          </p>
        )}
        {st && !done && st.status !== "failed" && (
          <p className={styles.hint} aria-live="polite">
            Mounting your disk and copying the fight… (about a minute)
          </p>
        )}
        {st?.status === "failed" && (
          <p className={styles.hint} role="alert">
            {st.error ?? "The delivery failed."}
          </p>
        )}
        {done && (
          <div className={styles.delivered} aria-live="polite">
            <p>
              <b>Delivered.</b> {st.files} files ({Math.round((st.bytes ?? 0) / 1024)} KB) in <span className="mono">{st.folder}</span>
              {st.checkpoint && (
                <>
                  , checkpoint <span className="mono">{st.checkpoint}</span>
                </>
              )}
              . Explore it from your machine:
            </p>
            <pre className={styles.code}>{mount}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
