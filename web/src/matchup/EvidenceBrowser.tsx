"use client";
/** Every validated claim, with its short quote and a link to the source (full snapshots stay private — spec §13). */
import { useMemo, useState } from "react";
import type { MatchupView, Side } from "@/lib/types";
import styles from "./matchup.module.css";

export function EvidenceBrowser({ view }: { view: MatchupView }) {
  const [side, setSide] = useState<Side | "all">("all");
  const [crit, setCrit] = useState("all");
  const names = Object.fromEntries(view.criteria.map((c) => [c.key, c.name]));
  const fouls = new Map((view.verdict?.flags ?? []).map((f) => [f.claim_id, f]));
  const cited = new Set(Object.values(view.verdict?.scores ?? {}).flatMap((s) => s.evidence));
  const crits = [...new Set(view.claims.map((c) => c.criterion))];
  const list = useMemo(() => view.claims.filter((c) => (side === "all" || c.side === side) && (crit === "all" || c.criterion === crit)), [view.claims, side, crit]);

  if (!view.claims.length) return <p className={styles.empty}>No validated claims yet. They show up here as researchers finish tasks.</p>;
  return (
    <div>
      <div className={styles.filters}>
        {(["all", "a", "b"] as const).map((s) => (
          <button key={s} className={`${styles.preset} ${side === s ? styles.presetOn : ""}`} aria-pressed={side === s} onClick={() => setSide(s)}>
            {s === "all" ? "Both corners" : view[s]}
          </button>
        ))}
        <select className={styles.select} value={crit} onChange={(e) => setCrit(e.target.value)} aria-label="Round">
          <option value="all">All rounds</option>
          {crits.map((k) => (
            <option key={k} value={k}>
              {names[k] ?? k}
            </option>
          ))}
        </select>
        <span className="muted">{list.length} claims</span>
      </div>
      <ul className={styles.claims}>
        {list.map((c) => {
          const foul = fouls.get(c.id);
          return (
            <li key={c.id} className={`${styles.claim} ${c.side === "a" ? styles.claimA : styles.claimB}`}>
              <div className={styles.claimTop}>
                <span className={styles.chip}>{names[c.criterion] ?? c.criterion}</span>
                <span className="muted">{view[c.side]}{c.stance === "against" ? ` · on ${view[c.side === "a" ? "b" : "a"]}` : ""}</span>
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
      </ul>
    </div>
  );
}
