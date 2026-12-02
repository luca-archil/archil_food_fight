"use client";
/** Ring, ropes, corner posts, top spotlight with a hazy cone, dust motes. No interaction, just the set. */
import { SpotLight, Sparkles } from "@react-three/drei";
import { useMemo } from "react";
import * as THREE from "three";

const RING = 5.2; // canvas width (m)
const H = 0.6; // apron height
const POST = RING / 2 - 0.1;

export function Arena({ red, blue }: { red: string; blue: string }) {
  const target = useMemo(() => {
    const o = new THREE.Object3D();
    o.position.set(0, H, 0);
    return o;
  }, []);

  return (
    <group>
      {/* arena floor + ring apron */}
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[60, 60]} />
        <meshStandardMaterial color="#0d0c10" roughness={0.95} />
      </mesh>
      <mesh position={[0, H / 2, 0]} receiveShadow castShadow>
        <boxGeometry args={[RING + 0.4, H, RING + 0.4]} />
        <meshStandardMaterial color="#17151b" roughness={0.8} />
      </mesh>
      {/* canvas */}
      <mesh position={[0, H + 0.005, 0]} rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[RING, RING]} />
        <meshStandardMaterial color="#d8d0c0" roughness={0.9} />
      </mesh>
      {/* corner posts: red back-left, blue back-right, neutral at the front */}
      {(
        [
          [-POST, -POST, red],
          [POST, -POST, blue],
          [-POST, POST, "#e7e2d8"],
          [POST, POST, "#e7e2d8"],
        ] as const
      ).map(([x, z, c], i) => (
        <group key={i} position={[x, H, z]}>
          <mesh position={[0, 0.65, 0]} castShadow>
            <cylinderGeometry args={[0.06, 0.06, 1.3, 16]} />
            <meshStandardMaterial color="#2a2830" metalness={0.6} roughness={0.35} />
          </mesh>
          <mesh position={[0, 0.75, 0]}>
            <boxGeometry args={[0.2, 1.05, 0.2]} />
            <meshStandardMaterial color={c} emissive={c} emissiveIntensity={c === "#e7e2d8" ? 0.05 : 0.6} roughness={0.5} />
          </mesh>
        </group>
      ))}
      {/* ropes: 3 per side */}
      {[0.45, 0.8, 1.15].map((y) =>
        (
          [
            [0, -POST, 0],
            [0, POST, 0],
            [-POST, 0, Math.PI / 2],
            [POST, 0, Math.PI / 2],
          ] as const
        ).map(([x, z, ry], j) => (
          <mesh key={`${y}-${j}`} position={[x, H + y, z]} rotation={[0, ry, Math.PI / 2]}>
            <cylinderGeometry args={[0.022, 0.022, RING - 0.2, 8]} />
            <meshStandardMaterial color={j === 2 ? red : j === 3 ? blue : "#efe9df"} roughness={0.45} emissive={j === 2 ? red : j === 3 ? blue : "#000"} emissiveIntensity={j >= 2 ? 0.25 : 0} />
          </mesh>
        )),
      )}

      {/* lighting: one hard top spot with a volumetric cone (the "haze"), a dim fill, a cool rim */}
      <primitive object={target} />
      <SpotLight
        position={[0, 7.5, 0.6]}
        target={target}
        angle={0.5}
        penumbra={0.55}
        intensity={140}
        distance={14}
        attenuation={7}
        anglePower={4}
        opacity={0.35}
        color="#fff1d6"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-radius={6}
      />
      <hemisphereLight args={["#3a3550", "#0b0a0d", 0.35]} />
      <directionalLight position={[-4, 3, -5]} intensity={0.6} color={red} />
      <directionalLight position={[4, 3, -5]} intensity={0.6} color={blue} />
      <Sparkles count={80} scale={[4, 4, 4]} position={[0, H + 2.2, 0]} size={2.2} speed={0.25} opacity={0.35} color="#fff1d6" />
      {/* overhead lamp housing (blooms) */}
      <mesh position={[0, 7.6, 0.6]}>
        <cylinderGeometry args={[0.35, 0.5, 0.25, 24]} />
        <meshStandardMaterial color="#fff1d6" emissive="#fff1d6" emissiveIntensity={4} toneMapped={false} />
      </mesh>
    </group>
  );
}

export const RING_FLOOR = H;
