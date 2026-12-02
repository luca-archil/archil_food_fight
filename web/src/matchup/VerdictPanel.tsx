"use client";
import { percentShares, type Decision } from "@/lib/decide";
import { sideName } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

type Props = {
  view: MatchupView;
  weights: Record<string, number>;
  label: string;
  decision: Decision;
  all: Record<string, Decision & { label: string }>;
  preset: string;
  custom: Record<string, number>;
  setCustom: (c: Record<string, number>) => void;
};

export function VerdictPanel({ view, weights, label, decision, all, preset, custom, setCustom }: Props) {
  const v = view.verdict!;
  const byId = new Map(view.claims.map((c) => [c.id, c]));
  const names = Object.fromEntries(view.criteria.map((c) => [c.key, c.name]));
  const pct = percentShares(v.contested, weights); // always sums to 100
  const balanced = Object.values(all)[0];
  const flipped = preset === "custom" && balanced && balanced.winner !== decision.winner;

  return (
    <div className={styles.verdict}>
      <aside className={styles.verdictSide}>
      <section className={styles.decisionCard} aria-label="Decision">
        <p className={styles.kicker}>{label} card</p>
        <p className={`display ${styles.decisionName} ${decision.winner === "a" ? "redText" : decision.winner === "b" ? "blueText" : ""}`}>
          {decision.winner === "draw" ? "Draw" : `${sideName(view, decision.winner)} wins`}
        </p>
        <p className={styles.decisionNums}>
          <span className="redText">{decision.a.toFixed(2)}</span> – <span className="blueText">{decision.b.toFixed(2)}</span>
          <span className="muted"> · margin {decision.margin.toFixed(2)}</span>
        </p>
        <div className={styles.flips}>
          {preset === "custom" &&
            (flipped ? (
              <span className={styles.flipBadge}>Your card flips it — {sideName(view, balanced.winner)} wins the balanced card</span>
            ) : (
              <span className={styles.holdBadge}>Same winner as the balanced card</span>
            ))}
        </div>
        {v.judges_take && (
          <blockquote className={styles.take}>
            <span className={styles.takeTag}>Judge&rsquo;s take</span>
            {v.judges_take}
          </blockquote>
        )}
      </section>
      <section className={styles.customCard} aria-label="Make your own card">
        <h3 className="display">Make your own card</h3>
        <p className="muted">Drag what matters to you. Re-weighting never re-runs the agents — it&rsquo;s the same scores, your priorities.</p>
        {v.contested.map((k) => (
          <label key={k} className={styles.slider}>
            <span>{names[k] ?? k}</span>
            <input
              type="range"
              min={0}
              max={10}
              value={custom[k] ?? 2}
              onChange={(e) => setCustom({ ...custom, [k]: Number(e.target.value) })}
              aria-valuetext={`${custom[k] ?? 2} of 10`}
            />
            <b>{preset === "custom" ? `${pct[k]}%` : custom[k] ?? 2}</b>
          </label>
        ))}
      </section>

      {!!v.flags?.length && (
        <section className={styles.fouls} aria-label="Fouls">
          <h3 className="display">Fouls called</h3>
          <ul>
            {v.flags.map((f) => {
              const c = byId.get(f.claim_id);
              return (
                <li key={f.claim_id + f.issue}>
                  <span className={`${styles.foulTag} ${f.side === "a" ? styles.punchA : styles.punchB}`}>
                    {view[f.side]} · {f.issue} · −{f.deduction}
                  </span>
                  <p>{f.note}</p>
                  {c && (
                    <a href={c.url} target="_blank" rel="noopener noreferrer" className={styles.src}>
                      {c.source} ↗
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      </aside>

      <ol className={styles.rounds}>
        {v.contested.map((k, i) => {
          const s = v.scores[k];
          const w = s.a === s.b ? null : s.a > s.b ? "a" : "b";
          const punch = (side: "a" | "b") => byId.get(s.best_punch?.[side] ?? "");
          return (
            <li key={k} className={styles.round}>
              <div className={styles.roundHead}>
                <span className={styles.roundN}>Round {i + 1}</span>
                <h3 className="display">{names[k] ?? k}</h3>
                <span className={styles.weight} title={`Share of the ${label} card`}>
                  counts {pct[k]}%
                </span>
              </div>
              <div className={styles.bars} aria-label={`${view.a} ${s.a}, ${view.b} ${s.b} out of 10`}>
                {(["a", "b"] as const).map((side) => (
                  <div key={side} className={styles.barRow}>
                    <span className={styles.barName}>{view[side]}</span>
                    <span className={styles.barTrack}>
                      <span className={`${styles.barFill} ${side === "a" ? styles.fillA : styles.fillB} ${w === side ? styles.fillWin : ""}`} style={{ width: `${s[side] * 10}%` }} />
                    </span>
                    <b className={styles.barNum}>{s[side]}</b>
                  </div>
                ))}
              </div>
              {s.ref_call && (
                <p className={styles.refCall}>
                  <span className={styles.takeTag}>Ref</span> {s.ref_call}
                </p>
              )}
              <p className={styles.why}>{s.why}</p>
              <div className={styles.punches}>
                {(["a", "b"] as const).map((side) => {
                  const c = punch(side);
                  return c ? (
                    <a key={side} href={c.url} target="_blank" rel="noopener noreferrer" className={`${styles.punch} ${side === "a" ? styles.punchA : styles.punchB}`}>
                      <span className={styles.punchTag}>{view[side]}&rsquo;s best punch</span>
                      <span>&ldquo;{c.jab || c.claim}&rdquo;</span>
                      <span className={styles.src}>{c.source} ↗</span>
                    </a>
                  ) : null;
                })}
              </div>
            </li>
          );
        })}
      </ol>

    </div>
  );
}
