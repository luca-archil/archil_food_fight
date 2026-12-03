/**
 * Verdict cards (spec §10/M6): 1200×630 link previews (Open Graph / X) and a 1080×1350 portrait for posting.
 * Rendered on the server with next/og (Satori): inline styles, flexbox only, fonts loaded from src/og/fonts (OFL).
 * Arena theme: OLED black, red/blue corner glows, gold for the winner.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { decide } from "@/lib/decide";
import type { MatchupView, Side } from "@/lib/types";

export const LANDSCAPE = { width: 1200, height: 630 };
export const PORTRAIT = { width: 1080, height: 1350 };

const C = { bg: "#07070a", text: "#f4f2ee", muted: "#a1a1aa", red: "#f87171", blue: "#60a5fa", gold: "#facc15", line: "rgba(255,255,255,0.12)" };

let fonts: Promise<{ name: string; data: Buffer; weight: 500 | 600 | 800; style: "normal" }[]> | undefined;
function loadFonts() {
  const dir = path.join(process.cwd(), "src/og/fonts");
  return (fonts ??= Promise.all([
    readFile(path.join(dir, "BarlowCondensed-ExtraBold.ttf")).then((data) => ({ name: "Barlow Condensed", data, weight: 800 as const, style: "normal" as const })),
    readFile(path.join(dir, "Barlow-Medium.ttf")).then((data) => ({ name: "Barlow", data, weight: 500 as const, style: "normal" as const })),
    readFile(path.join(dir, "Barlow-SemiBold.ttf")).then((data) => ({ name: "Barlow", data, weight: 600 as const, style: "normal" as const })),
  ]));
}

let emblem: Promise<string> | undefined;
/** The site emblem as a data URL (Satori can't fetch relative URLs). */
function loadEmblem() {
  return (emblem ??= readFile(path.join(process.cwd(), "public/brand/emblem-160.png")).then((b) => `data:image/png;base64,${b.toString("base64")}`));
}

/** Cut at a sentence (or word) boundary within `n` characters. */
function clip(t: string, n: number) {
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "));
  return end > n * 0.5 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

const name = (v: MatchupView, s: Side | "draw" | undefined) => (s === "a" ? v.a : s === "b" ? v.b : "Draw");

/** PNG response for a fight (or a fork view) in either layout. */
export async function verdictCard(v: MatchupView, layout: "landscape" | "portrait") {
  const size = layout === "portrait" ? PORTRAIT : LANDSCAPE;
  const logo = await loadEmblem();
  return new ImageResponse(layout === "portrait" ? <Card v={v} portrait logo={logo} /> : <TaleOfTheTape v={v} logo={logo} />, { ...size, fonts: await loadFonts() });
}

function Card({ v, portrait, logo }: { v: MatchupView; portrait: boolean; logo: string }) {
  const verdict = v.verdict;
  const w = (v.presets.balanced ?? Object.values(v.presets)[0])?.weights ?? {};
  const d = verdict ? decide(verdict, w) : null;
  const names = Object.fromEntries(v.criteria.map((c) => [c.key, c.name]));
  const rounds = verdict ? verdict.contested.filter((k) => verdict.scores[k]).map((k) => ({ k, name: names[k] ?? k, a: verdict.scores[k].a, b: verdict.scores[k].b })) : [];
  const longest = Math.max(v.a.length, v.b.length);
  const big = portrait ? (longest > 16 ? 92 : 120) : longest > 16 ? 64 : longest > 11 ? 78 : 92;
  const pad = portrait ? 72 : 56;
  const winColor = d?.winner === "a" ? C.red : d?.winner === "b" ? C.blue : C.text;
  const focus = v.category && v.category !== "Overall" ? v.category : "Head to head";

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: pad,
        background: C.bg,
        backgroundImage: "radial-gradient(circle at 0% 30%, rgba(239,68,68,0.28), transparent 45%), radial-gradient(circle at 100% 30%, rgba(59,130,246,0.28), transparent 45%), radial-gradient(circle at 50% -10%, rgba(255,241,214,0.14), transparent 55%)",
        color: C.text,
        fontFamily: "Barlow",
      }}
    >
      {/* kicker */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: portrait ? 30 : 24, fontWeight: 600, letterSpacing: 5, textTransform: "uppercase" }}>
        <div style={{ display: "flex", alignItems: "center", gap: portrait ? 18 : 14, color: C.gold }}>
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- Satori renders plain img */}
          <img src={logo} width={portrait ? 64 : 48} height={portrait ? 64 : 48} />
          SF Food Fights · {focus.slice(0, 48)}
        </div>
        {v.fork && <div style={{ display: "flex", padding: "4px 14px", borderRadius: 999, border: `2px solid ${C.gold}`, color: C.gold, fontSize: portrait ? 26 : 20 }}>What if…</div>}
      </div>

      {/* the bill */}
      <div style={{ display: "flex", flexDirection: portrait ? "column" : "row", alignItems: portrait ? "flex-start" : "baseline", flexWrap: "wrap", gap: portrait ? 0 : 22, marginTop: portrait ? 40 : 26, fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: big, lineHeight: 0.95, textTransform: "uppercase" }}>
        <div style={{ display: "flex", color: C.red }}>{v.a}</div>
        <div style={{ display: "flex", color: C.muted, fontSize: big * 0.45, margin: portrait ? "10px 0" : 0 }}>vs</div>
        <div style={{ display: "flex", color: C.blue }}>{v.b}</div>
      </div>

      {v.fork && (
        <div style={{ display: "flex", marginTop: portrait ? 36 : 18, fontSize: portrait ? 38 : 28, fontWeight: 600, color: C.text }}>
          &ldquo;{v.fork.instruction.slice(0, 90)}&rdquo;
        </div>
      )}

      {portrait && verdict?.judges_take && (
        <div style={{ display: "flex", flexDirection: "column", marginTop: 48, paddingLeft: 24, borderLeft: `4px solid ${C.gold}` }}>
          <div style={{ display: "flex", fontSize: 22, fontWeight: 600, letterSpacing: 5, color: C.gold, textTransform: "uppercase" }}>Judge&rsquo;s take</div>
          <div style={{ display: "flex", marginTop: 8, fontSize: 34, lineHeight: 1.35, color: C.text }}>{clip(verdict.judges_take, 230)}</div>
        </div>
      )}

      <div style={{ display: "flex", flex: 1 }} />

      {/* the decision */}
      {d && (
        <div style={{ display: "flex", flexDirection: "column", padding: portrait ? "28px 32px" : "18px 26px", borderRadius: 22, border: `2px solid rgba(234,179,8,0.6)`, background: "rgba(14,14,19,0.75)", boxShadow: "0 0 60px rgba(234,179,8,0.18)" }}>
          <div style={{ display: "flex", fontSize: portrait ? 26 : 20, fontWeight: 600, letterSpacing: 6, color: C.gold, textTransform: "uppercase" }}>
            {v.fork ? (v.fork.flipped ? "The verdict flipped" : "The verdict held") : d.winner === "draw" ? "Split decision" : "Winner"}
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 18, flexWrap: "wrap" }}>
            <div style={{ display: "flex", fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: portrait ? 104 : 72, lineHeight: 1, textTransform: "uppercase", color: winColor }}>{name(v, d.winner)}</div>
            <div style={{ display: "flex", fontSize: portrait ? 32 : 26, color: C.muted }}>
              {d.a.toFixed(2)} – {d.b.toFixed(2)}
            </div>
          </div>
        </div>
      )}

      {/* the rounds */}
      {rounds.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: portrait ? 14 : 10, marginTop: portrait ? 28 : 18 }}>
          {rounds.map((r) => (
            <div key={r.k} style={{ display: "flex", flexDirection: "column", padding: portrait ? "12px 18px" : "8px 14px", borderRadius: 14, border: `1px solid ${C.line}`, background: "rgba(16,16,22,0.8)", minWidth: portrait ? 280 : 150 }}>
              <div style={{ display: "flex", fontSize: portrait ? 22 : 16, fontWeight: 600, letterSpacing: 2, color: C.muted, textTransform: "uppercase" }}>{r.name}</div>
              <div style={{ display: "flex", fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: portrait ? 44 : 32 }}>
                <span style={{ color: r.a > r.b ? C.red : C.text }}>{r.a}</span>
                <span style={{ color: C.muted }}>–</span>
                <span style={{ color: r.b > r.a ? C.blue : C.text }}>{r.b}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", marginTop: portrait ? 32 : 18, fontSize: portrait ? 24 : 18, color: C.muted }}>
        AI agents argued it out from cited sources{v.run_by ? ` · ${v.fork ? "what-if" : "run"} by @${v.run_by.login}` : ""}
      </div>
    </div>
  );
}

/**
 * Wide card (1200×630) as a boxing "tale of the tape": red corner left, blue corner right, rounds compared down the
 * middle (red score | round | blue score), the winner crowned in gold, the loser dimmed.
 */
function TaleOfTheTape({ v, logo }: { v: MatchupView; logo: string }) {
  const verdict = v.verdict;
  const w = (v.presets.balanced ?? Object.values(v.presets)[0])?.weights ?? {};
  const d = verdict ? decide(verdict, w) : null;
  const names = Object.fromEntries(v.criteria.map((c) => [c.key, c.name]));
  const rounds = verdict ? verdict.contested.filter((k) => verdict.scores[k]).map((k) => ({ k, name: names[k] ?? k, a: verdict.scores[k].a, b: verdict.scores[k].b })) : [];
  const focus = v.category && v.category !== "Overall" ? v.category : "Head to head";
  const size = (n: string) => (n.length > 18 ? 46 : n.length > 12 ? 56 : 70);
  const rowFs = rounds.length > 5 ? 22 : 25;
  // never cut mid-word: trim at a word boundary and add an ellipsis
  const fit = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, t.lastIndexOf(" ", n)).trim()}…`);
  const top = v.fork ? `What if… ${fit(v.fork.instruction, 60)}` : `SF Food Fights · ${fit(focus, 56)}`;

  const corner = (side: Side) => {
    const won = d?.winner === side;
    const lost = d && d.winner !== "draw" && !won;
    const color = side === "a" ? C.red : C.blue;
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: side === "a" ? "flex-start" : "flex-end", width: 330, opacity: lost ? 0.5 : 1 }}>
        <div style={{ display: "flex", fontSize: 18, fontWeight: 600, letterSpacing: 5, color: C.muted, textTransform: "uppercase" }}>{side === "a" ? "Red corner" : "Blue corner"}</div>
        <div style={{ display: "flex", marginTop: 6, fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: size(v[side]), lineHeight: 0.95, textTransform: "uppercase", color, textAlign: side === "a" ? "left" : "right" }}>{v[side]}</div>
        {d && (
          <div style={{ display: "flex", marginTop: 14, fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: 64, lineHeight: 1, color: won ? C.text : C.muted }}>{(side === "a" ? d.a : d.b).toFixed(2)}</div>
        )}
        {won && (
          <div style={{ display: "flex", marginTop: 12, padding: "6px 16px", borderRadius: 999, background: C.gold, color: "#0b0a0d", fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: 24, letterSpacing: 3, textTransform: "uppercase" }}>
            {v.fork ? (v.fork.flipped ? "Flipped · winner" : "Holds · winner") : "Winner"}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: "40px 56px",
        background: C.bg,
        backgroundImage: "linear-gradient(90deg, rgba(239,68,68,0.32) 0%, rgba(239,68,68,0) 38%, rgba(59,130,246,0) 62%, rgba(59,130,246,0.32) 100%), radial-gradient(circle at 50% -20%, rgba(255,241,214,0.16), transparent 55%)",
        color: C.text,
        fontFamily: "Barlow",
      }}
    >
      {/* top line */}
      <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 14, fontSize: top.length > 46 ? 16 : 20, fontWeight: 600, letterSpacing: top.length > 46 ? 3 : 6, color: C.gold, textTransform: "uppercase" }}>
        {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- Satori renders plain img */}
        <img src={logo} width={40} height={40} />
        {top}
      </div>

      {/* corners + tale of the tape */}
      <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "space-between", marginTop: 18 }}>
        {corner("a")}
        <div style={{ display: "flex", flexDirection: "column", width: 380, borderRadius: 18, border: `1px solid ${C.line}`, background: "rgba(10,10,14,0.78)", padding: "10px 0" }}>
          {rounds.map((r, i) => (
            <div key={r.k} style={{ display: "flex", alignItems: "center", padding: "7px 22px", borderTop: i ? `1px solid ${C.line}` : "none" }}>
              <div style={{ display: "flex", width: 44, justifyContent: "flex-start", fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: rowFs + 8, color: r.a > r.b ? C.red : C.muted }}>{r.a}</div>
              <div style={{ display: "flex", flex: 1, justifyContent: "center", fontSize: rowFs - 6, fontWeight: 600, letterSpacing: 3, color: C.text, textTransform: "uppercase" }}>{r.name}</div>
              <div style={{ display: "flex", width: 44, justifyContent: "flex-end", fontFamily: "Barlow Condensed", fontWeight: 800, fontSize: rowFs + 8, color: r.b > r.a ? C.blue : C.muted }}>{r.b}</div>
            </div>
          ))}
        </div>
        {corner("b")}
      </div>

      <div style={{ display: "flex", justifyContent: "center", fontSize: 18, color: C.muted }}>AI agents argued it out from cited sources · judged round by round{v.run_by ? ` · ${v.fork ? "what-if" : "run"} by @${v.run_by.login}` : ""}</div>
    </div>
  );
}
