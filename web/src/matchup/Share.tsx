"use client";
/** One "Share" menu: copy the link, download the wide/portrait verdict card, or open an X post. */
import { useEffect, useRef, useState } from "react";
import { sideName } from "@/lib/toSource";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

export function Share({ view }: { view: MatchupView }) {
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState(""); // set after mount, so server and client render the same markup
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => setOrigin(window.location.origin), []);
  if (!view.verdict) return null;

  const path = view.fork ? `/m/${view.disk}/f/${view.fork.name}` : `/m/${view.disk}`;
  const url = `${origin}${path}`;
  const card = (layout: "landscape" | "portrait") => `/api/card/${view.disk}?layout=${layout}${view.fork ? `&fork=${view.fork.name}` : ""}&download=1`;
  const winner = view.winner ? sideName(view, view.winner) : "";
  const text = view.fork
    ? `What if… "${view.fork.instruction}" — ${view.a} vs ${view.b}: ${view.fork.flipped ? `the verdict flipped to ${winner}` : `${winner} still wins`} 🥊`
    : `${view.a} vs ${view.b}: AI agents argued it out with receipts and ${winner} took the belt 🥊`;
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
    <details className={styles.menu} ref={ref}>
      <summary className={styles.menuBtn}>Share ▾</summary>
      <div className={styles.menuList} role="menu">
        <button role="menuitem" onClick={copy}>
          {copied ? "Link copied ✓" : "Copy link"}
        </button>
        <a role="menuitem" href={card("landscape")} download>
          Download card (wide)
        </a>
        <a role="menuitem" href={card("portrait")} download>
          Download card (portrait)
        </a>
        <a role="menuitem" href={xHref} target="_blank" rel="noopener noreferrer" onClick={() => ref.current?.removeAttribute("open")}>
          Post on X
        </a>
      </div>
    </details>
  );
}
