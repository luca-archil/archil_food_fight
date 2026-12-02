/** Book a fight through the home-page form and screenshot the live page until the verdict lands. */
import { chromium } from "playwright";
const [a, b, category] = process.argv.slice(2);
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto("http://localhost:3100/#start", { waitUntil: "networkidle" });
await page.selectOption("#category", category);
await page.fill("#a", a);
await page.fill("#b", b);
const t0 = Date.now();
await page.getByRole("button", { name: "Start the fight" }).click();
await page.waitForURL(/\/m\/dsk-/, { timeout: 120_000 });
console.log(`booked in ${((Date.now() - t0) / 1000).toFixed(1)}s → ${page.url()}`);
let last = "", shots = 0;
for (let i = 0; i < 120; i++) {
  const status = await page.locator("main").getAttribute("class").then(() => page.evaluate(() => document.querySelector("[class*=liveBadge]")?.textContent?.trim() ?? (document.querySelector("section[data-phase]") ? "judged" : "?")));
  if (status !== last) {
    console.log(`${Math.round((Date.now() - t0) / 1000)}s status: ${status}`);
    last = status;
    await page.screenshot({ path: `${OUT}live-${String(++shots).padStart(2, "0")}.png`, fullPage: true });
  }
  if (status === "judged" || /stopped/i.test(status)) break;
  await page.waitForTimeout(5000);
}
if (last === "judged") {
  await page.waitForSelector('section[data-phase="talk"]', { timeout: 120_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}live-fight.png` });
}
console.log("done");
await browser.close();
