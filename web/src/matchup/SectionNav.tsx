"use client";
/**
 * "On this page": a sticky sidebar on desktop, a sticky "Jump to" menu on phones. Highlights the section in view
 * (IntersectionObserver) and jumps on click — smooth, or instant with reduced motion.
 */
import { useEffect, useState } from "react";
import styles from "./matchup.module.css";

export type NavItem = { id: string; label: string; count?: number };

export function SectionNav({ items }: { items: NavItem[] }) {
  const [active, setActive] = useState(items[0]?.id);
  const [open, setOpen] = useState(false);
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

  const go = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    setActive(id);
    setOpen(false);
    history.replaceState(null, "", `#${id}`);
  };
  const current = items.find((i) => i.id === active) ?? items[0];

  return (
    <>
      <nav className={styles.sideNav} aria-label="On this page">
        <p className={styles.sideNavTitle}>On this page</p>
        <ol>
          {items.map((i) => (
            <li key={i.id}>
              <a href={`#${i.id}`} aria-current={active === i.id ? "location" : undefined} className={active === i.id ? styles.sideOn : undefined} onClick={(e) => (e.preventDefault(), go(i.id))}>
                <span>{i.label}</span>
                {i.count !== undefined && <em>{i.count}</em>}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className={styles.jumpBar}>
        <button className={styles.jumpBtn} aria-expanded={open} aria-controls="jump-menu" onClick={() => setOpen((o) => !o)}>
          <span className="muted">Jump to</span> <b>{current?.label}</b> <span aria-hidden>▾</span>
        </button>
        {open && (
          <ol id="jump-menu" className={styles.jumpMenu}>
            {items.map((i) => (
              <li key={i.id}>
                <a href={`#${i.id}`} aria-current={active === i.id ? "location" : undefined} onClick={(e) => (e.preventDefault(), go(i.id))}>
                  {i.label}
                  {i.count !== undefined && <em>{i.count}</em>}
                </a>
              </li>
            ))}
          </ol>
        )}
      </div>
    </>
  );
}
