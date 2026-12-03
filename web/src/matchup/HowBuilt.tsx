/** "How this was built": a short, low-key note on the fight page for the curious (replaces "Take this fight home"). */
import styles from "./matchup.module.css";

const REPO = "https://github.com/luca-archil/archil_food_fight";

export function HowBuilt() {
  return (
    <div className={styles.howBuilt}>
      <h2 className={`display ${styles.h2}`}>How this was built</h2>
      <p>
        Every fight runs on its own <a href="https://archil.com" target="_blank" rel="noopener noreferrer">Archil</a> disk,
        and each restaurant keeps a disk of its research, so the next fight reuses it. The agents work in parallel on the same files, checking a
        file out before they write it. Each round ends in a checkpoint, and every &ldquo;what if&rdquo; is a branch from one of them.
      </p>
      <p className={styles.howBuiltLinks}>
        <a href={REPO} target="_blank" rel="noopener noreferrer">
          Source on GitHub
        </a>
        <span aria-hidden> · </span>
        <a href="https://disk.new" target="_blank" rel="noopener noreferrer">
          Try Archil
        </a>
      </p>
    </div>
  );
}
