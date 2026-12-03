import { existsSync } from "node:fs";
import path from "node:path";

let root: string | undefined;
/**
 * Absolute path of a repo file the orchestrator reads at run time (prompts/, data/, sandbox/bin/).
 * The CLI runs from the repo root; the site runs from web/ (locally and on the host), so look in both.
 */
export function asset(rel: string): string {
  root ??=
    process.env.SFF_ROOT ??
    [process.cwd(), path.resolve(process.cwd(), "..")].find((d) => existsSync(path.join(d, "prompts"))) ??
    process.cwd();
  return path.join(root, rel);
}
