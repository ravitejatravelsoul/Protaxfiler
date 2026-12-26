// Public and authentication screens: branding, images, navigation, layout and hero motion.
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible } from "../support/accessibility";

const publicRoutes = ["/", "/about", "/services", "/how-it-works", "/checklist", "/faq", "/contact", "/privacy", "/terms", "/security", "/refer-a-friend",
  "/login", "/register", "/forgot-password", "/reset-password", "/accept-invitation"];
const sizes = {
  "small phone": { width: 360, height: 740 }, mobile: { width: 390, height: 844 }, "small tablet": { width: 768, height: 1024 },
  tablet: { width: 820, height: 1180 }, laptop: { width: 1024, height: 768 }, desktop: { width: 1440, height: 900 },
};

const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(`${page.url()} ${message.text()}`); });
  page.on("pageerror", (error) => errors.push(`${page.url()} ${error.message}`));
  return errors;
};
const loadEverything = (page: Page) => page.evaluate(async () => {
  for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((resolve) => setTimeout(resolve, 50)); }
  window.scrollTo({ top: 0, behavior: "instant" });
});

for (const [size, viewport] of Object.entries(sizes)) {
  test(`public and authentication pages are branded, complete and fit a ${size} screen`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(viewport);
    const errors = collectErrors(page);
    for (const route of publicRoutes) {
      expect((await page.goto(route))?.status(), route).toBe(200);
      await expect(page.getByRole("img", { name: "Protaxfiler" }).first(), route).toBeVisible();
      await expect(page.getByText("Teja's Development").first(), route).toBeAttached();
      await expect(page.getByText(/CEO:|Developer:/), route).toHaveCount(0);
      await loadEverything(page);
      // A lazy image only loads while near the viewport, so bring each pending one back into view.
      await expect.poll(() => page.evaluate(() => {
        const pending = [...document.images].filter((image) => image.offsetParent && !(image.complete && image.naturalWidth));
        pending[0]?.scrollIntoView({ block: "center", behavior: "instant" });
        return pending.map((image) => image.src);
      }), { message: route, timeout: 30_000, intervals: [250] }).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), route).toBeLessThanOrEqual(0);
      if (size === "mobile" || size === "desktop") await expectAccessible(page, `${route} on ${size}`);
    }
    expect(errors).toEqual([]);
  });
}

test("the supplied images are used and the favicon is served", async ({ page }) => {
  await page.goto("/");
  await loadEverything(page);
  const sources = decodeURIComponent((await page.evaluate(() => [...document.images].map((image) => image.currentSrc || image.src))).join(" "));
  for (const name of ["logo-protaxfiler-trimmed", "hero-tax-confidence", "service-individual", "service-business", "service-international", "consultation", "referral-friends"]) {
    expect(sources, name).toContain(name);
  }
  for (const icon of ["/favicon.ico", "/icon.png", "/apple-icon.png"]) expect((await page.request.get(icon)).status(), icon).toBe(200);
});

test("homepage actions and navigation lead to working pages", async ({ page }) => {
  await page.goto("/");
  const targets: Array<[string, RegExp]> = [
    ["Start my tax journey", /\/register$/], ["Request a consultation", /\/contact$/], ["Start an individual file", /\/register$/],
    ["Start a business file", /\/register$/], ["Ask about availability", /\/contact$/], ["See how each step works", /\/how-it-works$/],
    ["Open the demo portal", /\/login$/], ["Open the full checklist", /\/checklist$/], ["Find your referral code", /\/login\?next=%2Freferrals$/],
    ["Create a demo account", /\/register$/],
  ];
  for (const [name, url] of targets) {
    await page.goto("/");
    await page.getByRole("main").getByRole("link", { name }).first().click();
    await expect(page, name).toHaveURL(url);
  }
  await page.goto("/");
  for (const name of ["About", "Checklist", "Contact"]) {
    await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name })).toBeVisible();
  }
});

test("the mobile menu opens and closes from the keyboard", async ({ page }) => {
  await page.setViewportSize(sizes.mobile);
  await page.goto("/");
  const menu = page.getByRole("navigation", { name: "Mobile navigation" });
  const toggle = page.getByRole("button", { name: "Open menu" });
  await expect(menu).toBeHidden();
  await expect(toggle).toBeEnabled();
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await toggle.click();
  await menu.getByRole("link", { name: "Services" }).click();
  await expect(page).toHaveURL(/#services$/);
});

test("the refund example counts up, switches, pauses and stays labelled as fictional", async ({ page }) => {
  await page.goto("/", { waitUntil: "commit" });
  const card = page.getByTestId("refund-showcase");
  const total = card.getByTestId("refund-total");
  const seen = new Set<string>();
  await expect.poll(async () => { const value = await total.textContent(); seen.add(value ?? ""); return value; }, { intervals: [60], timeout: 15_000 }).toBe("$2,450");
  expect(seen.size, "the total passes through intermediate values").toBeGreaterThan(2);
  await expect(card).toContainText("Illustrative example");
  await expect(card).toContainText("not an estimate, a calculation or a guarantee");
  await expect(card).toContainText("$1,850");
  await expect(card).toContainText("$600");
  // It moves on by itself, and stops once paused.
  await expect(total).toHaveText("$3,125", { timeout: 15_000 });
  await card.getByRole("button", { name: "Pause animation" }).click();
  await expect(card).toHaveAttribute("data-motion", "paused");
  await page.waitForTimeout(8_000);
  await expect(total).toHaveText("$3,125");
  await card.getByRole("button", { name: "C", exact: true }).click();
  await expect(total).toHaveText("$1,290");
});

test("reduced motion shows final values at once, without automatic movement", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const card = page.getByTestId("refund-showcase");
  await expect(card.getByTestId("refund-total")).toHaveText("$2,450", { timeout: 2_000 });
  await expect(card.getByRole("button", { name: "Pause animation" })).toHaveCount(0);
  await page.waitForTimeout(8_000);
  await expect(card.getByTestId("refund-total")).toHaveText("$2,450");
  await expect(page.locator(".journey")).not.toHaveAttribute("data-state", "armed");
});

test("the filing journey animates in when it scrolls into view", async ({ page }) => {
  await page.goto("/");
  const journey = page.locator(".journey");
  await expect(journey).toHaveAttribute("data-state", "armed");
  await journey.scrollIntoViewIfNeeded();
  await expect(journey).toHaveAttribute("data-state", "shown");
  await expect(journey.getByRole("heading", { name: "Review your prepared return" })).toBeVisible();
});

test("customer, staff and administrator screens are branded and fit a phone", async ({ browser }) => {
  test.setTimeout(300_000);
  for (const [email, routes] of [
    ["demo@protaxfiler.test", ["/dashboard", "/profile", "/documents", "/referrals"]],
    ["preparer@protaxfiler.test", ["/workspace"]],
    ["admin@protaxfiler.test", ["/admin", "/customers", "/audit", "/reports"]],
  ] as const) {
    const context = await browser.newContext({ viewport: sizes.mobile });
    const page = await context.newPage();
    const errors = collectErrors(page);
    expect((await context.request.post("http://localhost:3100/api/auth", { headers: { Origin: "http://localhost:3100" }, data: { email, password: "demo" } })).ok()).toBe(true);
    for (const route of routes) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("img", { name: "Protaxfiler" }).locator("visible=true"), route).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), route).toBeLessThanOrEqual(0);
      // Nothing is hidden behind a sideways scroll inside the page either.
      expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main *")].filter((element) => element.scrollWidth > element.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(element).overflowX)).map((element) => `${element.tagName} ${element.className} ${element.scrollWidth}>${element.clientWidth}`)), route).toEqual([]);
    }
    expect(errors).toEqual([]);
    await context.close();
  }
});

test("forms sent before the page is interactive cannot put credentials in the address", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  for (const [route, button] of [["/login", "Sign in securely"], ["/register", "Create account"], ["/forgot-password", "Create local recovery link"]]) {
    await page.goto(`http://localhost:3100${route}`);
    await expect(page.getByRole("button", { name: button }), route).toBeDisabled();
    await expect(page.locator("main form, form").first(), route).toHaveAttribute("method", "post");
  }
  await context.close();
});
