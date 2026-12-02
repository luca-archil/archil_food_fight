/** Follow an existing matchup page (no booking) and screenshot each status change until the verdict. */
import { chromium } from "playwright";
const [disk, prefix = "follow"] = process.argv.slice(2);
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto(`http://localhost:3100/m/${disk}`, { waitUntil: "networkidle" });
const t0 = Date.now();
let last = "", n = 0;
for (let i = 0; i < 200; i++) {
  const status = await page.evaluate(() => document.querySelector("[class*=liveBadge]")?.textContent?.trim() ?? (document.querySelector("section[data-phase]") ? "judged" : (document.querySelector("[class*=metaPill]")?.textContent?.trim() ?? "?")));
  if (status !== last) {
    console.log(`${Math.round((Date.now() - t0) / 1000)}s status: ${status}`);
    last = status;
    await page.screenshot({ path: `${OUT}${prefix}-${String(++n).padStart(2, "0")}.png`, fullPage: true });
  }
  if (status === "judged") break;
  await page.waitForTimeout(4000);
}
if (last === "judged") {
  await page.waitForSelector('section[data-phase="talk"]', { timeout: 180_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}${prefix}-fight.png` });
}
console.log("done");
await browser.close();
