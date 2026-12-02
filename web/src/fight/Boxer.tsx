"use client";
/**
 * One boxer instance: a skeleton-cloned copy of /models/boxer.glb, recoloured per corner, with a canvas-texture
 * trunks band (restaurant name) bound to the hips bone, and a small animation state machine:
 *
 *   idle (loop) ──punch/hit (once)──▶ back to idle      knockout / victory (once, hold last frame)
 *
 * Every transition is a ~0.2 s crossfade. `cue` is { clip, id }: a new id re-triggers the same clip.
 */
import { useAnimations, useGLTF } from "@react-three/drei";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { Clip } from "./script";

export const MODEL_URL = "/models/boxer.glb";
const FADE = 0.2;
/** Reactions snap in: a long blend makes a hit look like it lands late. */
const REACTION_FADE = 0.08;
/**
 * Seconds to skip at the start of a clip. Measured from boxer.glb (tools/glb): the Mixamo knockout stands still for
 * its first 0.83 s before the body reacts, which read as a delay between the final punch and the fall.
 */
const START_AT: Partial<Record<Clip, number>> = { knockout: 0.7 };
const HEIGHT = 1.8; // world units (metres)
const ONE_SHOT: Clip[] = ["punch", "hit", "knockout", "victory"];
const RETURN_TO_IDLE: Clip[] = ["punch", "hit"];

export type Cue = { clip: Clip; id: number };

type Props = {
  color: string;
  name: string;
  fontFamily: string;
  cue: Cue;
  position: [number, number, number];
  rotationY: number;
};

export function Boxer({ color, name, fontFamily, cue, position, rotationY }: Props) {
  const { scene, animations } = useGLTF(MODEL_URL);
  const group = useRef<THREE.Group>(null);

  // Clone with skeleton rebinding so two instances animate independently; normalise to HEIGHT and stand on y=0.
  const { model, scale, lift } = useMemo(() => {
    const model = cloneSkinned(scene) as THREE.Group;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model, true);
    const size = box.getSize(new THREE.Vector3());
    const scale = HEIGHT / size.y;
    return { model, scale, lift: -box.min.y * scale };
  }, [scene]);

  // Per-corner materials: the shell takes the corner colour, the joints stay dark rubber.
  useMemo(() => {
    model.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const joints = /joint/i.test(mesh.name);
      mesh.material = new THREE.MeshStandardMaterial({
        color: joints ? "#1b1a1f" : color,
        roughness: joints ? 0.55 : 0.38,
        metalness: joints ? 0.2 : 0.05,
        emissive: joints ? "#000000" : color,
        emissiveIntensity: joints ? 0 : 0.08,
      });
    });
  }, [model, color]);

  // Trunks: an elliptical band parented to the hips bone so it follows every animation.
  const trunks = useMemo(() => makeTrunks(name, color, fontFamily), [name, color, fontFamily]);
  useLayoutEffect(() => {
    const hips = findBone(model, /hips$/i);
    if (!hips || !group.current) return;
    group.current.updateMatrixWorld(true);
    // Express the band in hips space: world-upright, sized in world units, sitting just below the hip joint.
    const hipsQ = hips.getWorldQuaternion(new THREE.Quaternion());
    const rootQ = group.current.getWorldQuaternion(new THREE.Quaternion());
    const hipsS = hips.getWorldScale(new THREE.Vector3());
    const at = hips.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.07, 0));
    trunks.position.copy(hips.worldToLocal(at));
    trunks.quaternion.copy(hipsQ.invert().multiply(rootQ));
    trunks.scale.set(1 / hipsS.x, 1 / hipsS.y, 1 / hipsS.z);
    hips.add(trunks);
    return () => void hips.remove(trunks);
  }, [model, trunks]);

  // ---- animation state machine ----
  useMemo(() => dampRootMotion(animations, model, "knockout", 0.2), [animations, model]);
  const { actions, mixer } = useAnimations(animations, group);
  const current = useRef<THREE.AnimationAction | null>(null);

  const play = (clip: Clip) => {
    const next = actions[clip];
    if (!next) return;
    const once = ONE_SHOT.includes(clip);
    next.reset();
    next.time = START_AT[clip] ?? 0;
    const fade = clip === "hit" || clip === "knockout" ? REACTION_FADE : FADE;
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.enabled = true;
    next.setEffectiveWeight(1);
    if (current.current && current.current !== next) next.crossFadeFrom(current.current, fade, false);
    else next.fadeIn(fade);
    next.play();
    current.current = next;
  };

  useEffect(() => {
    play(cue.clip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue.id, actions]);

  useEffect(() => {
    const onFinished = (e: { action: THREE.AnimationAction }) => {
      const clip = e.action.getClip().name as Clip;
      if (e.action === current.current && RETURN_TO_IDLE.includes(clip)) play("idle");
    };
    mixer.addEventListener("finished", onFinished);
    return () => mixer.removeEventListener("finished", onFinished);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixer, actions]);

  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      <group ref={group} scale={scale} position={[0, lift, 0]}>
        <primitive object={model} />
      </group>
    </group>
  );
}

/**
 * The Mixamo knockout throws the hips ~1 m backwards, out of frame on phones. Scale the horizontal part of the hips
 * translation (relative to frame 0) by `keep`, leaving the vertical drop intact. Clips are shared by both instances,
 * so this runs once per clip.
 */
const damped = new WeakSet<THREE.AnimationClip>();
function dampRootMotion(clips: THREE.AnimationClip[], model: THREE.Object3D, name: string, keep: number) {
  const clip = clips.find((c) => c.name === name);
  const hips = findBone(model, /hips$/i);
  if (!clip || !hips?.parent || damped.has(clip)) return;
  damped.add(clip);
  const track = clip.tracks.find((t) => t.name === `${hips.name}.position`);
  if (!track) return;
  // world up expressed in the hips' parent space
  model.updateMatrixWorld(true);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(hips.parent.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
  const v = track.values;
  const p0 = new THREE.Vector3(v[0], v[1], v[2]);
  const d = new THREE.Vector3();
  for (let i = 0; i < v.length; i += 3) {
    d.set(v[i], v[i + 1], v[i + 2]).sub(p0);
    const vertical = up.clone().multiplyScalar(d.dot(up));
    d.sub(vertical).multiplyScalar(keep).add(vertical).add(p0);
    v[i] = d.x; v[i + 1] = d.y; v[i + 2] = d.z;
  }
}

export function findBone(root: THREE.Object3D, re: RegExp): THREE.Bone | undefined {
  let hit: THREE.Bone | undefined;
  root.traverse((o) => {
    if (!hit && (o as THREE.Bone).isBone && re.test(o.name)) hit = o as THREE.Bone;
  });
  return hit;
}

/** Trunks band with the restaurant name printed on the front, as a generated canvas texture. */
function makeTrunks(name: string, color: string, fontFamily: string): THREE.Mesh {
  const W = 1024, H = 256;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d")!;
  g.fillStyle = shade(color, -0.35);
  g.fillRect(0, 0, W, H);
  // waistband + side stripes
  g.fillStyle = "#fff7ed";
  g.fillRect(0, 0, W, 34);
  g.fillStyle = "#eab308";
  g.fillRect(0, 34, W, 8);
  for (const u of [0.125, 0.375, 0.625, 0.875]) g.fillRect(W * u - 6, 42, 12, H);
  // name on the front (u = 0.5) and on both hips (u = 0.25 / 0.75): the camera mostly sees fighters in profile.
  const label = name.toUpperCase();
  let px = 96;
  g.font = `800 ${px}px ${fontFamily}`;
  while (g.measureText(label).width > W * 0.22 && px > 36) g.font = `800 ${(px -= 4)}px ${fontFamily}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.lineWidth = 9;
  g.strokeStyle = "#14110f";
  g.fillStyle = "#fff7ed";
  for (const u of [0.25, 0.5, 0.75]) {
    g.strokeText(label, W * u, H * 0.6);
    g.fillText(label, W * u, H * 0.6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  // thetaStart = -π puts u = 0.5 at +Z, the direction the Mixamo rig faces.
  const geo = new THREE.CylinderGeometry(0.175, 0.2, 0.26, 48, 1, true, -Math.PI, Math.PI * 2);
  geo.scale(1, 1, 0.78);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, side: THREE.DoubleSide }));
  mesh.castShadow = true;
  mesh.name = "trunks";
  return mesh;
}

function shade(hex: string, amt: number) {
  const c = new THREE.Color(hex);
  return "#" + c.lerp(new THREE.Color(amt < 0 ? "#000" : "#fff"), Math.abs(amt)).getHexString();
}

useGLTF.preload(MODEL_URL);
