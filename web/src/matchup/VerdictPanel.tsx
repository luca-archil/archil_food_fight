"use client";
/**
 * Results, kept simple: the winner and score, one line from the judge, then one compact row per round. Everything
 * else — the ref's call, reasoning, best punches, your own weights, fouls — is one click away.
 */
import { percentShares, type Decision } from "@/lib/decide";
import { sideName } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

type Props = {
  view: MatchupView;
  weights: Record<string, number>;
  label: string;
  decision: Decision;
  balanced?: Decision & { label: string };
  preset: "balanced" | "custom";
  custom: Record<string, number>;
  setCustom: (c: Record<string, number>) => void;
};

export function Results({ view, weights, label, decision, balanced, preset, custom, setCustom }: Props) {
  const v = view.verdict!;
  const byId = new Map(view.claims.map((c) => [c.id, c]));
  const names = Object.fromEntries(view.criteria.map((c) => [c.key, c.name]));
  const pct = percentShares(v.contested, weights);
  const b = view.presets.balanced;
  const unscored = view.criteria.map((c) => c.key).filter((k) => !v.contested.includes(k) && (b?.weights[k] ?? 0) > 0);
  const flipped = preset === "custom" && balanced && balanced.winner !== decision.winner;
  const winClass = decision.winner === "a" ? "redText" : decision.winner === "b" ? "blueText" : "";
  const firstSentence = (t: string) => t.match(/^.*?[.!?](\s|$)/)?.[0]?.trim() ?? t;

  return (
    <div className={styles.results}>
      {/* the headline */}
      <div className={styles.headline}>
        <div>
          <p className={styles.kicker}>{label} card</p>
          <p className={`display ${styles.winner} ${winClass}`}>{decision.winner === "draw" ? "Draw" : `${sideName(view, decision.winner)} wins`}</p>
        </div>
        <p className={styles.bigScore}>
          <span className="redText">{decision.a.toFixed(2)}</span>
          <span className="muted"> – </span>
          <span className="blueText">{decision.b.toFixed(2)}</span>
        </p>
      </div>
      {flipped && <p className={styles.flipBadge}>Your weights flip it — {sideName(view, balanced!.winner)} wins the Balanced card</p>}
      {v.judges_take && (
        <details className={styles.fold}>
          <summary>
            <span className={styles.takeTag}>Judge</span> {firstSentence(v.judges_take)}
          </summary>
          <p className={styles.foldBody}>{v.judges_take}</p>
        </details>
      )}

      {/* one row per round */}
      <ol className={styles.roundRows}>
        {v.contested.map((k, i) => {
          const s = v.scores[k];
          const w = s.a === s.b ? null : s.a > s.b ? "a" : "b";
          const punch = (side: "a" | "b") => byId.get(s.best_punch?.[side] ?? "");
          return (
            <li key={k}>
              <details className={styles.roundRow}>
                <summary>
                  <span className={styles.rrName}>
                    <span className="muted">R{i + 1}</span> {names[k] ?? k}
                    <em className={styles.rrWeight}>{pct[k]}%</em>
                  </span>
                  <span className={styles.rrBars} aria-label={`${view.a} ${s.a}, ${view.b} ${s.b} out of 10`}>
                    <b className={w === "a" ? "redText" : undefined}>{s.a}</b>
                    <span className={styles.rrTrack}>
                      <span className={styles.rrA} style={{ width: `${s.a * 5}%` }} />
                      <span className={styles.rrB} style={{ width: `${s.b * 5}%` }} />
                    </span>
                    <b className={w === "b" ? "blueText" : undefined}>{s.b}</b>
                  </span>
                  <span className={styles.rrWin}>{w ? sideName(view, w) : "Even"}</span>
                </summary>
                <div className={styles.foldBody}>
                  {s.ref_call && (
                    <p>
                      <span className={styles.takeTag}>Ref</span> {s.ref_call}
                    </p>
                  )}
                  <p className="muted">{s.why}</p>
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
                </div>
              </details>
            </li>
          );
        })}
      </ol>

      <details className={styles.fold}>
        <summary>How rounds are weighted{b?.why ? ` — ${b.why}` : ""}</summary>
        <div className={styles.foldBody}>
          <p className="muted">
            {b?.source === "planner" || b?.source === "reweigh" ? `Balanced is weighted for “${view.category}”. ` : "Balanced uses the standard weights. "}
            The judge scores each round; the app adds them up with these weights{unscored.length ? `. ${unscored.map((k) => names[k] ?? k).join(", ")} wasn't scored (no usable evidence on both sides).` : "."}
          </p>
        </div>
      </details>

      <details className={styles.fold} open={preset === "custom"}>
        <summary>Make your own card</summary>
        <div className={styles.foldBody}>
          {v.contested.map((k) => (
            <label key={k} className={styles.slider}>
              <span>{names[k] ?? k}</span>
              <input type="range" min={0} max={10} value={custom[k] ?? 2} onChange={(e) => setCustom({ ...custom, [k]: Number(e.target.value) })} aria-valuetext={`${custom[k] ?? 2} of 10`} />
              <b>{preset === "custom" ? `${pct[k]}%` : custom[k] ?? 2}</b>
            </label>
          ))}
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            Re-weighting never re-runs the agents — same scores, your priorities.
          </p>
        </div>
      </details>

      {!!v.flags?.length && (
        <details className={styles.fold}>
          <summary>Fouls called ({v.flags.length})</summary>
          <ul className={styles.foulList}>
            {v.flags.map((f) => {
              const c = byId.get(f.claim_id);
              return (
                <li key={f.claim_id + f.issue}>
                  <b className={f.side === "a" ? "redText" : "blueText"}>{view[f.side]}</b> · {f.issue} · −{f.deduction} — {f.note}{" "}
                  {c && (
                    <a href={c.url} target="_blank" rel="noopener noreferrer" className={styles.src}>
                      {c.source} ↗
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}
