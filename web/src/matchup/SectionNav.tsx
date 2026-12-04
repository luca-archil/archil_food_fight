"use client";
/**
 * "On this page": a sticky card with an icon per section on desktop, a sticky row of chips on phones. Highlights the
 * section in view (IntersectionObserver), shows how far down the page you are, and jumps on click — smooth, or
 * instant with reduced motion.
 */
import { useEffect, useRef, useState } from "react";
import styles from "./matchup.module.css";

export type NavItem = { id: string; label: string; count?: number };

export function SectionNav({ items }: { items: NavItem[] }) {
  const [active, setActive] = useState(items[0]?.id);
  const [progress, setProgress] = useState(0);
  const chipsRef = useRef<HTMLOListElement>(null);
  const ids = items.map((i) => i.id).join(",");

  useEffect(() => {
    const els = ids.split(",").map((id) => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = els.find((el) => seen.get(el.id));
        if (first) setActive(first.id);
      },
      { rootMargin: "-25% 0px -65% 0px" }, // a section is "current" when it crosses the upper part of the screen
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ids]);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const max = document.documentElement.scrollHeight - innerHeight;
        setProgress(max > 0 ? Math.min(1, scrollY / max) : 0);
      });
    };
    onScroll();
    addEventListener("scroll", onScroll, { passive: true });
    return () => (removeEventListener("scroll", onScroll), cancelAnimationFrame(raf));
  }, []);

  // Phones: keep the current chip in view as you scroll.
  useEffect(() => {
    const row = chipsRef.current;
    const chip = row?.querySelector<HTMLElement>(`[data-id="${active}"]`);
    if (row && chip && row.offsetParent) row.scrollTo({ left: chip.offsetLeft - row.clientWidth / 2 + chip.clientWidth / 2, behavior: "smooth" });
  }, [active]);

  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setActive(id);
    history.replaceState(null, "", `#${id}`);
  };

  return (
    <>
      <nav className={styles.sideNav} aria-label="On this page">
        <div className={styles.sideNavHead}>
          <p className={styles.sideNavTitle}>On this page</p>
          <div className={styles.sideProgress} aria-hidden>
            <i style={{ transform: `scaleX(${progress})` }} />
          </div>
        </div>
        <ol>
          {items.map((i) => (
            <li key={i.id}>
              <a href={`#${i.id}`} aria-current={active === i.id ? "location" : undefined} onClick={(e) => (e.preventDefault(), go(i.id))}>
                <NavIcon id={i.id} />
                <span>{i.label}</span>
                {i.count !== undefined && <em>{i.count}</em>}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <nav className={styles.chipBar} aria-label="Jump to a section">
        <ol ref={chipsRef}>
          {items.map((i) => (
            <li key={i.id}>
              <a href={`#${i.id}`} data-id={i.id} aria-current={active === i.id ? "location" : undefined} onClick={(e) => (e.preventDefault(), go(i.id))}>
                <NavIcon id={i.id} />
                {i.label}
                {i.count !== undefined && <em>{i.count}</em>}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </>
  );
}

/** One small line icon per section (decorative). */
function NavIcon({ id }: { id: string }) {
  const paths: Record<string, React.ReactNode> = {
    fight: <path d="M8 5v14l11-7z" />,
    live: <path d="M3 12h4l3-7 4 14 3-7h4" />,
    results: (
      <>
        <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" />
        <path d="M17 6h3v2a3 3 0 0 1-3 3M7 6H4v2a3 3 0 0 0 3 3" />
      </>
    ),
    evidence: (
      <>
        <path d="M7 3h7l5 5v13H7z" />
        <path d="M14 3v5h5M10 13h6M10 17h4" />
      </>
    ),
    behind: <path d="M4 19V9M10 19V5M16 19v-7M22 19H2" />,
    disk: (
      <>
        <ellipse cx="12" cy="6" rx="8" ry="3" />
        <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
      </>
    ),
    whatif: (
      <>
        <circle cx="6" cy="5" r="2" />
        <circle cx="6" cy="19" r="2" />
        <circle cx="18" cy="8" r="2" />
        <path d="M6 7v10M18 10c0 4-12 3-12 7" />
      </>
    ),
    built: <path d="M8 8l-5 4 5 4M16 8l5 4-5 4M14 5l-4 14" />,
  };
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      {paths[id] ?? <circle cx="12" cy="12" r="3" />}
    </svg>
  );
}
