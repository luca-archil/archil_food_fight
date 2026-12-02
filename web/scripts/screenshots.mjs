/**
 * Screenshots of the site at desktop (1440x900) and mobile (390x844). Needs the app running (npm run dev, port 3100).
 *   npm run shots                 all shots      ONLY=desktop|mobile   one viewport
 *   DISK=dsk-…                    matchup to shoot (default: the featured one)
 */
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const DISK = process.env.DISK ?? "dsk-000000000018e529";
const OUT = new URL("../screenshots/", import.meta.url).pathname;
await mkdir(OUT, { recursive: true });

// GPU (Metal): SwiftShader drops frames (blank captures) once the scene is busy.
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const views = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { name: "mobile", viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
];
const T = { timeout: 240_000 };
for (const v of views.filter((v) => !process.env.ONLY || v.name === process.env.ONLY)) {
  const ctx = await browser.newContext(v);
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && console.log(`[${v.name}] console: ${m.text().slice(0, 300)}`));
  page.on("pageerror", (e) => console.log(`[${v.name}] pageerror: ${e.message}`));
  const shot = (n, o = {}) => page.screenshot({ path: `${OUT}${v.name}-${n}.png`, ...o });

  // home
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForSelector("canvas", T);
  await page.waitForTimeout(2500);
  await shot("home");
  await shot("home-full", { fullPage: true });

  // matchup: the fight
  await page.goto(`${BASE}/m/${DISK}`, { waitUntil: "networkidle" });
  await page.waitForSelector('section[data-round="2"][data-phase="talk"]', T);
  await page.waitForTimeout(3400);
  await shot("talk");
  await page.waitForSelector('section[data-round="2"][data-phase="call"]', T);
  await page.waitForTimeout(900);
  await shot("call");
  await page.getByRole("button", { name: "Skip to decision" }).click();
  await page.waitForSelector('section[data-phase="decision"]', T);
  await page.waitForTimeout(2500);
  await shot("decision");

  // tabs
  for (const [tab, n] of [["Scorecard", "scorecard"], ["Evidence", "evidence"], ["Behind the fight", "behind"]]) {
    await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
    await page.waitForTimeout(400);
    await shot(n, { fullPage: true });
  }
  console.log(`${v.name}: done`);
  await ctx.close();
}
await browser.close();
