"use client";
/**
 * A fight's page: one scrolling page of sections, with a sticky "On this page" guide (a sidebar on desktop, a
 * "Jump to" menu on phones) that shows where you are and jumps to a section. Heavy detail is folded away.
 */
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { decide, decideAll } from "@/lib/decide";
import { sideName, toFightSource } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import { BehindTheFight } from "./BehindTheFight";
import { Correction } from "./Correction";
import { ForkBanner, WhatIf } from "./WhatIf";
import { Share } from "./Share";
import { HowBuilt } from "./HowBuilt";
import { DiskExplorer } from "./DiskExplorer";
import { EvidenceBrowser } from "./EvidenceBrowser";
import { Results } from "./VerdictPanel";
import { SectionNav, type NavItem } from "./SectionNav";
import styles from "./matchup.module.css";

const FightStage = dynamic(() => import("@/fight/FightStage"), { ssr: false, loading: () => <div className={styles.stageSkeleton}>Lacing up the gloves…</div> });

const LIVE_LABEL: Record<string, string> = { queued: "Waiting for the bell", planning: "Planner at work", researching: "Research round · live", arguing: "Rebuttal round · live", judging: "Judge deciding", failed: "This fight was stopped" };

export function MatchupClient({ initial }: { initial: MatchupView }) {
  const [view, setView] = useState(initial);
  const live = !["judged", "failed"].includes(view.status);
  const judged = view.status === "judged" && !!view.verdict;

  // Live: poll the orchestrator API (it reads events.jsonl + the file tree from the disk).
  // A stopped run keeps a slow poll so a resume shows up without a reload; a judged run polls until run_finished.
  const polling = live || view.status === "failed" || (view.status === "judged" && !view.finished);
  useEffect(() => {
    if (!polling) return;
    let stop = false;
    const every = live || view.status === "judged" ? 1500 : 10_000;
    const tick = async () => {
      const url = view.fork ? `/api/matchups/${view.disk}/forks/${view.fork.name}` : `/api/matchups/${view.disk}`;
      const r = await fetch(url, { cache: "no-store" }).catch(() => null);
      if (r?.ok && !stop) setView(await r.json());
      if (!stop) setTimeout(tick, every);
    };
    const t = setTimeout(tick, every);
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [polling, live, view.status, view.disk, view.fork]);

  const [preset, setPreset] = useState<"balanced" | "custom">("balanced");
  const balancedWeights = (view.presets.balanced ?? Object.values(view.presets)[0])?.weights ?? {};
  const contested = view.verdict?.contested ?? [];
  const [custom, setCustom] = useState<Record<string, number>>(() => Object.fromEntries(contested.map((k) => [k, Math.max(1, Math.round((balancedWeights[k] ?? 0.2) * 10))])));
  const weights = preset === "custom" ? custom : balancedWeights;
  const label = preset === "custom" ? "Your" : "Balanced";

  const source = useMemo(() => toFightSource(view), [view]);
  const decision = view.verdict ? decide(view.verdict, weights) : null;
  const all = useMemo(() => (view.verdict ? decideAll(view.verdict, view.presets) : {}), [view]);
  const balanced = Object.values(all)[0];

  const nav: NavItem[] = [
    judged ? { id: "fight", label: "The fight" } : { id: "live", label: live ? "Live run" : "The run" },
    ...(judged ? [{ id: "results", label: "Results" }] : []),
    { id: "evidence", label: "Evidence", count: view.claims.length },
    ...(judged ? [{ id: "behind", label: "Behind the fight" }] : []),
    { id: "disk", label: "The disk" },
    ...(judged && !view.fork ? [{ id: "whatif", label: "What if…?", count: view.forks.filter((f) => f.status !== "failed").length || undefined }] : []),
    ...(judged ? [{ id: "built", label: "How it's built" }] : []),
  ];

  return (
    <main className={`wrap ${styles.page2}`}>
      <SectionNav items={nav} />
      <div className={styles.content}>
        {view.fork && <ForkBanner view={view} />}
        <header className={styles.titleRow}>
          <div>
            <p className={styles.kicker}>{view.category}</p>
            <h1 className="display">
              <span className="redText">{view.a}</span> <span className={styles.vs}>vs</span> <span className="blueText">{view.b}</span>
            </h1>
            {view.run_by && <RunByChip view={view} />}
          </div>
          {live ? (
            <span className={styles.liveBadge}>
              <i aria-hidden /> {LIVE_LABEL[view.status]}
            </span>
          ) : view.status === "failed" ? (
            <span className={styles.metaPill}>{LIVE_LABEL.failed}</span>
          ) : (
            balanced && <span className={styles.metaPill}>{balanced.winner === "draw" ? "Balanced card: draw" : `${sideName(view, balanced.winner)} wins`}</span>
          )}
        </header>

        {judged && source && decision ? (
          <section id="fight" className={styles.section} aria-label="The fight">
            <FightStage source={source} weights={weights} presetLabel={label} />
            <div className={styles.toolbar}>
              <div className={styles.segmented} role="radiogroup" aria-label="Priorities">
                {(["balanced", "custom"] as const).map((k) => (
                  <button key={k} role="radio" aria-checked={preset === k} className={preset === k ? styles.segOn : undefined} onClick={() => setPreset(k)}>
                    {k === "balanced" ? "Balanced" : "Custom"}
                  </button>
                ))}
              </div>
              <Share view={view} />
            </div>
          </section>
        ) : (
          <section id="live" className={`${styles.section} ${styles.liveHero}`} aria-live="polite">
            <p className="display">{LIVE_LABEL[view.status] ?? "Live"}</p>
            <p className="muted">
              {view.status === "failed"
                ? "The run ended before a verdict. Everything the agents wrote is still on the disk below."
                : "The agents are working on the disk right now. Claims appear as they're validated; the fight plays the moment the judge's card is in."}
            </p>
            <BehindTheFight view={view} live={live} />
          </section>
        )}

        {judged && decision && (
          <section id="results" className={styles.section}>
            <h2 className={`display ${styles.h2}`}>Results</h2>
            <Results view={view} weights={weights} label={label} decision={decision} balanced={balanced} preset={preset} custom={custom} setCustom={(c) => (setCustom(c), setPreset("custom"))} />
          </section>
        )}

        <section id="evidence" className={styles.section}>
          <h2 className={`display ${styles.h2}`}>
            Evidence <span className={styles.h2Count}>{view.claims.length}</span>
          </h2>
          <EvidenceBrowser view={view} />
        </section>

        {judged && (
          <section id="behind" className={styles.section}>
            <h2 className={`display ${styles.h2}`}>Behind the fight</h2>
            <BehindTheFight view={view} live={false} />
          </section>
        )}

        <section id="disk" className={styles.section}>
          <h2 className={`display ${styles.h2}`}>The disk</h2>
          <DiskExplorer view={view} />
        </section>

        {judged && !view.fork && (
          <section id="whatif" className={styles.section}>
            <WhatIf view={view} />
          </section>
        )}

        {judged && (
          <section id="built" className={styles.section}>
            <HowBuilt />
          </section>
        )}

        <Correction disk={view.disk} />
      </div>
    </main>
  );
}

/** "Run by @login" — shown only for people who opted in ("Show my GitHub name on fights I run"). */
function RunByChip({ view }: { view: MatchupView }) {
  const r = view.run_by!;
  const inner = (
    <>
      {r.avatar && <img src={r.avatar} alt="" width={24} height={24} />}
      <span>
        {view.fork ? "What-if by" : "Run by"} <b>@{r.login}</b>
      </span>
    </>
  );
  return r.profile ? (
    <a className={styles.runBy} href={r.profile} target="_blank" rel="noopener noreferrer">
      {inner}
    </a>
  ) : (
    <span className={styles.runBy}>{inner}</span>
  );
}
