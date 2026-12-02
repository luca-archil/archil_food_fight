import { chromium } from "playwright";
const b = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto("http://localhost:3100/m/dsk-000000000018fe26", { waitUntil: "networkidle" });
await p.waitForSelector('section[data-phase="intro"]', { timeout: 120000 });
await p.getByRole("button", { name: "Skip to decision" }).click();
await p.waitForSelector('section[data-phase="decision"]', { timeout: 120000 });
await p.getByRole("radio", { name: "Custom" }).click();
// push Experience up so the custom card flips to Harbourview
const exp = p.locator("label", { hasText: "Experience" }).locator("input[type=range]");
await exp.fill("10");
await p.waitForTimeout(6000);
await p.locator("[role=radiogroup]").scrollIntoViewIfNeeded();
await p.screenshot({ path: "screenshots/custom-flip.png", fullPage: false });
await p.evaluate(() => window.scrollTo(0, 860));
await p.waitForTimeout(400);
await p.screenshot({ path: "screenshots/custom-card.png" });
await b.close();
