import Link from "next/link";
import type { MatchupSummary } from "@/lib/types";
import styles from "./site.module.css";

const STATUS: Record<string, string> = { queued: "In the queue", planning: "Planning", researching: "Researching live", arguing: "Rebuttals live", judging: "Judge deciding", judged: "Judged", failed: "Stopped" };

export function MatchupCard({ m }: { m: MatchupSummary }) {
  const live = !["judged", "failed"].includes(m.status);
  const total = m.score ? m.score.a + m.score.b : 0;
  const winnerName = m.winner === "a" ? m.a : m.winner === "b" ? m.b : m.winner === "draw" ? "Draw" : null;
  return (
    <Link href={`/m/${m.disk}`} className={styles.card}>
      <div className={styles.cardTop}>
        <span className={styles.chip}>{m.category}</span>
        <span className={`${styles.status} ${live ? styles.statusLive : ""}`}>
          {live && <i className={styles.pulse} aria-hidden />}
          {STATUS[m.status] ?? m.status}
        </span>
      </div>
      <div className={styles.cardVs}>
        <span className={`display ${m.winner === "a" ? styles.won : ""}`}>
          <i className={styles.dotRed} aria-hidden /> {m.a}
        </span>
        <span className={styles.cardVsWord}>vs</span>
        <span className={`display ${m.winner === "b" ? styles.won : ""}`}>
          <i className={styles.dotBlue} aria-hidden /> {m.b}
        </span>
      </div>
      {m.score && (
        <div className={styles.cardScore}>
          <div className={styles.meter} aria-hidden>
            <span className={styles.meterA} style={{ width: `${(m.score.a / total) * 100}%` }} />
            <span className={styles.meterB} />
          </div>
          <p>
            <b>{winnerName}</b> wins the balanced card{" "}
            <span className="muted">
              {m.score.a.toFixed(2)} – {m.score.b.toFixed(2)}
            </span>
          </p>
        </div>
      )}
      <span className={styles.cardCta}>{live ? "Watch live" : "Watch the fight"} →</span>
    </Link>
  );
}
