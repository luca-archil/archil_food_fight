"use client";
/**
 * "What if…?" — fork a finished fight from one of its checkpoints with an instruction. Each fork runs on an Archil
 * branch of this fight's disk (the original stays untouched) and gets its own page linked from here.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RunsLeft, SignInButtons, useMe } from "@/site/auth";
import { sideName } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

const FROM = [
  { key: "research_done", label: "Re-argue + re-judge", note: "both corners rewrite their cases and rebuttals, then the judge decides · ~2 min" },
  { key: "rebuttals_done", label: "Re-judge only", note: "same arguments, the judge decides again · ~1 min" },
] as const;

const IDEAS = ["Ignore any source older than 2024", "The meal is for a vegetarian", "It's 11pm on a Friday", "Budget is $20 per person"];

export function WhatIf({ view }: { view: MatchupView }) {
  const router = useRouter();
  const [from, setFrom] = useState<(typeof FROM)[number]["key"]>("research_done");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const me = useMe();
  const enabled = me ? me.runs_enabled : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/matchups/${view.disk}/forks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from, instruction: text }) });
    const body = await r.json().catch(() => ({}));
    if (r.ok && body.name) return router.push(`/m/${view.disk}/f/${body.name}`);
    setBusy(false);
    setError(body.error ?? "Couldn't start the fork.");
  }

  return (
    <section className={styles.whatIf} aria-labelledby="whatif-h">
      <div className={styles.whatIfHead}>
        <h2 id="whatif-h" className="display">
          What if…?
        </h2>
        <p className="muted">
          Change one thing and re-run the fight from a checkpoint. It runs on a branch of this fight&rsquo;s disk, so the original stays
          exactly as it was.
        </p>
      </div>

      {view.forks.filter((f) => f.status !== "failed").length > 0 && (
        <ul className={styles.forkList}>
          {view.forks.filter((f) => f.status !== "failed").map((f) => (
            <li key={f.name}>
              <Link href={`/m/${view.disk}/f/${f.name}`} className={styles.forkItem}>
                <span className={styles.forkQ}>&ldquo;{f.instruction}&rdquo;</span>
                <span className={styles.forkMeta}>
                  {f.from === "rebuttals_done" ? "re-judged" : "re-argued + re-judged"} ·{" "}
                  {f.status === "judged" && f.winner ? (
                    <b className={f.flipped ? styles.flipText : undefined}>
                      {f.flipped ? `Flipped → ${sideName(view, f.winner)}` : `${sideName(view, f.winner)} holds`}
                      {f.score ? ` (${f.score.a.toFixed(2)}–${f.score.b.toFixed(2)})` : ""}
                    </b>
                  ) : f.status === "failed" ? (
                    "didn't finish"
                  ) : (
                    <span className={styles.forkLive}>running…</span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <details className={styles.fold} open={view.forks.filter((f) => f.status !== "failed").length === 0}>
        <summary>Run your own what-if</summary>
      <form className={styles.forkForm} onSubmit={submit}>
        <label className={styles.forkField}>
          <span>What changes?</span>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. It's 11pm on a Friday" maxLength={240} required autoComplete="off" />
        </label>
        <div className={styles.ideas} aria-label="Ideas">
          {IDEAS.map((i) => (
            <button type="button" key={i} className={styles.idea} onClick={() => setText(i)}>
              {i}
            </button>
          ))}
        </div>
        <fieldset className={styles.fromPick}>
          <legend>Re-run from</legend>
          {FROM.map((f) => (
            <label key={f.key} className={`${styles.fromOpt} ${from === f.key ? styles.fromOn : ""}`}>
              <input type="radio" name="from" value={f.key} checked={from === f.key} onChange={() => setFrom(f.key)} />
              <b>{f.label}</b>
              <span className="muted">{f.note}</span>
            </label>
          ))}
        </fieldset>
        {me && !me.user ? (
          <div className={styles.signinRow}>
            <span className="muted">Sign in to run a what-if.</span>
            <SignInButtons me={me} />
          </div>
        ) : (
          <button className={styles.forkBtn} disabled={busy || enabled === false}>
            {busy ? "Branching the disk…" : "Run the what-if"}
          </button>
        )}
        <RunsLeft me={me} />
        <p className={styles.hint} role={error ? "alert" : undefined}>
          {error ?? (enabled === false ? "Forks are paused on this server right now." : "Research is reused, so a what-if is a fraction of a full fight.")}
        </p>
      </form>
      </details>
    </section>
  );
}

/** Banner on a fork's own page: what changed, where it branched from, and whether the verdict held. */
export function ForkBanner({ view }: { view: MatchupView }) {
  const f = view.fork!;
  const round = f.from === "rebuttals_done" ? "after the rebuttals" : "after the research round";
  return (
    <div className={styles.forkBanner}>
      <p className={styles.kicker}>What if…</p>
      <p className={styles.forkInstruction}>&ldquo;{f.instruction}&rdquo;</p>
      <p className="muted">
        Branched from the original fight&rsquo;s <span className="mono">{f.checkpoint || f.from}</span> checkpoint ({round}) · Archil branch{" "}
        <span className="mono">{f.branch}</span> ·{" "}
        <Link href={`/m/${view.disk}`} className={styles.src}>
          ← back to the original fight
        </Link>
      </p>
      {f.status === "judged" && f.winner && (
        <p className={f.flipped ? styles.flipBadge : styles.holdBadge}>
          {f.flipped
            ? `The verdict flipped: ${sideName(view, f.winner)} wins this version (the original went to ${sideName(view, f.parent_winner ?? "draw")})`
            : `The verdict held: ${sideName(view, f.winner)} wins again`}
        </p>
      )}
    </div>
  );
}
