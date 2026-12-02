"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { SampleVerdict } from "@/fight/script";
import styles from "./site.module.css";

const FightStage = dynamic(() => import("@/fight/FightStage"), { ssr: false });

export function HomeHero({ source, href }: { source: SampleVerdict | null; href?: string }) {
  return (
    <section className={styles.hero}>
      <div className={styles.heroScene} aria-hidden>
        {source && <FightStage source={source} mode="attract" />}
      </div>
      <div className={`wrap ${styles.heroCopy}`}>
        <p className={styles.kicker}>San Francisco · settled by AI agents</p>
        <h1 className="display">
          Two restaurants.
          <br />
          <span className="goldText">One verdict.</span>
        </h1>
        <p className={styles.lede}>
          Research teams of AI agents build a cited case for each side, trade rebuttals, and a judge scores every round. Pick your
          priorities and watch the decision hold — or flip.
        </p>
        <div className={styles.heroCtas}>
          {href && (
            <Link href={href} className={styles.primary}>
              Watch {source?.a} vs {source?.b}
            </Link>
          )}
          <Link href="/#start" className={styles.secondary}>
            Start a fight
          </Link>
        </div>
      </div>
    </section>
  );
}
