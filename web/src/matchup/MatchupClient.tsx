"use client";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { decide, decideAll, percentShares } from "@/lib/decide";
import { sideName, toFightSource } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import { BehindTheFight } from "./BehindTheFight";
import { Correction } from "./Correction";
import { ForkBanner, WhatIf } from "./WhatIf";
import { Share } from "./Share";
import { Deliver } from "./Deliver";
import { EvidenceBrowser } from "./EvidenceBrowser";
import { VerdictPanel } from "./VerdictPanel";
import styles from "./matchup.module.css";

const FightStage = dynamic(() => import("@/fight/FightStage"), { ssr: false, loading: () => <div className={styles.stageSkeleton}>Lacing up the gloves…</div> });

const LIVE_LABEL: Record<string, string> = { queued: "Waiting for the bell", planning: "Planner at work", researching: "Research round · live", arguing: "Rebuttal round · live", judging: "Judge deciding", failed: "This fight was stopped" };
type Tab = "scorecard" | "evidence" | "behind";

export function MatchupClient({ initial }: { initial: MatchupView }) {
  const [view, setView] = useState(initial);
  const live = !["judged", "failed"].includes(view.status);

  // Live: poll the orchestrator API (it reads events.jsonl + the file tree from the disk).
  // A stopped run keeps a slow poll so a resume (`--disk … --from …`) shows up without a reload.
  // Judged but not finished: the verdict checkpoint + run_finished are still being written — keep polling.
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
  }, [polling, live, view.status, view.disk]);

  const presetKeys = Object.keys(view.presets);
  const [preset, setPreset] = useState(presetKeys.includes("balanced") ? "balanced" : presetKeys[0]);
  const contested = view.verdict?.contested ?? [];
  const [custom, setCustom] = useState<Record<string, number>>(() => Object.fromEntries(contested.map((k) => [k, Math.round((view.presets[preset]?.weights[k] ?? 0.2) * 10)])));
  const weights = preset === "custom" ? custom : view.presets[preset]?.weights ?? {};
  const label = preset === "custom" ? "Your" : view.presets[preset]?.label ?? preset;

  const source = useMemo(() => toFightSource(view), [view]);
  const decision = view.verdict ? decide(view.verdict, weights) : null;
  const all = useMemo(() => (view.verdict ? decideAll(view.verdict, view.presets) : {}), [view]);
  const [tab, setTab] = useState<Tab>(live ? "behind" : "scorecard");

  return (
    <main className={`wrap ${styles.main}`}>
      {view.fork && <ForkBanner view={view} />}
      <div className={styles.titleRow}>
        <div>
          <p className={styles.kicker}>{view.category}</p>
          <h1 className="display">
            <span className="redText">{view.a}</span> <span className={styles.vs}>vs</span> <span className="blueText">{view.b}</span>
          </h1>
        </div>
        <div className={styles.meta}>
          {live ? (
            <span className={styles.liveBadge}>
              <i aria-hidden /> {LIVE_LABEL[view.status]}
            </span>
          ) : view.status === "failed" ? (
            <span className={styles.metaPill}>{LIVE_LABEL.failed}</span>
          ) : (
            decision && (
              <span className={styles.metaPill}>
                {(() => {
                  const b = Object.values(all)[0];
                  return b ? (b.winner === "draw" ? "Balanced card: draw" : `${sideName(view, b.winner)} wins the balanced card`) : null;
                })()}
              </span>
            )
          )}
          <span className="mono muted" title="Archil disk this fight lives on">
            {view.disk}
          </span>
        </div>
      </div>

      {source && decision ? (
        <>
          <FightStage source={source} weights={weights} presetLabel={label} />
          <div className={styles.presetBar} role="radiogroup" aria-label="Priorities">
            <span className={styles.presetLabel}>Priorities</span>
            {presetKeys.map((k) => {
              const d = all[k];
              const flips = d && d.winner !== all[presetKeys[0]]?.winner;
              return (
                <button key={k} role="radio" aria-checked={preset === k} className={`${styles.preset} ${preset === k ? styles.presetOn : ""}`} onClick={() => setPreset(k)}>
                  {view.presets[k].label}
                  {flips && <em className={styles.flipDot} title={`Flips to ${sideName(view, d.winner)}`} />}
                </button>
              );
            })}
            <button role="radio" aria-checked={preset === "custom"} className={`${styles.preset} ${preset === "custom" ? styles.presetOn : ""}`} onClick={() => setPreset("custom")}>
              Custom
            </button>
          </div>
          <BalancedNote view={view} />
          <Share view={view} />
        </>
      ) : (
        <section className={styles.liveHero} aria-live="polite">
          <p className="display">{LIVE_LABEL[view.status] ?? "Live"}</p>
          <p className="muted">
            {view.status === "failed"
              ? "The run ended before a verdict. Everything the agents wrote is still on the disk below."
              : "The agents are working on the disk right now. Claims appear as they're validated; the fight plays the moment the judge's card is in."}
          </p>
        </section>
      )}

      <div className={styles.tabs} role="tablist" aria-label="Fight details">
        {(
          [
            ["scorecard", "Scorecard", !!view.verdict],
            ["evidence", `Evidence (${view.claims.length})`, true],
            ["behind", live ? "Live run" : "Behind the fight", true],
          ] as const
        )
          .filter(([, , ok]) => ok)
          .map(([k, t]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={`${styles.tab} ${tab === k ? styles.tabOn : ""}`} onClick={() => setTab(k)}>
              {t}
            </button>
          ))}
      </div>

      <div role="tabpanel">
        {tab === "scorecard" && view.verdict && decision && (
          <VerdictPanel view={view} weights={weights} label={label} decision={decision} all={all} preset={preset} custom={custom} setCustom={(c) => (setCustom(c), setPreset("custom"))} />
        )}
        {tab === "evidence" && <EvidenceBrowser view={view} />}
        {tab === "behind" && <BehindTheFight view={view} live={live} />}
      </div>

      {!view.fork && view.status === "judged" && <WhatIf view={view} />}
      {view.status === "judged" && <Deliver view={view} />}

      <Correction disk={view.disk} />
    </main>
  );
}

/** What "Balanced" means for this fight: the weights its planner set for the focus, biggest first, and why. */
function BalancedNote({ view }: { view: MatchupView }) {
  const b = view.presets.balanced;
  const contested = view.verdict?.contested ?? [];
  if (!b || !contested.length) return null;
  const pct = percentShares(contested, b.weights);
  const names = Object.fromEntries(view.criteria.map((c) => [c.key, c.name]));
  const tailored = b.source === "planner" || b.source === "reweigh";
  // Criteria the weights cover but the judge couldn't score in this fight: their weight is spread over the rest,
  // and the planner's "why" may still mention them (e.g. "the room matters little" = experience).
  const unscored = view.criteria.map((c) => c.key).filter((k) => !contested.includes(k) && (b.weights[k] ?? 0) > 0);
  return (
    <p className={styles.balancedNote}>
      <b>{tailored && view.category !== "Overall" ? `Balanced for “${view.category}”` : "Balanced (standard weights)"}:</b>{" "}
      {[...contested]
        .sort((x, y) => pct[y] - pct[x])
        .map((k) => `${names[k] ?? k} ${pct[k]}%`)
        .join(" · ")}
      {unscored.length > 0 && (
        <span className="muted">
          {" "}
          · {unscored.map((k) => names[k] ?? k).join(", ")} not scored (no usable evidence on both sides)
        </span>
      )}
      {b.why && <span className="muted"> — {b.why}</span>}
    </p>
  );
}
