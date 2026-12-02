"use client";
/** Share a fight (or a what-if): copy the link, download the verdict card, or open an X post. */
import { useState } from "react";
import { sideName } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

export function Share({ view }: { view: MatchupView }) {
  const [copied, setCopied] = useState(false);
  if (!view.verdict) return null;
  const path = view.fork ? `/m/${view.disk}/f/${view.fork.name}` : `/m/${view.disk}`;
  const card = (layout: "landscape" | "portrait") => `/api/card/${view.disk}?layout=${layout}${view.fork ? `&fork=${view.fork.name}` : ""}&download=1`;
  const winner = view.winner ? sideName(view, view.winner) : "";
  const text = view.fork
    ? `What if… "${view.fork.instruction}" — ${view.a} vs ${view.b}: ${view.fork.flipped ? `the verdict flipped to ${winner}` : `${winner} still wins`} 🥊`
    : `${view.a} vs ${view.b}: AI agents argued it out with receipts and ${winner} took the belt 🥊`;
  const url = typeof window !== "undefined" ? `${window.location.origin}${path}` : path;
  const xHref = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className={styles.share} aria-label="Share this fight">
      <button className={styles.ghostBtn} onClick={copy} aria-live="polite">
        {copied ? "Link copied" : "Copy link"}
      </button>
      <a className={styles.ghostBtn} href={card("landscape")} download>
        Card (wide)
      </a>
      <a className={styles.ghostBtn} href={card("portrait")} download>
        Card (portrait)
      </a>
      <a className={styles.ghostBtn} href={xHref} target="_blank" rel="noopener noreferrer">
        Post on X
      </a>
    </div>
  );
}
