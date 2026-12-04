"use client";
/**
 * The fight's Archil disk as a Finder-style window: sidebar of places, folders you click into (icons or list), back /
 * forward / up, a path bar, and a preview pane showing what a file is and exactly what's in it.
 * Page copies and raw agent transcripts are listed but not shown (src/lib/diskMap.ts: withheld).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { about, AREAS, areaOf, withheld } from "@/lib/diskMap";
import type { MatchupView } from "@/lib/types";
import styles from "./explorer.module.css";

type DiskFile = { key: string; size: number; modified?: string };
type Item = { kind: "folder"; path: string; name: string; files: number; bytes: number; modified?: string } | { kind: "file"; path: string; name: string; file: DiskFile };
type Preview = { key: string; state: "loading" } | { key: string; state: "ok"; text: string; truncated: boolean } | { key: string; state: "error"; error: string };

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const later = (x?: string, y?: string) => (!x ? y : !y ? x : x > y ? x : y);
const lockedFolder = (p: string) => /(^|\/)snapshots$|(^|\/)log\/agents$/.test(p);

function kindOf(key: string): { label: string; icon: IconName } {
  if (withheld(key)) return /\.html?$/.test(key) ? { label: "Web page copy", icon: "page" } : { label: "Agent transcript", icon: "lockedDoc" };
  if (key.endsWith(".md")) return { label: "Markdown", icon: "doc" };
  if (key.endsWith(".jsonl")) return { label: "Log (JSON lines)", icon: "log" };
  if (key.endsWith(".json")) return { label: "JSON", icon: "json" };
  return { label: "Text", icon: "doc" };
}

/** A friendlier name for a folder, shown under/next to its real name. */
function folderNote(path: string, view: MatchupView): string | null {
  let m: RegExpMatchArray | null;
  if (!path.includes("/")) {
    const area = AREAS.find((a) => a.id === areaOf(`${path}/x`));
    return area && area.id !== "other" && area.title.toLowerCase() !== path.toLowerCase() ? area.title : null;
  }
  if ((m = path.match(/^evidence\/([ab])$/))) return `${m[1] === "a" ? view.a : view.b} · ${m[1] === "a" ? "red" : "blue"} corner`;
  if ((m = path.match(/^evidence\/[ab]\/([^/]+)$/))) return /^[ab]-p\d/.test(m[1]) ? "Profile researcher" : "Researcher";
  if (/\/snapshots$/.test(path)) return "Page copies · not shown";
  if ((m = path.match(/^forks\/([^/]+)$/))) {
    const f = view.forks.find((x) => x.name === m![1]) ?? (view.fork?.name === m[1] ? view.fork : undefined);
    return f ? `What if… ${f.instruction}` : "What-if";
  }
  if (/(^|\/)log\/agents$/.test(path)) return "Transcripts · not shown";
  if (path === "tasks/locks") return "Who claimed each task";
  if (path === "log/validation") return "Quote checks";
  return null;
}
function folderAbout(path: string): string | null {
  if (!path.includes("/")) return AREAS.find((a) => a.id === areaOf(`${path}/x`))?.blurb ?? null;
  if (/^evidence\/[ab]$/.test(path)) return "One folder per researcher who worked on this corner.";
  if (/^evidence\/[ab]\/[^/]+$/.test(path)) return "One researcher's work: its notes and claims for each task it won, the pages it fetched, and copies of those pages.";
  if (/^forks\/[^/]+$/.test(path)) return "This what-if ran on an Archil branch made from a checkpoint of this fight; its outputs are copied here.";
  if (/\/snapshots$/.test(path)) return "Copies of the pages this agent read, kept so its quotes can be checked. Not shown here: the site only shows short quotes and links.";
  if (/(^|\/)log\/agents$/.test(path)) return "Each agent's raw transcript. Not shown here: they include full copies of the pages the agents read.";
  if (path === "tasks/locks") return "When a researcher claims a task it takes an Archil lock on it; these files record who held each one and when it finished.";
  return null;
}

/** Sidebar shortcuts: each area's main folder. */
const PLACES: { id: string; folder: string }[] = [
  { id: "plan", folder: "plan" },
  { id: "tasks", folder: "tasks" },
  { id: "evidence", folder: "evidence" },
  { id: "claims", folder: "claims" },
  { id: "arguments", folder: "case" },
  { id: "logs", folder: "log" },
];

export function DiskExplorer({ view }: { view: MatchupView }) {
  const [files, setFiles] = useState<DiskFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const start = view.fork ? `forks/${view.fork.name}` : "";
  const [hist, setHist] = useState<{ stack: string[]; i: number }>({ stack: [start], i: 0 });
  const path = hist.stack[hist.i];
  const [mode, setMode] = useState<"icons" | "list">("icons");
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const api = `/api/matchups/${view.disk}/files`;

  useEffect(() => {
    let live = true;
    fetch(api)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((b: { files: DiskFile[] }) => live && setFiles(b.files))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [api]);

  // Children of the current folder: sub-folders (with totals) first, then files.
  const items = useMemo<Item[]>(() => {
    if (!files) return [];
    const prefix = path ? `${path}/` : "";
    const folders = new Map<string, Extract<Item, { kind: "folder" }>>();
    const own: Item[] = [];
    for (const f of files) {
      if (!f.key.startsWith(prefix)) continue;
      const rest = f.key.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) own.push({ kind: "file", path: f.key, name: rest, file: f });
      else {
        const name = rest.slice(0, slash);
        const p = prefix + name;
        const x = folders.get(p) ?? { kind: "folder" as const, path: p, name, files: 0, bytes: 0 };
        x.files++;
        x.bytes += f.size;
        x.modified = later(x.modified, f.modified);
        folders.set(p, x);
      }
    }
    // At the top level, follow the story of a fight (bout → plan → … → logs) rather than the alphabet.
    const order = (i: Item) => (path ? 0 : AREAS.findIndex((a) => a.id === areaOf(i.kind === "folder" ? `${i.path}/x` : i.path)));
    const sort = (x: Item, y: Item) => order(x) - order(y) || x.name.localeCompare(y.name);
    return [...[...folders.values()].sort(sort), ...own.sort(sort)];
  }, [files, path]);

  const total = useMemo(() => (files ?? []).reduce((s, f) => s + f.size, 0), [files]);

  const clear = () => (setSelected(null), setPreview(null));
  const focusFirst = () => requestAnimationFrame(() => mainRef.current?.querySelector<HTMLElement>("[data-item]")?.focus({ preventScroll: true }));
  function go(p: string) {
    if (p === path) return;
    setHist((h) => ({ stack: [...h.stack.slice(0, h.i + 1), p], i: h.i + 1 }));
    clear();
    focusFirst();
  }
  const back = () => hist.i > 0 && (setHist((h) => ({ ...h, i: h.i - 1 })), clear(), focusFirst());
  const fwd = () => hist.i < hist.stack.length - 1 && (setHist((h) => ({ ...h, i: h.i + 1 })), clear(), focusFirst());
  const up = () => path && go(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

  async function openFile(key: string) {
    setSelected(key);
    // Narrow screens: the preview sits below the folder; bring it into view.
    requestAnimationFrame(() => {
      const r = previewRef.current?.getBoundingClientRect();
      if (r && r.top > window.innerHeight * 0.6) previewRef.current!.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    const w = withheld(key);
    if (w) return setPreview({ key, state: "error", error: w });
    setPreview({ key, state: "loading" });
    const r = await fetch(`${api}?key=${encodeURIComponent(key)}`).catch(() => null);
    const b = r ? await r.json().catch(() => ({})) : {};
    setPreview((cur) => (cur?.key !== key ? cur : r?.ok ? { key, state: "ok", text: b.text, truncated: b.truncated } : { key, state: "error", error: b.error ?? "Couldn't load this file." }));
  }
  const activate = (it: Item) => (it.kind === "folder" ? go(it.path) : openFile(it.path));

  // Arrow keys move between items, Enter opens, Backspace / Alt+← go back, Alt+→ forward, Alt+↑ up.
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) return void (e.preventDefault(), back());
    if (e.altKey && e.key === "ArrowRight") return void (e.preventDefault(), fwd());
    if (e.altKey && e.key === "ArrowUp") return void (e.preventDefault(), up());
    const nodes = [...(mainRef.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    let cols = 1;
    if (mode === "icons") {
      const top = nodes[0].offsetTop;
      const firstWrap = nodes.findIndex((n) => n.offsetTop !== top);
      cols = firstWrap < 0 ? nodes.length : firstWrap;
    }
    const step = ({ ArrowRight: mode === "icons" ? 1 : 0, ArrowLeft: mode === "icons" ? -1 : 0, ArrowDown: cols, ArrowUp: -cols } as Record<string, number>)[e.key];
    if (step) {
      e.preventDefault();
      nodes[Math.min(nodes.length - 1, Math.max(0, at + step))]?.focus();
    }
  }

  if (failed) return <p className="muted">Couldn&rsquo;t list the disk right now. Try reloading the page.</p>;

  const crumbs = path ? path.split("/") : [];
  const selFile = files?.find((f) => f.key === selected);
  const forkFolders = (view.fork ? [view.fork] : view.forks).filter((f) => files?.some((x) => x.key.startsWith(`forks/${f.name}/`)));
  const places = PLACES.filter((p) => files?.some((f) => f.key.startsWith(`${p.folder}/`)));
  const iconFor = (it: Item): IconName => (it.kind === "folder" ? (lockedFolder(it.path) ? "lockedFolder" : "folder") : kindOf(it.path).icon);

  return (
    <div className={styles.explorer}>
      <p className={styles.intro}>
        Everything in this fight is plain files on one Archil disk: the agents read and write them like any folder. Click into the folders, and click any file to see exactly what&rsquo;s inside.
      </p>
      <div className={styles.window} role="region" aria-label={`Files on disk ${view.disk}`}>
        <div className={styles.titlebar}>
          <span className={styles.lights} aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span className={styles.title}>
            <Icon name={path ? "folder" : "disk"} size={16} />
            <span>{path ? path.split("/").pop() : `${view.a} vs ${view.b}`}</span>
          </span>
          <span className={styles.titleMeta}>{files ? `${plural(files.length, "file")} · ${fmtBytes(total)}` : ""}</span>
        </div>

        <div className={styles.toolbar}>
          <div className={styles.btnGroup}>
            <button type="button" onClick={back} disabled={hist.i === 0} aria-label="Back" title="Back">
              <Icon name="back" />
            </button>
            <button type="button" onClick={fwd} disabled={hist.i >= hist.stack.length - 1} aria-label="Forward" title="Forward">
              <Icon name="fwd" />
            </button>
            <button type="button" onClick={up} disabled={!path} aria-label="Enclosing folder" title="Enclosing folder">
              <Icon name="up" />
            </button>
          </div>
          <nav className={styles.pathbar} aria-label="Path">
            <ol>
              <li>
                <button type="button" onClick={() => go("")} aria-current={path ? undefined : "location"}>
                  <Icon name="disk" size={14} />
                  <span className={styles.mono}>{view.disk}</span>
                </button>
              </li>
              {crumbs.map((c, i) => {
                const p = crumbs.slice(0, i + 1).join("/");
                return (
                  <li key={p}>
                    <span aria-hidden className={styles.sep}>
                      ›
                    </span>
                    <button type="button" onClick={() => go(p)} aria-current={p === path ? "location" : undefined}>
                      {c}
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
          <div className={styles.btnGroup} role="radiogroup" aria-label="View as">
            <button type="button" role="radio" aria-checked={mode === "icons"} onClick={() => setMode("icons")} aria-label="Icons" title="Icons">
              <Icon name="grid" />
            </button>
            <button type="button" role="radio" aria-checked={mode === "list"} onClick={() => setMode("list")} aria-label="List" title="List">
              <Icon name="list" />
            </button>
          </div>
        </div>

        <div className={styles.body}>
          <aside className={styles.sidebar} aria-label="Places">
            <p className={styles.sideHead}>Archil disk</p>
            <SideLink icon="disk" label={view.disk} mono on={!path} onClick={() => go("")} />
            {places.length > 0 && <p className={styles.sideHead}>Places</p>}
            {places.map((p) => (
              <SideLink key={p.id} icon="folder" label={AREAS.find((a) => a.id === p.id)!.title} on={path === p.folder || path.startsWith(`${p.folder}/`)} onClick={() => go(p.folder)} />
            ))}
            {forkFolders.length > 0 && <p className={styles.sideHead}>What-ifs</p>}
            {forkFolders.map((f) => (
              <SideLink key={f.name} icon="branch" label={f.instruction} on={path === `forks/${f.name}` || path.startsWith(`forks/${f.name}/`)} onClick={() => go(`forks/${f.name}`)} />
            ))}
          </aside>

          <div className={styles.main} ref={mainRef} onKeyDown={onKey}>
            {!files ? (
              <p className={styles.empty} aria-live="polite">
                Reading the disk…
              </p>
            ) : !items.length ? (
              <p className={styles.empty}>This folder is empty.</p>
            ) : mode === "icons" ? (
              <ul className={styles.grid} aria-label={`Contents of ${path || "the disk"}`}>
                {items.map((it) => {
                  const note = it.kind === "folder" ? folderNote(it.path, view) : null;
                  return (
                    <li key={it.path}>
                      <button type="button" data-item className={styles.tile} aria-pressed={selected === it.path} onClick={() => activate(it)} title={it.kind === "folder" ? `Open ${it.name}` : it.name}>
                        <Icon name={iconFor(it)} size={48} />
                        <span className={styles.tileName}>{it.name}</span>
                        {note && <span className={styles.tileNote}>{note}</span>}
                        <span className={styles.tileMeta}>{it.kind === "folder" ? plural(it.files, "item") : fmtBytes(it.file.size)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <table className={styles.list}>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col" className={styles.hideNarrow}>
                      Kind
                    </th>
                    <th scope="col" className={styles.num}>
                      Size
                    </th>
                    <th scope="col" className={styles.hideNarrow}>
                      Modified
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => {
                    const note = it.kind === "folder" ? folderNote(it.path, view) : null;
                    return (
                      <tr key={it.path} className={selected === it.path ? styles.rowOn : undefined}>
                        <td>
                          <button type="button" data-item className={styles.rowBtn} aria-pressed={selected === it.path} onClick={() => activate(it)}>
                            <Icon name={iconFor(it)} size={20} />
                            <span className={styles.rowName}>{it.name}</span>
                            {note && <span className={styles.rowNote}>{note}</span>}
                          </button>
                        </td>
                        <td className={`${styles.dim} ${styles.hideNarrow}`}>{it.kind === "folder" ? "Folder" : kindOf(it.path).label}</td>
                        <td className={`${styles.num} ${styles.dim}`}>{fmtBytes(it.kind === "folder" ? it.bytes : it.file.size)}</td>
                        <td className={`${styles.dim} ${styles.hideNarrow}`}>{fmtDate(it.kind === "folder" ? it.modified : it.file.modified)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <aside className={styles.preview} ref={previewRef} aria-label="Preview" aria-live="polite">
            {!preview || !selected ? (
              <FolderInfo path={path} view={view} count={items.length} />
            ) : (
              <>
                <div className={styles.pvHead}>
                  <Icon name={kindOf(selected).icon} size={40} />
                  <div>
                    <p className={styles.pvName}>{selected.split("/").pop()}</p>
                    <p className={styles.pvMeta}>
                      {kindOf(selected).label}
                      {selFile ? ` · ${fmtBytes(selFile.size)} · ${fmtDate(selFile.modified)}` : ""}
                    </p>
                  </div>
                </div>
                <p className={styles.pvPath}>{selected}</p>
                {about(selected) && !withheld(selected) && <p className={styles.pvAbout}>{about(selected)}</p>}
                {preview.state === "loading" && <p className={styles.pvNote}>Reading the file…</p>}
                {preview.state === "error" && <p className={styles.pvNote}>{preview.error}</p>}
                {preview.state === "ok" && (
                  <>
                    <pre className={styles.pvText} tabIndex={0} aria-label={`Contents of ${selected}`}>
                      {preview.text}
                    </pre>
                    {preview.truncated && <p className={styles.pvNote}>This file is large: showing the first 300 KB.</p>}
                  </>
                )}
              </>
            )}
          </aside>
        </div>

        <div className={styles.statusbar}>
          <span>{files ? `${plural(items.length, "item")}${path ? ` in ${path}/` : " on the disk"}` : ""}</span>
          <span>Page copies and agent transcripts are listed, not shown.</span>
        </div>
      </div>
    </div>
  );
}

function FolderInfo({ path, view, count }: { path: string; view: MatchupView; count: number }) {
  const note = path ? folderNote(path, view) : null;
  const text = path ? folderAbout(path) : null;
  return (
    <div className={styles.pvFolder}>
      <Icon name={path ? (lockedFolder(path) ? "lockedFolder" : "folder") : "disk"} size={56} />
      <p className={styles.pvName}>{path ? path.split("/").pop() : view.disk}</p>
      {note && <p className={styles.pvMeta}>{note}</p>}
      <p className={styles.pvAbout}>
        {text ??
          (path
            ? `${plural(count, "item")}. Click a file to see what's in it.`
            : `The Archil disk for ${view.a} vs ${view.b}. Every agent read and wrote these files while the fight ran. Open a folder to start.`)}
      </p>
    </div>
  );
}

function SideLink({ icon, label, on, onClick, mono }: { icon: IconName; label: string; on: boolean; onClick: () => void; mono?: boolean }) {
  return (
    <button type="button" className={styles.sideLink} aria-current={on ? "location" : undefined} onClick={onClick} title={label}>
      <Icon name={icon} size={16} />
      <span className={mono ? styles.mono : undefined}>{label}</span>
    </button>
  );
}

// ---- icons (inline SVG, decorative) ----
type IconName = "folder" | "lockedFolder" | "doc" | "json" | "log" | "page" | "lockedDoc" | "disk" | "branch" | "back" | "fwd" | "up" | "grid" | "list";

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 48 48", "aria-hidden": true, focusable: false } as const;
  const lock = (
    <g>
      <rect x="28" y="31" width="15" height="11" rx="2" fill="#71717a" stroke="#0b0a0d" strokeWidth="1.5" />
      <path d="M31.5 31v-3a4 4 0 0 1 8 0v3" fill="none" stroke="#71717a" strokeWidth="2.6" />
    </g>
  );
  const sheet = (tint?: string, label?: string) => (
    <>
      <path d="M12 4h17l9 9v30a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="#e8e6e1" />
      <path d="M29 4v7a2 2 0 0 0 2 2h7" fill="#c9c6bf" />
      {tint && label && (
        <>
          <rect x="8" y="29" width="25" height="11" rx="2" fill={tint} />
          <text x="20.5" y="37.3" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="#0b0a0d" fontFamily="ui-monospace, Menlo, monospace">
            {label}
          </text>
        </>
      )}
    </>
  );
  switch (name) {
    case "folder":
    case "lockedFolder":
      return (
        <svg {...common}>
          <path d="M4 12a3 3 0 0 1 3-3h11l4 4h19a3 3 0 0 1 3 3v3H4z" fill="#a16207" />
          <path d="M4 17h40v22a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3z" fill="#eab308" />
          {name === "lockedFolder" && lock}
        </svg>
      );
    case "doc":
      return (
        <svg {...common}>
          {sheet("#60a5fa", "MD")}
          <path d="M15 16h16M15 21h12" stroke="#a1a1aa" strokeWidth="2" />
        </svg>
      );
    case "json":
      return <svg {...common}>{sheet("#facc15", "{ }")}</svg>;
    case "log":
      return (
        <svg {...common}>
          {sheet("#4ade80", "LOG")}
          <path d="M15 15h16M15 20h16M15 25h10" stroke="#a1a1aa" strokeWidth="2" />
        </svg>
      );
    case "page":
      return (
        <svg {...common}>
          {sheet("#f87171", "WEB")}
          {lock}
        </svg>
      );
    case "lockedDoc":
      return (
        <svg {...common}>
          {sheet()}
          <path d="M15 15h16M15 20h12" stroke="#a1a1aa" strokeWidth="2" />
          {lock}
        </svg>
      );
    case "disk":
      return (
        <svg {...common}>
          <path d="M7 12v24c0 3.3 7.6 6 17 6s17-2.7 17-6V12z" fill="#a1a1aa" />
          <ellipse cx="24" cy="12" rx="17" ry="6" fill="#e4e4e7" />
          <path d="M7 24c0 3.3 7.6 6 17 6s17-2.7 17-6" fill="none" stroke="#71717a" strokeWidth="2" />
        </svg>
      );
    case "branch":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
          <circle cx="14" cy="10" r="5" />
          <circle cx="14" cy="38" r="5" />
          <circle cx="34" cy="16" r="5" />
          <path d="M14 15v18M34 21c0 8-20 6-20 12" />
        </svg>
      );
    case "back":
    case "fwd":
    case "up":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round">
          <path d={name === "back" ? "M29 12 17 24l12 12" : name === "fwd" ? "M19 12l12 12-12 12" : "M12 29l12-12 12 12"} />
        </svg>
      );
    case "grid":
      return (
        <svg {...common} fill="currentColor">
          <rect x="8" y="8" width="13" height="13" rx="2" />
          <rect x="27" y="8" width="13" height="13" rx="2" />
          <rect x="8" y="27" width="13" height="13" rx="2" />
          <rect x="27" y="27" width="13" height="13" rx="2" />
        </svg>
      );
    case "list":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
          <path d="M9 13h30M9 24h30M9 35h30" />
        </svg>
      );
  }
}
