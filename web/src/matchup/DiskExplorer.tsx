"use client";
/**
 * The fight's disk, explorable: the big areas first (in plain language), then the files in one area, then a file's
 * contents. Page copies and raw agent transcripts are listed but not shown (src/lib/diskMap.ts).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { about, AREAS, areaOf, withheld, type AreaId } from "@/lib/diskMap";
import type { MatchupView } from "@/lib/types";
import styles from "./matchup.module.css";

type DiskFile = { key: string; size: number; modified?: string };
type Open = { key: string; state: "loading" } | { key: string; state: "ok"; text: string; truncated: boolean } | { key: string; state: "error"; error: string };

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Folder label: the path, plus who it belongs to where that's not obvious. */
function folderLabel(dir: string, view: MatchupView): string {
  let m: RegExpMatchArray | null;
  if ((m = dir.match(/^evidence\/([ab])\/([^/]+)$/)))
    return `${m[1] === "a" ? view.a : view.b} · ${/^[ab]-p\d/.test(m[2]) ? "profile research, reused across fights" : `researcher ${m[2]}`}`;
  if ((m = dir.match(/^forks\/([^/]+)$/))) {
    const f = view.forks.find((x) => x.name === m![1]) ?? (view.fork?.name === m[1] ? view.fork : undefined);
    return f ? `What if… ${f.instruction}` : m[1];
  }
  if (dir === "tasks/locks" || dir.startsWith("tasks/locks/")) return "Task locks";
  return "";
}

export function DiskExplorer({ view }: { view: MatchupView }) {
  const [files, setFiles] = useState<DiskFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [area, setArea] = useState<AreaId | null>(view.fork ? "forks" : null);
  const [open, setOpen] = useState<Open | null>(null);
  const viewer = useRef<HTMLDivElement>(null);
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

  const byArea = useMemo(() => {
    const m = new Map<AreaId, DiskFile[]>();
    for (const f of files ?? []) {
      const a = areaOf(f.key);
      m.set(a, [...(m.get(a) ?? []), f]);
    }
    return m;
  }, [files]);
  const total = (files ?? []).reduce((s, f) => s + f.size, 0);

  async function openFile(key: string) {
    setOpen({ key, state: "loading" });
    // On narrow screens the viewer sits below the list: bring it into view.
    requestAnimationFrame(() => viewer.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    const w = withheld(key);
    if (w) return setOpen({ key, state: "error", error: w });
    const r = await fetch(`${api}?key=${encodeURIComponent(key)}`).catch(() => null);
    const b = r ? await r.json().catch(() => ({})) : {};
    setOpen((cur) => (cur?.key !== key ? cur : r?.ok ? { key, state: "ok", text: b.text, truncated: b.truncated } : { key, state: "error", error: b.error ?? "Couldn't load this file." }));
  }

  function pickArea(a: AreaId | null) {
    setArea(a);
    setOpen(null);
  }

  if (failed) return <p className="muted">Couldn&rsquo;t list the disk right now. Try reloading the page.</p>;
  if (!files) return <p className="muted" aria-live="polite">Listing the disk…</p>;

  const areaInfo = AREAS.find((x) => x.id === area);
  const areaFiles = area ? byArea.get(area) ?? [] : [];
  // Group the area's files by folder, keeping the disk's own order.
  const folders = new Map<string, DiskFile[]>();
  for (const f of areaFiles) {
    // page copies sit with the researcher who fetched them
    const fork = f.key.match(/^forks\/[^/]+/); // one folder per what-if
    const dir = fork ? fork[0] : (f.key.includes("/") ? f.key.slice(0, f.key.lastIndexOf("/")) : "").replace(/\/snapshots$/, "");
    folders.set(dir, [...(folders.get(dir) ?? []), f]);
  }
  const openFolder = (dir: string, i: number) => folders.size <= 3 || i === 0 || (!!view.fork && dir === `forks/${view.fork.name}`) || open?.key.startsWith(dir + "/");

  return (
    <div className={styles.explorer}>
      <p className={styles.explorerIntro}>
        Everything in this fight is plain files on one Archil disk: the agents read and write them like any folder. Start with an area, then open any file to see exactly what&rsquo;s in it.
      </p>
      <nav className={styles.crumbs} aria-label="Where you are on the disk">
        <button type="button" onClick={() => pickArea(null)} aria-current={area ? undefined : "page"}>
          Disk <span className="mono">{view.disk}</span>
        </button>
        {areaInfo && (
          <>
            <span aria-hidden>/</span>
            <button type="button" onClick={() => setOpen(null)} aria-current={open ? undefined : "page"}>
              {areaInfo.title}
            </button>
          </>
        )}
        {open && (
          <>
            <span aria-hidden>/</span>
            <span className="mono" aria-current="page">
              {open.key.split("/").pop()}
            </span>
          </>
        )}
        <span className={styles.crumbsMeta}>
          {plural(files.length, "file")} · {fmtBytes(total)}
        </span>
      </nav>

      {!area ? (
        <ul className={styles.areaGrid}>
          {AREAS.filter((a) => byArea.has(a.id)).map((a) => {
            const fs = byArea.get(a.id)!;
            return (
              <li key={a.id}>
                <button type="button" className={styles.areaCard} onClick={() => pickArea(a.id)}>
                  <span className={styles.areaTitle}>{a.title}</span>
                  <span className={styles.areaBlurb}>{a.blurb}</span>
                  <span className={styles.areaMeta}>
                    {plural(fs.length, "file")} · {fmtBytes(fs.reduce((s, f) => s + f.size, 0))}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className={styles.browse}>
          <div className={styles.fileCol}>
            <div className={styles.areaHead}>
              <button type="button" className={styles.ghostBtn} onClick={() => pickArea(null)}>
                ← All areas
              </button>
              <p>{areaInfo?.blurb}</p>
            </div>
            {[...folders].map(([dir, fs], i) => (
              <details key={dir || "root"} className={styles.folder} open={openFolder(dir, i)}>
                <summary>
                  <span className="mono">{dir ? `${dir}/` : "/"}</span>
                  {folderLabel(dir, view) && <span className={styles.folderLabel}>{folderLabel(dir, view)}</span>}
                  <span className={styles.folderCount}>{fs.length}</span>
                </summary>
                <ul className={styles.fileList}>
                  {fs.filter((f) => !/\/snapshots\//.test(f.key)).map((f) => {
                    const hidden = !!withheld(f.key);
                    const note = about(f.key);
                    return (
                      <li key={f.key}>
                        <button type="button" className={styles.fileRow} aria-pressed={open?.key === f.key} onClick={() => openFile(f.key)}>
                          <span className={styles.fileName}>
                            <span className="mono">{dir ? f.key.slice(dir.length + 1) : f.key}</span>
                            {hidden && <em className={styles.notShown}>not shown</em>}
                            <span className={styles.fileSize}>{fmtBytes(f.size)}</span>
                          </span>
                          {note && !hidden && <span className={styles.fileAbout}>{note}</span>}
                        </button>
                      </li>
                    );
                  })}
                  {(() => {
                    const copies = fs.filter((f) => /\/snapshots\//.test(f.key));
                    if (!copies.length) return null;
                    const key = copies[0].key.replace(/[^/]+$/, "");
                    return (
                      <li>
                        <button type="button" className={styles.fileRow} aria-pressed={open?.key === key} onClick={() => openFile(key)}>
                          <span className={styles.fileName}>
                            <span className="mono">snapshots/</span>
                            <em className={styles.notShown}>not shown</em>
                            <span className={styles.fileSize}>
                              {plural(copies.length, "page")} · {fmtBytes(copies.reduce((x, f) => x + f.size, 0))}
                            </span>
                          </span>
                          <span className={styles.fileAbout}>Copies of the pages this agent read, kept so its quotes can be checked.</span>
                        </button>
                      </li>
                    );
                  })()}
                </ul>
              </details>
            ))}
          </div>

          <div className={styles.viewer} ref={viewer} aria-live="polite">
            {!open ? (
              <p className="muted">Pick a file to see what&rsquo;s inside.</p>
            ) : (
              <>
                <header className={styles.viewerHead}>
                  <p className="mono">{open.key}</p>
                  {about(open.key) && !withheld(open.key) && <p className={styles.viewerAbout}>{about(open.key)}</p>}
                  <p className={styles.viewerMeta}>
                    {(() => {
                      const f = files.find((x) => x.key === open.key) ?? (open.key.endsWith("/") ? { size: files.filter((x) => x.key.startsWith(open.key)).reduce((n, x) => n + x.size, 0), modified: undefined } : undefined);
                      return f ? `${fmtBytes(f.size)}${f.modified ? ` · written ${new Date(f.modified).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}` : "";
                    })()}
                  </p>
                </header>
                {open.state === "loading" && <p className="muted">Reading the file…</p>}
                {open.state === "error" && <p className={styles.viewerNote}>{open.error}</p>}
                {open.state === "ok" && (
                  <>
                    <pre className={styles.viewerText} tabIndex={0} aria-label={`Contents of ${open.key}`}>
                      {open.text}
                    </pre>
                    {open.truncated && <p className={styles.viewerNote}>This file is large: showing the first 300 KB.</p>}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
