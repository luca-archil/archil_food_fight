"use client";
import { useState } from "react";
import styles from "./matchup.module.css";

/** "Owner? Request a correction" on every matchup (spec §13). */
export function Correction({ disk }: { disk: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | string>("idle");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending");
    const r = await fetch("/api/corrections", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ disk, ...Object.fromEntries(f) }) });
    setState(r.ok ? "sent" : ((await r.json().catch(() => ({}))).error ?? "Couldn't send. Try again."));
  }
  return (
    <details className={styles.correction}>
      <summary>Own one of these restaurants? Request a correction</summary>
      {state === "sent" ? (
        <p role="status">Thanks — we&rsquo;ll review it and fix anything the agents got wrong.</p>
      ) : (
        <form onSubmit={submit} className={styles.correctionForm}>
          <label>
            Your name <input name="name" autoComplete="name" />
          </label>
          <label>
            Email or phone <input name="contact" required autoComplete="email" />
          </label>
          <label className={styles.full2}>
            What&rsquo;s wrong? <textarea name="message" required rows={3} />
          </label>
          {/* honeypot: hidden from people, filled in by bots */}
          <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: "absolute", left: "-9999px", width: 1, height: 1 }} />
          <button className={styles.ghostBtn} disabled={state === "sending"}>
            {state === "sending" ? "Sending…" : "Send"}
          </button>
          {!["idle", "sending"].includes(state) && <p role="alert">{state}</p>}
        </form>
      )}
    </details>
  );
}
