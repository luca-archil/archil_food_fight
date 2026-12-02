"use client";
/** /fight-prototype: the 3D fight on the bundled sample verdict, full screen (kept for design iteration). */
import sample from "@/data/sample-verdict.json";
import FightStage from "./FightStage";

export default function FightPrototype() {
  return <FightStage source={sample} fullscreen />;
}
