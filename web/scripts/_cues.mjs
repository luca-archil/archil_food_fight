import { chromium } from "playwright";
const [disk, mode] = process.argv.slice(2);
const b = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
p.on("pageerror", (e) => console.log("pageerror", e.message));
await p.goto(`http://localhost:3100/m/${disk}`, { waitUntil: "networkidle" });
await p.waitForSelector('section[data-phase="intro"]', { timeout: 120000 });
// record every cue change on both boxers
await p.evaluate(() => {
  const el = document.querySelector("section[data-phase]");
  window.__log = [];
  const t0 = performance.now();
  new MutationObserver(() => {
    for (const s of ["a", "b"]) {
      const v = el.getAttribute(`data-cue-${s}`);
      const last = window.__log.filter((x) => x.s === s).at(-1);
      if (!last || last.v !== v) window.__log.push({ s, v, ph: el.dataset.phase, t: Math.round(performance.now() - t0) });
    }
  }).observe(el, { attributes: true });
});
if (mode === "skip") {
  await p.waitForTimeout(3000);
  await p.getByRole("button", { name: "Skip to decision" }).click();
}
await p.waitForSelector('section[data-phase="decision"]', { timeout: 300000 });
await p.waitForTimeout(4000);
const log = await p.evaluate(() => window.__log);
const tail = log.filter((x) => x.ph === "verdict" || x.ph === "decision" || x.v.startsWith("knockout") || x.v.startsWith("victory"));
console.log(mode, tail.map((x) => `${x.t}ms ${x.s}:${x.v.split("#")[0]} (${x.ph})`).join("  |  "));
console.log(mode, "knockout cues:", log.filter((x) => x.v.startsWith("knockout")).length);
await p.screenshot({ path: `screenshots/${mode}-final.png` });
await b.close();
