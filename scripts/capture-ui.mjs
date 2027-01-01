// Full-page screenshots of public, authentication and portal screens for UI review.
// Usage: node scripts/capture-ui.mjs <label> [baseURL]   (SQLite demo mode, demo accounts)
import { chromium, devices } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { deploymentEnvironment, localWorkflowsEnabled } from "../lib/deployment.mjs";

const label = process.argv[2];
const base = process.argv[3] ?? "http://localhost:3200";
if (!["before", "after"].includes(label)) throw new Error("Pass 'before' or 'after'.");
const baseUrl = new URL(base);
if (deploymentEnvironment() === "production" || !localWorkflowsEnabled()
  || !["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname)) {
  throw new Error("Demo UI captures are limited to the isolated local development server.");
}
const output = path.join("docs", "review", "screenshots", "redesign", label);
fs.mkdirSync(output, { recursive: true });

const groups = [
  { account: null, pages: ["", "about", "services", "how-it-works", "checklist", "faq", "contact", "privacy", "terms", "security", "login", "register", "forgot-password"] },
  { account: "demo@protaxfiler.test", pages: ["dashboard", "profile", "documents", "referrals"] },
  { account: "preparer@protaxfiler.test", pages: ["workspace"] },
  { account: "admin@protaxfiler.test", pages: ["admin", "customers"] },
];
const viewports = { desktop: { viewport: { width: 1440, height: 900 } }, mobile: devices["Pixel 7"] };
const problems = [];

const browser = await chromium.launch();
for (const [size, options] of Object.entries(viewports)) {
  for (const group of groups) {
    const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("console", (message) => { if (message.type() === "error") problems.push(`${size} ${page.url()}: ${message.text().slice(0, 200)}`); });
    page.on("pageerror", (error) => problems.push(`${size} ${page.url()}: ${error.message.slice(0, 200)}`));
    if (group.account) {
      const response = await context.request.post(`${base}/api/auth`, { headers: { Origin: base }, data: { email: group.account, password: "demo" } });
      if (!response.ok()) throw new Error(`Sign-in failed for ${group.account}: ${response.status()}`);
    }
    for (const route of group.pages) {
      const response = await page.goto(`${base}/${route}`, { waitUntil: "networkidle" });
      if (response.status() >= 400) { console.log(`skipped ${size} /${route}: ${response.status()}`); continue; }
      // Walk the page so below-fold lazy images are loaded before the capture.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((resolve) => setTimeout(resolve, 60)); }
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      await page.waitForLoadState("networkidle");
      // The development-mode badge is not part of the site.
      await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) problems.push(`${size} /${route}: ${overflow}px horizontal overflow`);
      const broken = await page.evaluate(() => [...document.images].filter((image) => image.complete && !image.naturalWidth).map((image) => image.src));
      if (broken.length) problems.push(`${size} /${route}: broken images ${broken.join(", ")}`);
      await page.screenshot({ path: path.join(output, `${size}-${route || "home"}.jpg`), type: "jpeg", quality: 78, fullPage: true });
    }
    await context.close();
  }
}
await browser.close();
console.log(`Saved screenshots to ${output}`);
console.log(problems.length ? `Problems:\n${problems.join("\n")}` : "No console errors, overflow or broken images.");
