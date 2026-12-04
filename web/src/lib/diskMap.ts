/**
 * Plain-language map of a fight disk, shared by the server (what may be shown) and the explorer UI (what to call
 * things). Areas are the high-level view; `about` explains a single file.
 */
export type AreaId = "brief" | "plan" | "tasks" | "evidence" | "claims" | "arguments" | "verdict" | "forks" | "logs" | "other";

export const AREAS: { id: AreaId; title: string; blurb: string }[] = [
  { id: "brief", title: "The bout", blurb: "Who's fighting, what it's about, and the scoring rubric. Written once when the fight is created." },
  { id: "plan", title: "The plan", blurb: "The planner's research questions, its check that both places are open in SF, and the pages it looked at." },
  { id: "tasks", title: "Research tasks", blurb: "One file per question. Researchers race to claim them: whoever gets the Archil lock on a task does it." },
  { id: "evidence", title: "Evidence", blurb: "What each researcher found: notes, quoted claims and the pages they fetched, filed by corner and agent." },
  { id: "claims", title: "Claims & checks", blurb: "Every claim, checked against the page it quotes. Claims that fail the check don't count. This is what the judge reads." },
  { id: "arguments", title: "Cases & rebuttals", blurb: "Each corner's opening case, then a rebuttal written after reading the other side's." },
  { id: "verdict", title: "Verdict", blurb: "The judge's scorecard, round by round. The site, not the judge, adds it up into a winner." },
  { id: "forks", title: "What-ifs", blurb: "Each what-if runs on an Archil branch made from one of this fight's checkpoints. Its results are copied here." },
  { id: "logs", title: "Logs", blurb: "The event log every agent appends to as it works, plus each agent's raw transcript." },
  { id: "other", title: "Other files", blurb: "Everything else on the disk." },
];

const NOT_SHOWN_PAGE = "A copy of a web page an agent read, kept so the quotes can be checked. Not shown here: the site only shows short quotes and links.";
const NOT_SHOWN_TRANSCRIPT = "This agent's raw transcript. Not shown here: it includes full copies of the pages the agent read.";

/** Files whose contents the site never serves (listed with their size only). */
export function withheld(key: string): string | null {
  if (/(^|\/)snapshots\//.test(key)) return NOT_SHOWN_PAGE;
  if (/(^|\/)log\/agents\//.test(key)) return /\.stderr\.txt$/.test(key) ? "This agent's error output. Not shown here." : NOT_SHOWN_TRANSCRIPT;
  return null;
}

export function areaOf(key: string): AreaId {
  if (/^(matchup|rubric)\.json$/.test(key)) return "brief";
  if (/^plan(\.json$|\/)/.test(key)) return "plan";
  if (key.startsWith("tasks/")) return "tasks";
  if (key.startsWith("evidence/")) return "evidence";
  if (/^(claims|sources)\//.test(key) || key.startsWith("log/validation/")) return "claims";
  if (/^(case|rebuttals)\//.test(key)) return "arguments";
  if (key === "verdict.json") return "verdict";
  if (key.startsWith("forks/")) return "forks";
  if (key.startsWith("log/")) return "logs";
  return "other";
}

const side = (s: string) => (s === "a" ? "the red corner" : "the blue corner");

/** One line on what a file is, or null if there's nothing better than its name. */
export function about(key: string): string | null {
  const w = withheld(key);
  if (w) return w;
  const f = key.replace(/^forks\/[^/]+\//, ""); // a what-if's mirrored files read like the fight's own
  const fork = f !== key;
  let m: RegExpMatchArray | null;
  if (fork && f === "fork.json") return "This what-if's record: the instruction, the checkpoint it branched from, and the result.";
  if (fork && f === "events.jsonl") return "This what-if's event log.";
  if (f === "matchup.json") return "The two restaurants, the focus and when the fight was created.";
  if (f === "rubric.json") return "The criteria the judge scores, and the weight presets (Balanced and the planner's own) that turn scores into a winner.";
  if (f === "plan.json") return "The planner's output: the research questions, which criterion each one feeds, and the open-in-SF check.";
  if (/fetch-log\.jsonl$/.test(f)) return "Every page this agent tried to fetch: the address, when, and whether it worked.";
  if ((m = f.match(/^tasks\/locks\/([ab]-\d+)\/status\.json$/))) return `Who held the lock on task ${m[1]}, and when it was finished.`;
  if ((m = f.match(/^tasks\/([ab])-1\d\d\.json$/))) return `A standard profile question for ${side(m[1])}, asked of every restaurant and reused in later fights.`;
  if ((m = f.match(/^tasks\/([ab])-\d+\.json$/))) return `A research question for ${side(m[1])}, specific to this fight's focus.`;
  if ((m = f.match(/^evidence\/([ab])\/[^/]+\/([ab]-\d+)\.claims\.json$/))) return `The claims filed for task ${m[2]}: each one has a quote and the page it came from.`;
  if ((m = f.match(/^evidence\/([ab])\/[^/]+\/([ab]-\d+)\.md$/))) return `The researcher's notes for task ${m[2]} (${side(m[1])}).`;
  if (f === "claims/index.json") return "Every claim from both corners with its check result. The judge reads this file.";
  if (f === "sources/index.json") return "Every page cited, listed once, with which claims cite it.";
  if ((m = f.match(/^log\/validation\/([ab]-\d+)\.json$/))) return `The quote check for task ${m[1]}: which claims matched their page, and why any didn't.`;
  if ((m = f.match(/^case\/([ab])\.md$/))) return `The opening case for ${side(m[1])}${fork ? ", rewritten for this what-if" : ""}.`;
  if ((m = f.match(/^rebuttals\/([ab])\.md$/))) return `The rebuttal for ${side(m[1])}, written after reading the other side's case${fork ? " (this what-if)" : ""}.`;
  if (f === "verdict.json") return fork ? "The judge's scorecard for this what-if." : "The judge's scorecard: a score for each corner in every round, with the reasons.";
  if (f === "log/events.jsonl") return "The event log: every claim, lock, file and checkpoint, appended by the agents as the fight ran.";
  return null;
}
