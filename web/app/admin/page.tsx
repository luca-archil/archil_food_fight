/** Internal admin page (spec §12): kill switch + caps, today's runs, and spend per fight / what-if. Admins only. */
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser, isAdmin } from "@/server/auth";
import { funnel, GLOBAL_DAILY, USER_DAILY, usageList } from "@/server/limits";
import { getMatchup } from "@/server/matchups";
import { runsEnabled } from "@/server/runs";
import { SiteFooter, SiteHeader } from "@/site/SiteHeader";
import { listCorrections, listFights } from "../../../src/registry/registry.js";
import styles from "@/matchup/matchup.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin · SF Food Fights", robots: { index: false } };

const usd = (n?: number) => (typeof n === "number" ? `$${n.toFixed(2)}` : "—");
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");

export default async function Admin() {
  if (!isAdmin(await currentUser())) notFound();
  const [usage, fights, fun, corrections] = await Promise.all([usageList(), listFights(), funnel(), listCorrections().catch(() => [])]);
  const views = await Promise.all(fights.map((f) => getMatchup(f.disk).catch(() => null)));
  const forks = views.flatMap((v) => (v ? v.forks.map((f) => ({ ...f, fight: `${v.a} vs ${v.b}` })) : []));
  const fightSpend = fights.reduce((s, f) => s + (f.cost_usd ?? 0), 0);
  const forkSpend = forks.reduce((s, f) => s + (f.cost_usd ?? 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  const todaySpend =
    fights.filter((f) => f.created_at.startsWith(today)).reduce((s, f) => s + (f.cost_usd ?? 0), 0) +
    forks.filter((f) => f.created_at.startsWith(today)).reduce((s, f) => s + (f.cost_usd ?? 0), 0);

  return (
    <>
      <SiteHeader />
      <main className={`wrap ${styles.main}`}>
        <h1 className="display" style={{ fontSize: 48, margin: 0 }}>
          Admin
        </h1>
        <div className={styles.stats}>
          {[
            ["New runs", runsEnabled() ? "on" : "paused (SFF_RUNS_ENABLED)"],
            ["Per user / day", USER_DAILY],
            ["Global / day", `${usage.length} of ${GLOBAL_DAILY} used`],
            ["Spend today", usd(todaySpend)],
            ["Spend, all fights", usd(fightSpend)],
            ["Spend, all what-ifs", usd(forkSpend)],
          ].map(([k, v]) => (
            <div key={k as string} className={styles.stat}>
              <span>{k}</span>
              <b style={{ fontSize: 18 }}>{v}</b>
            </div>
          ))}
        </div>

        <section className={styles.feed}>
          <h3 className="display">Activation funnel</h3>
          <ol className={styles.funnel}>
            {fun.steps.map((s, i) => (
              <li key={s.label}>
                <b>{s.n}</b> {s.label}
                {i > 0 && fun.steps[0].n > 0 && <span className="muted"> · {Math.round((s.n / fun.steps[0].n) * 100)}% of sign-ins</span>}
              </li>
            ))}
          </ol>
          <p className="muted" style={{ fontSize: 14 }}>
            &ldquo;Archil account&rdquo; is self-declared (honor system); it unlocks bonus runs.
          </p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Person</th>
                  <th>First seen</th>
                  <th>Last seen</th>
                  <th>Fights</th>
                  <th>What-ifs</th>
                  <th>Archil account</th>
                  <th>Shows name</th>
                </tr>
              </thead>
              <tbody>
                {fun.rows.map((r) => (
                  <tr key={r.login}>
                    <td>
                      <b>{r.login}</b> <span className="muted">{r.person?.provider ?? ""}</span>
                    </td>
                    <td>{when(r.person?.first_seen)}</td>
                    <td>{when(r.person?.last_seen)}</td>
                    <td>{r.fights}</td>
                    <td>{r.whatifs}</td>
                    <td>{r.archil ? "yes" : "—"}</td>
                    <td>{r.show_name ? "yes" : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.feed}>
          <h3 className="display">Today&rsquo;s runs</h3>
          <ol>
            {usage.length ? (
              usage
                .sort((x, y) => y.at.localeCompare(x.at))
                .map((u) => (
                  <li key={u.id}>
                    <span className="mono muted">{when(u.at)}</span> <b>{u.login}</b> · {u.kind} · {u.detail}
                  </li>
                ))
            ) : (
              <li className="muted">No runs today.</li>
            )}
          </ol>
        </section>

        <section className={styles.feed}>
          <h3 className="display">Fights</h3>
          <ol>
            {fights.map((f) => (
              <li key={f.id}>
                <span className="mono muted">{when(f.created_at)}</span>{" "}
                <Link href={`/m/${f.disk}`} className={styles.src}>
                  {f.a} vs {f.b}
                </Link>{" "}
                · {f.category} · by {f.created_by ?? "—"} · {f.runs ?? "?"} run{f.runs === 1 ? "" : "s"} · <b>{usd(f.cost_usd)}</b>
                {f.last_outcome && f.last_outcome !== "judged" ? ` · ${f.last_outcome}` : ""}
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.feed}>
          <h3 className="display">What-ifs</h3>
          <ol>
            {forks.length ? (
              forks.map((f) => (
                <li key={f.name}>
                  <span className="mono muted">{when(f.created_at)}</span>{" "}
                  <Link href={`/m/${f.parent_disk}/f/${f.name}`} className={styles.src}>
                    {f.fight}: &ldquo;{f.instruction}&rdquo;
                  </Link>{" "}
                  · {f.status}
                  {f.flipped ? " · flipped" : ""} · <b>{usd(f.cost_usd)}</b>
                </li>
              ))
            ) : (
              <li className="muted">No what-ifs yet.</li>
            )}
          </ol>
        </section>
        <section className={styles.feed}>
          <h3 className="display">Correction requests</h3>
          <ol>
            {corrections.length ? (
              corrections.map((c) => (
                <li key={c.at + c.contact}>
                  <span className="mono muted">{when(c.at)}</span>{" "}
                  {c.disk ? (
                    <Link href={`/m/${c.disk}`} className={styles.src}>
                      {c.disk}
                    </Link>
                  ) : (
                    "—"
                  )}{" "}
                  · <b>{c.name || "no name"}</b> · {c.contact}
                  <br />
                  {c.message}
                </li>
              ))
            ) : (
              <li className="muted">No correction requests.</li>
            )}
          </ol>
        </section>
        <p className="muted" style={{ fontSize: 13 }}>
          Fight costs are recorded when a run ends (LLM + sandboxes at list price); fights from before cost tracking show —.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
