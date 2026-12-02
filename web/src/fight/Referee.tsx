"use client";
/**
 * The referee = the judge agent. Same rig as the boxers (no referee clips in the Mixamo set), posed procedurally:
 * each upper arm is aimed at a target direction (in the ref's own space) and eased there every frame.
 *
 *   neutral      arms down by the sides
 *   point-a/b    arm out towards the round winner (a = red, stage left)
 *   point-both   both arms out: an even round
 *   raise-a/b    the winner's arm straight up — the decision
 */
import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { findBone, MODEL_URL } from "./Boxer";

export type RefPose = "neutral" | "point-a" | "point-b" | "point-both" | "raise-a" | "raise-b";

const HEIGHT = 1.85;
// Arm directions in the ref's space (he faces +Z, the camera). His right arm is on -X: the red corner's side.
const DOWN = { r: new THREE.Vector3(-0.22, -0.97, 0.08), l: new THREE.Vector3(0.22, -0.97, 0.08) };
const POINT = { r: new THREE.Vector3(-0.88, 0.12, 0.45), l: new THREE.Vector3(0.88, 0.12, 0.45) };
const RAISE = { r: new THREE.Vector3(-0.32, 0.94, 0.1), l: new THREE.Vector3(0.32, 0.94, 0.1) };

function targets(pose: RefPose) {
  switch (pose) {
    case "point-a": return { r: POINT.r, l: DOWN.l };
    case "point-b": return { r: DOWN.r, l: POINT.l };
    case "point-both": return { r: POINT.r, l: POINT.l };
    case "raise-a": return { r: RAISE.r, l: DOWN.l };
    case "raise-b": return { r: DOWN.r, l: RAISE.l };
    default: return DOWN;
  }
}

export function Referee({ pose, position, fontFamily }: { pose: RefPose; position: [number, number, number]; fontFamily: string }) {
  const { scene } = useGLTF(MODEL_URL);
  const root = useRef<THREE.Group>(null);

  const { model, scale, lift } = useMemo(() => {
    const model = cloneSkinned(scene) as THREE.Group;
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model, true);
    const scale = HEIGHT / box.getSize(new THREE.Vector3()).y;
    // Both meshes (shell + the dark "joints" mesh — the Beta bot's waist is a joint piece) are painted in one shared
    // bind-pose body space, so the shirt runs unbroken from belt to collar.
    // Body bounds measured in exactly the space the shader sees (bind-pose positions × mesh matrix).
    const meshes: THREE.SkinnedMesh[] = [];
    model.traverse((o) => void ((o as THREE.SkinnedMesh).isMesh && meshes.push(o as THREE.SkinnedMesh)));
    const body = new THREE.Box3();
    for (const m of meshes) {
      m.geometry.computeBoundingBox();
      body.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld));
    }
    for (const mesh of meshes) {
      mesh.castShadow = true;
      const joints = /joint/i.test(mesh.name);
      mesh.material = refOutfit(mesh.matrixWorld.clone(), body, joints ? "#1a191f" : "#d9d6cf");
    }
    return { model, scale, lift: -box.min.y * scale };
  }, [scene]);

  const arms = useRef<{ bone: THREE.Bone; tip: THREE.Bone; rest: THREE.Quaternion; side: "r" | "l"; dir: THREE.Vector3 }[]>([]);
  useLayoutEffect(() => {
    arms.current = (["r", "l"] as const).flatMap((side) => {
      const name = side === "r" ? "Right" : "Left";
      const bone = findBone(model, new RegExp(`${name}Arm$`));
      const tip = findBone(model, new RegExp(`${name}ForeArm$`));
      return bone && tip ? [{ bone, tip, rest: bone.quaternion.clone(), side, dir: DOWN[side].clone() }] : [];
    });
  }, [model]);

  const tmp = useMemo(() => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), q: new THREE.Quaternion(), pq: new THREE.Quaternion(), wq: new THREE.Quaternion(), rq: new THREE.Quaternion() }), []);
  useFrame((state, dt) => {
    if (!root.current) return;
    const goal = targets(pose);
    // slight idle sway so he isn't a statue
    root.current.rotation.y = Math.sin(state.clock.elapsedTime * 0.7) * 0.05;
    root.current.getWorldQuaternion(tmp.rq);
    for (const arm of arms.current) {
      arm.dir.lerp(goal[arm.side], 1 - Math.exp(-dt * 7)).normalize();
      // start from the rest pose, measure where the arm points, rotate it (in world space) onto the target
      arm.bone.quaternion.copy(arm.rest);
      arm.bone.updateWorldMatrix(true, true);
      const from = arm.tip.getWorldPosition(tmp.a).sub(arm.bone.getWorldPosition(tmp.b)).normalize();
      const to = arm.dir.clone().applyQuaternion(tmp.rq);
      tmp.q.setFromUnitVectors(from, to);
      arm.bone.getWorldQuaternion(tmp.wq).premultiply(tmp.q);
      arm.bone.parent!.getWorldQuaternion(tmp.pq).invert();
      arm.bone.quaternion.copy(tmp.pq.multiply(tmp.wq));
    }
  });

  return (
    <group position={position}>
      <group ref={root}>
        <group scale={scale} position={[0, lift, 0]}>
          <primitive object={model} />
        </group>
      </group>
    </group>
  );
}

/**
 * Referee outfit painted onto the body itself (so it bends with him): black trousers, a black-and-white striped
 * shirt with short sleeves, bare head and arms. Works in the mesh's bind-pose (pre-skinning) space, so the stripes
 * stay glued to the torso through every pose. Bounds come from the geometry (quantized positions are normalized).
 */
function refOutfit(meshToBody: THREE.Matrix4, body: THREE.Box3, base: string) {
  const mat = new THREE.MeshStandardMaterial({ color: base, roughness: 0.62 });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uMeshToBody = { value: meshToBody };
    sh.uniforms.uMinY = { value: body.min.y };
    sh.uniforms.uH = { value: body.max.y - body.min.y };
    sh.uniforms.uCx = { value: (body.min.x + body.max.x) / 2 };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat4 uMeshToBody;\nvarying vec3 vBody;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBody = (uMeshToBody * vec4(position, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBody;\nuniform float uMinY, uH, uCx;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float hh = (vBody.y - uMinY) / uH;           // 0 = feet, 1 = top of head
        float dx = (vBody.x - uCx) / uH;             // signed distance from the centre line
        if (hh < 0.535) {
          diffuseColor.rgb = vec3(0.045, 0.045, 0.055);                     // trousers
        } else if (hh < 0.55) {
          diffuseColor.rgb = vec3(0.02);                                     // belt
        } else if (hh < 0.82 && abs(dx) < 0.17) {
          float stripe = step(0.5, fract(dx * 26.0 + 0.25));                 // vertical stripes
          diffuseColor.rgb = mix(vec3(0.93, 0.92, 0.9), vec3(0.04), stripe);
        }`,
      );
  };
  return mat;
}
