import { getMatchup, listMatchups } from "@/server/matchups";
import { toFightSource } from "@/lib/toSource";
import { HomeHero } from "@/site/HomeHero";
import { MatchupCard } from "@/site/MatchupCard";
import { SiteFooter, SiteHeader } from "@/site/SiteHeader";
import { StartFight } from "@/site/StartFight";
import { RetrySoon } from "@/site/RetrySoon";
import styles from "@/site/site.module.css";
// Bundled at build time (no file read at run time: the host only ships files the build traced).
import curatedFile from "../../data/curated.json";

export const dynamic = "force-dynamic";

const STEPS = [
  { n: "01", t: "Plan", d: "A planner turns the category into the same research questions for both sides." },
  { n: "02", t: "Research", d: "Each place gets a standard profile, researched once and reused in every later fight, plus questions about this fight's focus. Agents fetch real sources and file quoted claims; uncited claims don't count." },
  { n: "03", t: "Rebut", d: "Each side's lead writes the case, reads the other side's, and fires back." },
  { n: "04", t: "Judge", d: "A locked-down judge scores every round. The app — not the judge — picks the winner for your priorities." },
];

/** The fight list, retried once. On failure the page still renders and refreshes itself (RetrySoon). */
async function loadMatchups() {
  for (let attempt = 1; ; attempt++) {
    try {
      return { matchups: await listMatchups(), failed: false };
    } catch (e) {
      console.error(`[home] couldn't list fights (attempt ${attempt}): ${e instanceof Error ? e.message : e}`);
      if (attempt >= 2) return { matchups: [], failed: true };
      await new Promise((r) => setTimeout(r, 600));
    }
  }
}

export default async function Home() {
  const { matchups, failed } = await loadMatchups();
  const featured = matchups.find((m) => m.featured && m.status === "judged") ?? matchups.find((m) => m.status === "judged");
  const view = featured ? await getMatchup(featured.disk).catch(() => null) : null;
  const curated = curatedFile.categories;
  return (
    <>
      <SiteHeader />
      <main>
        <HomeHero source={view ? toFightSource(view) : null} href={featured ? `/m/${featured.disk}` : undefined} />

        <section id="fights" className={`wrap ${styles.section}`}>
          <div className={styles.sectionHead}>
            <h2 className="display">Fight card</h2>
            <p className="muted">Every fight is permanent. Re-weight any of them for free.</p>
          </div>
          <div className={styles.grid}>
            {matchups.map((m) => (
              <MatchupCard key={m.disk} m={m} />
            ))}
            {failed ? <RetrySoon /> : !matchups.length && <p className="muted">No fights yet. Start the first one.</p>}
          </div>
        </section>

        <section id="start" className={`wrap ${styles.section}`}>
          <div className={styles.split}>
            <div>
              <h2 className="display">Book a fight</h2>
              <p className="muted">
                Pick any two SF spots — same food or not. Agents research both live (you can watch every claim land), argue it out,
                and the judge scores it.
              </p>
            </div>
            <StartFight curated={curated} />
          </div>
        </section>

        <section id="how" className={`wrap ${styles.section}`}>
          <div className={styles.sectionHead}>
            <h2 className="display">How a fight works</h2>
          </div>
          <ol className={styles.steps}>
            {STEPS.map((s) => (
              <li key={s.n}>
                <span className={styles.stepN}>{s.n}</span>
                <h3 className="display">{s.t}</h3>
                <p className="muted">{s.d}</p>
              </li>
            ))}
          </ol>
          <p className={styles.archilNote}>
            Under the hood it&rsquo;s all Archil disks: one per fight, one per restaurant (its research library), and a registry
            tying them together. Agents run in their own sandboxes, claim tasks with file-level locks, each round ends in a
            checkpoint, and every page reads straight from the disks.
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
