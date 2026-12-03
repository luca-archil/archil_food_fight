"use client";
/**
 * The 3D fight. Two boxers (the restaurants) and a referee (the judge agent) play out a verdict:
 * intro → per round: round card → both corners say their best claim → the round winner lands the punch → the ref
 * points at the winner and reads the judge's call → closing → knockout → the ref raises the winner's arm.
 *
 * `weights` (the selected preset) only changes the decision: switching presets at the end swaps the winner in place
 * instead of replaying. `mode="attract"` is the ambient home-page version: no HUD, no director, slow camera drift.
 */
import { Html, SoftShadows } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Arena, RING_FLOOR } from "./Arena";
import { Boxer, type Cue } from "./Boxer";
import { Referee, type RefPose } from "./Referee";
import { buildScript, readSeconds, type Clip, type FightScript, type Line, type SampleVerdict, type Side } from "./script";
import styles from "./fight.module.css";

const RED = "#dc2626";
const BLUE = "#2563eb";
const GAP = 0.47; // half the distance between the fighters (tuned so the punch reaches)
const IMPACT_S = 0.33; // punch reaches full extension at 0.33 s (measured from boxer.glb); the defender reacts here
const REF_POS: [number, number, number] = [0, RING_FLOOR, -1.05]; // upstage centre, visible between the fighters

/** Resolves after `sec` seconds, or as soon as `stop()` turns true (checked every 50 ms). */
function sleep(sec: number, stop: () => boolean) {
  return new Promise<void>((res) => {
    const t0 = performance.now();
    const tick = () => (stop() || performance.now() - t0 >= sec * 1000 ? res() : setTimeout(tick, 50));
    tick();
  });
}

type Phase = "loading" | "intro" | "round" | "talk" | "exchange" | "call" | "verdict" | "decision";
type Hud = {
  phase: Phase;
  round?: number;
  revealed: number; // rounds whose scores are shown
  speaking?: { side: Side; line: Line; key: string };
  /** the referee (the judge agent) talking */
  ref?: { text: string; key: string };
  refPose: RefPose;
};

type Props = {
  source: SampleVerdict;
  /** preset weights; defaults to source.weights */
  weights?: Record<string, number>;
  presetLabel?: string;
  mode?: "fight" | "attract";
  /** fill the viewport (standalone page) instead of the parent box */
  fullscreen?: boolean;
  autoplay?: boolean;
};

export default function FightStage({ source, weights, presetLabel = "Balanced", mode = "fight", fullscreen, autoplay = true }: Props) {
  const script = useMemo(() => buildScript(source, weights), [source, weights]);
  const scriptRef = useRef(script);
  scriptRef.current = script;
  const attract = mode === "attract";

  const [fontFamily, setFontFamily] = useState<string | null>(null);
  const [cues, setCues] = useState<Record<Side, Cue>>({ a: { clip: "idle", id: 0 }, b: { clip: "idle", id: 0 } });
  const [hud, setHud] = useState<Hud>({ phase: "loading", revealed: 0, refPose: "neutral" });
  const [ready, setReady] = useState(false);
  const [run, setRun] = useState(autoplay ? 1 : 0);
  const skip = useRef(false);
  const flash = useRef<{ side: Side; t: number } | null>(null);
  const cueId = useRef(0);
  const markReady = useCallback(() => setReady(true), []);

  // The trunks/shirt textures are drawn on a canvas, so the display font must be loaded first.
  useEffect(() => {
    const fam = getComputedStyle(document.documentElement).getPropertyValue("--font-display").trim() || "sans-serif";
    document.fonts.load(`800 100px ${fam}`).finally(() => setFontFamily(fam));
  }, []);

  // What each boxer is currently playing, so the final tableau never re-cues a clip that's already running
  // (re-cueing "knockout" made the loser fall a second time when the winner celebrated).
  const playing = useRef<Record<Side, Clip>>({ a: "idle", b: "idle" });
  const cue = useCallback((side: Side, clip: Clip) => {
    cueId.current += 1;
    const id = cueId.current;
    playing.current[side] = clip;
    setCues((c) => ({ ...c, [side]: { clip, id } }));
  }, []);
  const ensure = useCallback((side: Side, clip: Clip) => playing.current[side] !== clip && cue(side, clip), [cue]);

  /** Final tableau (reduced motion, end of the finale, preset changes after the fight). Never replays a fall. */
  const showDecision = useCallback(
    (s: FightScript) => {
      const { winner } = s.decision;
      if (winner === "draw") {
        ensure("a", "idle");
        ensure("b", "idle");
        setHud({ phase: "decision", revealed: s.exchanges.length, refPose: "point-both" });
        return;
      }
      const loser: Side = winner === "a" ? "b" : "a";
      ensure(loser, "knockout");
      ensure(winner, "victory");
      setHud({ phase: "decision", revealed: s.exchanges.length, refPose: `raise-${winner}` });
    },
    [ensure],
  );

  /**
   * The final blow: both standing → winner punches → loser goes down once → ref announces → arm raised.
   * Used at the end of the fight, after "Skip to decision", and when a priority change flips the winner
   * (`fromTableau`: the old loser gets back up first). A newer call (or a replay) cancels an older one.
   */
  const finaleToken = useRef(0);
  const playFinale = useCallback(
    async (fromTableau: boolean): Promise<void> => {
      const my = ++finaleToken.current;
      const alive = () => finaleToken.current === my;
      const hold = (sec: number) => sleep(sec, () => !alive());
      const s = scriptRef.current;
      const N = s.exchanges.length;
      if (s.decision.winner === "draw") {
        ensure("a", "idle");
        ensure("b", "idle");
        return showDecision(s);
      }
      const winner = s.decision.winner;
      const loser: Side = winner === "a" ? "b" : "a";
      setHud({ phase: "verdict", revealed: N, refPose: "neutral" });
      ensure(loser, "idle");
      if (fromTableau) {
        ensure(winner, "idle");
        await hold(0.7); // both back on their feet
        if (!alive()) return;
      }
      cue(winner, "punch");
      await hold(IMPACT_S);
      if (!alive()) return;
      cue(loser, "knockout");
      flash.current = { side: loser, t: performance.now() };
      await hold(1.3);
      if (!alive()) return;
      setHud({ phase: "verdict", revealed: N, refPose: "neutral", ref: { text: `And your winner… ${s.names[winner]}!`, key: `announce-${my}` } });
      await hold(2.0);
      if (!alive()) return;
      // priorities changed again mid-finale → play it for the newest winner
      if (scriptRef.current.decision.winner !== winner) return playFinale(true);
      showDecision(scriptRef.current);
    },
    [cue, ensure, showDecision],
  );

  // ---- director ----
  useEffect(() => {
    if (!ready || attract) return;
    if (run === 0) {
      setHud({ phase: "intro", revealed: 0, refPose: "neutral" });
      return;
    }
    let cancelled = false;
    skip.current = false;
    const skipped = () => cancelled || skip.current;
    const wait = (s: number) => sleep(s, skipped); // rounds: "Skip to decision" cuts these short
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const s0 = scriptRef.current;
    const { exchanges } = s0;
    const N = exchanges.length;
    const say = (text: string, key: string) => ({ text, key });

    (async () => {
      cue("a", "idle");
      cue("b", "idle");
      if (reduced) return showDecision(scriptRef.current);
      const intro = `In the red corner, ${s0.names.a}. In the blue corner, ${s0.names.b}. ${N} rounds, receipts only. Fight!`;
      setHud({ phase: "intro", revealed: 0, refPose: "neutral", ref: say(intro, "intro") });
      await wait(readSeconds(intro));
      for (const ex of exchanges) {
        if (skipped()) break;
        setHud({ phase: "round", round: ex.round, revealed: ex.round - 1, refPose: "neutral" });
        await wait(1.1);
        // Trash talk: each corner says its best claim for the round, long enough to read, then the punch.
        for (const [i, { side, line }] of ex.lines.entries()) {
          if (skipped()) break;
          setHud({ phase: "talk", round: ex.round, revealed: ex.round - 1, refPose: "neutral", speaking: { side, line, key: `${ex.round}-${i}` } });
          await wait(readSeconds(line.jab));
        }
        if (skipped()) break;
        setHud({ phase: "exchange", round: ex.round, revealed: ex.round - 1, refPose: "neutral" });
        if (ex.attacker) {
          const def: Side = ex.attacker === "a" ? "b" : "a";
          cue(ex.attacker, "punch");
          await wait(IMPACT_S);
          if (skipped()) break;
          cue(def, "hit");
          flash.current = { side: def, t: performance.now() };
        } else {
          cue("a", "punch");
          await wait(0.12);
          cue("b", "punch");
          await wait(IMPACT_S - 0.12);
        }
        await wait(0.5);
        if (skipped()) break;
        // The ref (judge agent) calls the round: points at the winner and reads the judge's ref_call.
        setHud({ phase: "call", round: ex.round, revealed: ex.round, refPose: ex.attacker ? `point-${ex.attacker}` : "point-both", ref: say(ex.refCall, `call-${ex.round}`) });
        await wait(readSeconds(ex.refCall));
      }
      if (cancelled) return;
      // Skip jumps straight to the final blow; otherwise the ref reads the closing line first.
      const closing = scriptRef.current.refClosing;
      if (!skip.current && closing) {
        setHud({ phase: "verdict", revealed: N, refPose: "neutral", ref: say(closing, "closing") });
        await wait(readSeconds(closing));
        if (cancelled) return;
      }
      await playFinale(false); // always plays out, even after "Skip to decision"
    })();
    return () => {
      cancelled = true;
      finaleToken.current++; // a replay cancels a finale in flight
    };
  }, [ready, run, attract, cue, ensure, showDecision, playFinale]);

  // Priorities changed after the decision and the winner flipped: play the finale for the new winner
  // (stand up → punch → one knockout → celebrate). Same winner: nothing moves. Reduced motion: final tableau only.
  const shownWinner = useRef<string | null>(null);
  useEffect(() => {
    if (hud.phase !== "decision") return;
    const w = script.decision.winner;
    const changed = shownWinner.current !== null && shownWinner.current !== w;
    shownWinner.current = w;
    if (!changed) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) showDecision(script);
    else void playFinale(true);
  }, [script, hud.phase, showDecision, playFinale]);

  const winnerName = script.decision.winner === "draw" ? "Draw" : script.names[script.decision.winner];
  const current = hud.round ? script.exchanges[hud.round - 1] : undefined;
  const focusX = !attract && (hud.phase === "verdict" || hud.phase === "decision") && script.decision.winner !== "draw" ? (script.decision.winner === "a" ? 0.45 : -0.45) : 0;
  const started = run > 0;

  return (
    <section
      className={`${styles.page} ${fullscreen ? styles.fullscreen : ""} ${attract ? styles.attract : ""}`}
      data-phase={hud.phase}
      data-round={hud.round ?? 0}
      data-revealed={hud.revealed}
      data-cue-a={`${cues.a.clip}#${cues.a.id}`}
      data-cue-b={`${cues.b.clip}#${cues.b.id}`}
      aria-label={`${script.names.a} versus ${script.names.b}: fight replay`}
    >
      <div className={styles.stage}>
        {fontFamily && (
          <Canvas shadows dpr={[1, 2]} camera={{ fov: 35, near: 0.1, far: 60, position: [0, 2.2, 6] }} gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, preserveDrawingBuffer: typeof navigator !== "undefined" && navigator.webdriver }}>
            <color attach="background" args={["#07070a"]} />
            <fog attach="fog" args={["#07070a", 7, 20]} />
            <SoftShadows size={18} samples={12} focus={0.6} />
            <CameraRig focusX={focusX} drift={attract} />
            <Suspense fallback={null}>
              <Arena red={RED} blue={BLUE} />
              <Boxer color={RED} name={script.names.a} fontFamily={fontFamily} cue={cues.a} position={[-GAP, RING_FLOOR, 0]} rotationY={Math.PI / 2} />
              <Boxer color={BLUE} name={script.names.b} fontFamily={fontFamily} cue={cues.b} position={[GAP, RING_FLOOR, 0]} rotationY={-Math.PI / 2} />
              <Referee pose={hud.refPose} position={REF_POS} fontFamily={fontFamily} />
              <ImpactLight flash={flash} />
              {!attract && hud.speaking && (
                <Html position={[hud.speaking.side === "a" ? -GAP : GAP, RING_FLOOR + 1.8, 0]} zIndexRange={[20, 10]} style={{ pointerEvents: "none" }}>
                  <figure key={hud.speaking.key} className={`${styles.bubble} ${hud.speaking.side === "a" ? styles.bubbleA : styles.bubbleB}`} aria-live="polite">
                    <blockquote>{hud.speaking.line.jab}</blockquote>
                    {hud.speaking.line.source && <figcaption>{hud.speaking.line.source}</figcaption>}
                  </figure>
                </Html>
              )}
              {!attract && hud.ref && (
                <Html position={[REF_POS[0], RING_FLOOR + 1.88, REF_POS[2]]} zIndexRange={[20, 10]} style={{ pointerEvents: "none" }}>
                  <figure key={hud.ref.key} className={`${styles.bubble} ${styles.bubbleRef}`} aria-live="polite">
                    <span className={styles.refTag}>Ref</span>
                    <blockquote>{hud.ref.text}</blockquote>
                  </figure>
                </Html>
              )}
              <Ready onReady={markReady} />
            </Suspense>
            <EffectComposer multisampling={4}>
              <Bloom luminanceThreshold={0.85} luminanceSmoothing={0.2} intensity={0.9} mipmapBlur />
              <Vignette offset={0.25} darkness={0.85} />
            </EffectComposer>
          </Canvas>
        )}
      </div>

      {!attract && (
        <>
          <header className={`${styles.bill} ${fullscreen ? "" : styles.billCompact}`}>
            <div className={`${styles.corner} ${styles.red}`}>
              <span className={styles.cornerTag}>Red corner</span>
              <span className={styles.fighter}>{script.names.a}</span>
            </div>
            <span className={styles.vs} aria-hidden>
              vs
            </span>
            <div className={`${styles.corner} ${styles.blue}`}>
              <span className={styles.cornerTag}>Blue corner</span>
              <span className={styles.fighter}>{script.names.b}</span>
            </div>
          </header>

          {hud.phase === "loading" && <p className={styles.loading}>Lacing up the gloves…</p>}

          {!started && ready && (
            <button className={styles.play} onClick={() => setRun(1)}>
              Watch the fight
            </button>
          )}

          {hud.phase === "round" && current && (
            <div className={styles.roundCard} key={current.round} aria-live="polite">
              <span>Round {current.round}</span>
              <strong>{current.name}</strong>
            </div>
          )}

          {hud.phase === "decision" && (
            <div className={styles.decision} aria-live="polite">
              <span className={styles.decisionTag}>{script.decision.winner === "draw" ? "Split decision" : "Winner"}</span>
              <strong className={script.decision.winner === "b" ? styles.blueText : script.decision.winner === "a" ? styles.redText : undefined}>{winnerName}</strong>
              <span className={styles.decisionScore}>
                {presetLabel} card {script.decision.a.toFixed(2)} – {script.decision.b.toFixed(2)}
              </span>
            </div>
          )}

          <footer className={styles.footer}>
            <ol className={styles.card} aria-label="Scorecard">
              {script.exchanges.map((ex) => {
                const shown = ex.round <= hud.revealed;
                return (
                  <li key={ex.key} className={`${styles.cell} ${hud.round === ex.round && hud.phase !== "decision" && hud.phase !== "verdict" ? styles.live : ""}`}>
                    <span className={styles.cellName}>
                      <span className={styles.full}>{ex.name}</span>
                      <span className={styles.short} aria-hidden>
                        {ex.short}
                      </span>
                    </span>
                    <span className={styles.cellScore}>
                      {shown ? (
                        <>
                          <b className={ex.a > ex.b ? styles.redText : undefined}>{ex.a}</b>–<b className={ex.b > ex.a ? styles.blueText : undefined}>{ex.b}</b>
                        </>
                      ) : (
                        "–"
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
            <div className={styles.controls}>
              {started && hud.phase !== "decision" && hud.phase !== "verdict" && (
                <button className={styles.ghost} onClick={() => (skip.current = true)}>
                  Skip to decision
                </button>
              )}
              <button className={styles.replay} onClick={() => setRun((r) => r + 1)} disabled={!ready}>
                {started ? "Replay" : "Start"}
              </button>
            </div>
          </footer>
        </>
      )}
    </section>
  );
}

/**
 * Frame both fighters at any aspect ratio: pull the camera back until the ring width fits. `focusX` pans gently
 * (towards the knockout at the decision); `drift` slowly orbits (attract mode). Reduced motion: no drift, pans jump.
 */
function CameraRig({ focusX, drift }: { focusX: number; drift?: boolean }) {
  const { camera, size } = useThree();
  const frame = useRef({ dist: 6, lookY: 1.6, x: 0 });
  const reduced = useMemo(() => typeof window !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    const aspect = size.width / size.height;
    const portrait = aspect < 0.8;
    cam.fov = portrait ? 50 : 35;
    cam.updateProjectionMatrix();
    const halfWidth = portrait ? 1.3 : 1.9; // metres that must stay in frame either side of centre
    const tanV = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    frame.current.dist = Math.max(portrait ? 3.4 : 4.7, halfWidth / (tanV * aspect));
    frame.current.lookY = RING_FLOOR + (portrait ? 0.95 : 1.05);
  }, [camera, size]);
  useFrame((state, dt) => {
    const f = frame.current;
    f.x = reduced ? focusX : THREE.MathUtils.damp(f.x, focusX, 1.6, dt);
    const orbit = drift && !reduced ? Math.sin(state.clock.elapsedTime * 0.12) * 0.35 : 0;
    camera.position.set(f.x + Math.sin(orbit) * f.dist, f.lookY + f.dist * 0.2, Math.cos(orbit) * f.dist);
    camera.lookAt(f.x, f.lookY, 0);
  });
  return null;
}

/** A warm point light that spikes at the defender's head on impact (blooms). */
function ImpactLight({ flash }: { flash: React.MutableRefObject<{ side: Side; t: number } | null> }) {
  const light = useRef<THREE.PointLight>(null);
  useFrame(() => {
    const l = light.current;
    const f = flash.current;
    if (!l) return;
    if (!f) return void (l.intensity = 0);
    const age = (performance.now() - f.t) / 1000;
    l.position.set(f.side === "a" ? -GAP + 0.15 : GAP - 0.15, RING_FLOOR + 1.65, 0.3);
    l.intensity = age < 0.35 ? 30 * (1 - age / 0.35) : 0;
  });
  return <pointLight ref={light} color="#ffd27a" distance={3} decay={2} intensity={0} />;
}

/** Fires once the model (Suspense) has resolved. */
function Ready({ onReady }: { onReady: () => void }) {
  useEffect(() => onReady(), [onReady]);
  return null;
}
