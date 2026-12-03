"use client";
/**
 * Every validated claim, grouped by round and folded: open a round to see each claim with its short quote and a link
 * to the source (full saved copies stay private — spec §13).
 */
import { useMemo, useState } from "react";
import type { MatchupView, Side } from "@/lib/types";
import styles from "./matchup.module.css";

export function EvidenceBrowser({ view }: { view: MatchupView }) {
  const [side, setSide] = useState<Side | "all">("all");
  const names = Object.fromEntries(view.criteria.map((c) => [c.key, c.name]));
  const fouls = new Map((view.verdict?.flags ?? []).map((f) => [f.claim_id, f]));
  const cited = new Set(Object.values(view.verdict?.scores ?? {}).flatMap((s) => s.evidence));
  const order = view.verdict?.contested ?? view.criteria.map((c) => c.key);
  const groups = useMemo(() => {
    const keys = [...new Set([...order, ...view.claims.map((c) => c.criterion)])];
    return keys
      .map((k) => ({ k, all: view.claims.filter((c) => c.criterion === k) }))
      .filter((g) => g.all.length)
      .map((g) => ({ ...g, shown: g.all.filter((c) => side === "all" || c.side === side) }));
  }, [view.claims, order, side]);

  if (!view.claims.length) return <p className={styles.empty}>No validated claims yet. They show up here as researchers finish tasks.</p>;
  return (
    <div className={styles.evidence}>
      <div className={styles.segmented} role="radiogroup" aria-label="Whose claims">
        {(["all", "a", "b"] as const).map((s) => (
          <button key={s} role="radio" aria-checked={side === s} className={side === s ? styles.segOn : undefined} onClick={() => setSide(s)}>
            {s === "all" ? "Both corners" : view[s]}
          </button>
        ))}
      </div>
      {groups.map((g) => (
        <details key={g.k} className={styles.fold}>
          <summary>
            <b>{names[g.k] ?? g.k}</b>{" "}
            <span className="muted">
              · <span className="redText">{g.all.filter((c) => c.side === "a").length}</span> vs <span className="blueText">{g.all.filter((c) => c.side === "b").length}</span> claims
            </span>
          </summary>
          <ul className={styles.claims}>
            {g.shown.map((c) => {
              const foul = fouls.get(c.id);
              return (
                <li key={c.id} className={`${styles.claim} ${c.side === "a" ? styles.claimA : styles.claimB}`}>
                  <div className={styles.claimTop}>
                    <span className="muted">
                      {view[c.side]}
                      {c.stance === "against" ? ` · on ${view[c.side === "a" ? "b" : "a"]}` : ""}
                    </span>
                    {cited.has(c.id) && <span className={styles.citedTag}>Judge cited</span>}
                    {foul && <span className={styles.foulTagSm}>Foul · {foul.issue}</span>}
                  </div>
                  {c.jab && <p className={styles.jab}>&ldquo;{c.jab}&rdquo;</p>}
                  <p className={styles.claimText}>{c.claim}</p>
                  <blockquote className={styles.quote}>{c.quote}</blockquote>
                  <a href={c.url} target="_blank" rel="noopener noreferrer" className={styles.src}>
                    {c.source}
                    {c.source_date ? ` · ${c.source_date}` : ""} ↗
                  </a>
                </li>
              );
            })}
            {!g.shown.length && <li className="muted">No claims from this corner in this round.</li>}
          </ul>
        </details>
      ))}
    </div>
  );
}
