"use client";
/** Start a matchup. Curated list (spec §14) once it exists; free text until then. Runs need the server switch on. */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./site.module.css";

type Curated = { category: string; restaurants: string[] }[];

export function StartFight({ curated }: { curated: Curated }) {
  const router = useRouter();
  const [category, setCategory] = useState("");
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/status").then((r) => r.json()).then((s) => setEnabled(!!s.runs_enabled)).catch(() => setEnabled(false));
  }, []);
  // Curated names (when the list exists) are suggestions, never a restriction: any two places can fight.
  const names = [...new Set(curated.flatMap((c) => c.restaurants).filter((r) => !/^TBD/.test(r)))];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch("/api/matchups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a, b, category }) });
    const body = await r.json().catch(() => ({}));
    if (r.ok && body.disk) return router.push(`/m/${body.disk}`);
    setBusy(false);
    setError(body.error ?? "Couldn't start the fight.");
  }

  const field = (id: string, label: string, value: string, set: (v: string) => void, corner: "red" | "blue") => (
    <label className={styles.field} htmlFor={id}>
      <span>
        <i className={corner === "red" ? styles.dotRed : styles.dotBlue} aria-hidden /> {label}
      </span>
      <input id={id} value={value} onChange={(e) => set(e.target.value)} placeholder="Restaurant name" maxLength={60} required autoComplete="off" list="sff-names" />
    </label>
  );

  return (
    <form className={styles.start} onSubmit={submit}>
      <datalist id="sff-names">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <div className={styles.startPair}>
        {field("a", "Red corner", a, setA, "red")}
        <span className={styles.startVs} aria-hidden>
          vs
        </span>
        {field("b", "Blue corner", b, setB, "blue")}
      </div>
      <label className={styles.field} htmlFor="category">
        <span>
          What&rsquo;s the fight about? <em className={styles.optional}>optional</em>
        </span>
        <input
          id="category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          placeholder="e.g. best Mission burrito · birthday dinner · late-night bite"
          maxLength={60}
          autoComplete="off"
          list="sff-focus"
        />
        <datalist id="sff-focus">
          {curated.map((c) => (
            <option key={c.category} value={c.category} />
          ))}
        </datalist>
      </label>
      <button className={styles.primary} disabled={busy || enabled === false}>
        {busy ? "Booking the ring…" : "Start the fight"}
      </button>
      <p className={styles.hint} role={error ? "alert" : undefined}>
        {error ??
          (enabled === false
            ? "New fights are paused on this server (sign-in and daily limits come next). Explore past fights meanwhile."
            : "Leave the focus blank for an overall showdown. Places that have fought before reuse their research, so their fights are faster and cheaper.")}
      </p>
    </form>
  );
}
