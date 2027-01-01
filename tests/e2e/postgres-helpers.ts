import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, type Browser, type Page } from "@playwright/test";
import pg from "pg";

export const password = "Synthetic-Postgres-Password-2026!";
const run = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
export const address = (name: string) => `${name}-${run}@synthetic.protaxfiler.test`;
export const screenshot = (name: string) => `docs/review/screenshots/postgres-${name}.png`;
export const syntheticPaymentReference = () => `SYNTHETIC-${randomUUID().replace(/-/g, "").replace(/[0-9a-f]/gi,
  (digit) => String.fromCharCode(65 + Number.parseInt(digit, 16)))}`;

export type Person = { email: string; password: string; page: Page; secret: string; recoveryCodes: string[]; lastStep: number };

// Test-only administrator connection: reads the local email capture and arranges fixtures.
export let database: pg.Client;

export async function connectDatabase() {
  database = new pg.Client({ connectionString: process.env.DATABASE_TEST_MIGRATION_URL });
  await database.connect();
}

export async function person(browser: Browser, email: string): Promise<Person> {
  const context = await browser.newContext();
  // Destructive actions ask for confirmation; these journeys accept it.
  context.on("dialog", (dialog) => void dialog.accept());
  return { email, password, page: await context.newPage(), secret: "", recoveryCodes: [], lastStep: 0 };
}

/** Each code is single-use, so wait for a time step that has not been consumed. */
export async function totp(who: Person): Promise<string> {
  let current = Math.floor(Date.now() / 30_000);
  const step = Math.max(current, who.lastStep + 1);
  while (step > current + 1) {
    await delay(1_000);
    current = Math.floor(Date.now() / 30_000);
  }
  who.lastStep = step;
  const bits = [...who.secret].map((character) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(character).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export async function unlockFinancialActions(who: Person) {
  const currentUrl = who.page.url();
  const returnTo = /^https?:\/\//.test(currentUrl)
    ? `${new URL(currentUrl).pathname}${new URL(currentUrl).search}${new URL(currentUrl).hash}` : null;
  await who.page.goto("/billing");
  await who.page.getByLabel("Administrator authenticator code").fill(await totp(who));
  await who.page.getByRole("button", { name: "Verify financial action" }).click();
  await expect(who.page.getByText("Financial actions unlocked for this session for five minutes.")).toBeVisible();
  if (returnTo && returnTo !== "/billing") await who.page.goto(returnTo);
}

export async function configureSyntheticPaymentInstructions(who: Person, instructions: string) {
  const currentUrl = who.page.url();
  const returnTo = /^https?:\/\//.test(currentUrl)
    ? `${new URL(currentUrl).pathname}${new URL(currentUrl).search}${new URL(currentUrl).hash}` : null;
  await who.page.goto("/content");
  await who.page.getByLabel("Administrator authenticator code").fill(await totp(who));
  await who.page.getByRole("button", { name: "Verify financial action" }).click();
  await expect(who.page.getByText("Company and payment settings unlocked for this session for five minutes.")).toBeVisible();
  await who.page.getByLabel("Business display name").fill("Protaxfiler Synthetic Test");
  await who.page.getByLabel("Approved Zelle/ACH payment instructions").fill(instructions);
  await who.page.getByRole("button", { name: "Save company settings" }).click();
  await expect(who.page.getByText("Company settings saved.")).toBeVisible();
  if (returnTo && returnTo !== "/content") await who.page.goto(returnTo);
}

export async function api(who: Person, url: string, body?: unknown, method = body ? "POST" : "GET") {
  return who.page.evaluate(async (input) => {
    const response = await fetch(input.url, {
      method: input.method,
      headers: { "Content-Type": "application/json" },
      body: input.body ? JSON.stringify(input.body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  }, { url, body, method });
}

export const workflow = (who: Person, action: string, data: Record<string, unknown>) => api(who, "/api/workflows", { action, data });
export const filingStatus = async (who: Person, id: string) => (await api(who, `/api/workflows?resource=application&applicationId=${id}`)).status;
export const queue = async (who: Person) => ((await api(who, "/api/workflows?resource=queue")).body.applications as Array<{ id: string }>).map((item) => item.id);

export async function mail(email: string): Promise<string> {
  const result = await database.query<{ body: string }>(
    "SELECT body FROM email_capture WHERE recipient=$1 ORDER BY created_at DESC LIMIT 1", [email]);
  return result.rows[0].body;
}

export async function signIn(who: Person, factor?: "totp" | { recovery: string }) {
  await who.page.context().clearCookies();
  await who.page.goto("/login");
  await who.page.getByLabel("Email address").fill(who.email);
  await who.page.getByLabel("Password", { exact: true }).fill(who.password);
  await who.page.getByRole("button", { name: "Sign in securely" }).click();
  if (!factor) return;
  await expect(who.page.getByLabel("Authenticator code", { exact: true })).toBeVisible();
  if (factor === "totp") await who.page.getByLabel("Authenticator code", { exact: true }).fill(await totp(who));
  else await who.page.getByLabel("Or one-time recovery code").fill(factor.recovery);
  await who.page.getByRole("button", { name: "Sign in securely" }).click();
}

export async function enroll(who: Person, capture?: string) {
  await expect(who.page).toHaveURL(/\/mfa-setup$/);
  // The setup-only session cannot reach any protected data.
  expect((await api(who, "/api/workflows?resource=queue")).status).toBe(401);
  await who.page.getByRole("button", { name: "Set up authenticator MFA" }).click();
  who.secret = (await who.page.locator("code").innerText()).trim();
  who.lastStep = 0;
  if (capture) {
    await who.page.getByLabel("Current authenticator code").fill("000000");
    await who.page.getByRole("button", { name: "Confirm MFA setup" }).click();
    await expect(who.page.getByRole("alert").filter({ hasText: "invalid" })).toBeVisible();
    await who.page.screenshot({ path: screenshot(capture), fullPage: true });
  }
  await who.page.getByLabel("Current authenticator code").fill(await totp(who));
  await who.page.getByRole("button", { name: "Confirm MFA setup" }).click();
  const codes = who.page.getByRole("region", { name: "Recovery codes" }).getByRole("listitem");
  await expect(codes).toHaveCount(10);
  who.recoveryCodes = await codes.allInnerTexts();
}

export async function invite(inviter: Person, invitee: Person, role: string) {
  await inviter.page.goto("/staff");
  await inviter.page.getByLabel("Invite email").fill(invitee.email);
  await inviter.page.getByLabel("Invite role").selectOption(role);
  await inviter.page.getByRole("button", { name: "Send local invitation" }).click();
  await expect(inviter.page.getByText("Invitation added to the local email capture.")).toBeVisible();
}

export async function accept(invitee: Person) {
  const link = await mail(invitee.email);
  await invitee.page.goto(link);
  await invitee.page.getByLabel("Your name").fill(invitee.email.split("-")[0]);
  await invitee.page.getByLabel("New password").fill(password);
  await invitee.page.getByLabel("Confirm password").fill(password);
  await invitee.page.getByRole("button", { name: "Create staff account" }).click();
  await expect(invitee.page).toHaveURL(/\/mfa-setup$/);
  return link;
}

/** The customer checks and confirms their details for the first filing listed, on screen. */
export async function confirmInformation(who: Person) {
  await who.page.goto("/questionnaire");
  const card = who.page.getByRole("region", { name: "Filing information" });
  await card.getByRole("checkbox", { name: /^I reviewed these details/ }).check();
  await card.getByRole("button", { name: "Confirm filing information" }).click();
  await expect(card.getByText(/^Confirmed · revision/)).toBeVisible();
}

/** Opens one section of the staff case workspace. Tab names may carry a count. */
export async function openTab(page: Page, name: string) {
  const tab = page.getByRole("tab", { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

export async function assign(administrator: Person, filingId: string, preparer: Person, reviewer: Person) {
  const page = administrator.page;
  await page.goto("/admin");
  await page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
  await expect(page.getByText(filingId, { exact: true })).toBeVisible();
  await page.getByLabel("Preparer email").fill(preparer.email);
  await page.getByLabel("Reviewer email (optional)").fill(reviewer.email);
  await page.getByRole("button", { name: "Save assignment" }).click();
  await expect(page.getByText("Filing assigned.")).toBeVisible();
}
