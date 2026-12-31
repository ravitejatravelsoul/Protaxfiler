import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  accept, address, api, assign, connectDatabase, database, enroll, filingStatus, invite, mail, password, person,
  queue, screenshot, signIn, totp, workflow, type Person, openTab,
} from "./postgres-helpers";
import { startApplication, stopApplication, type ApplicationServer } from "./postgres-server";

let server: ApplicationServer;

test.beforeAll(async () => {
  server = await startApplication();
  await connectDatabase();
});

test.afterAll(async () => {
  await database?.end();
  if (server) await stopApplication(server);
});

async function customerWithFiling(who: Person): Promise<string> {
  await who.page.goto("/register");
  await who.page.getByLabel("First name").fill(who.email.split("-")[0]);
  await who.page.getByLabel("Last name").fill("Synthetic");
  await who.page.getByLabel("Email address").fill(who.email);
  await who.page.getByLabel("Create password").fill(password);
  await who.page.getByLabel("Confirm password").fill(password);
  await who.page.getByRole("checkbox").check();
  await who.page.getByRole("button", { name: "Create account" }).click();
  await who.page.goto((await who.page.getByRole("link", { name: "Open local verification link" }).getAttribute("href"))!);
  await signIn(who);
  await expect(who.page).toHaveURL(/\/dashboard$/);
  const created = await workflow(who, "filing.create", { taxYear: 2025, filingType: "Original return", filingScope: "Federal" });
  expect(created.status).toBe(201);
  const saved = await workflow(who, "questionnaire.save", {
    filingId: created.body.filingId, answers: { filingStatus: "Single", notes: `Questionnaire for ${who.email}` },
  });
  expect(saved.status).toBe(200);
  return created.body.filingId as string;
}

test("PostgreSQL staff identity, administration, assignment and recovery", async ({ browser }) => {
  test.setTimeout(600_000);
  const superAdmin = await person(browser, address("super"));
  const admin = await person(browser, address("admin"));
  const preparer = await person(browser, address("preparer"));
  const otherPreparer = await person(browser, address("preparer2"));
  const reviewer = await person(browser, address("reviewer"));
  const customer = await person(browser, address("customer"));
  const otherCustomer = await person(browser, address("customer2"));

  await test.step("provisioned super-administrator must enroll MFA before any access", async () => {
    const output = execFileSync(process.execPath, ["scripts/provision-local-staff.mjs", "--email", superAdmin.email, "--role", "super_administrator", "--test"],
      { encoding: "utf8", env: { ...process.env, ENABLE_LOCAL_WORKFLOWS: "true" } });
    superAdmin.password = /password: (\S+)/.exec(output)![1];
    await signIn(superAdmin);
    await expect(superAdmin.page).toHaveURL(/\/mfa-setup$/);
    await superAdmin.page.goto("/admin");
    await expect(superAdmin.page).toHaveURL(/\/login/);
    await superAdmin.page.goto("/mfa-setup");
    await enroll(superAdmin, "mfa-enrollment");
  });

  await test.step("invitations create staff accounts that must enroll MFA", async () => {
    await invite(superAdmin, admin, "administrator");
    const used = await accept(admin);
    await enroll(admin);
    for (const [invitee, role] of [[preparer, "tax_preparer"], [otherPreparer, "tax_preparer"], [reviewer, "tax_reviewer"]] as const) {
      await invite(admin, invitee, role);
      await accept(invitee);
      await enroll(invitee);
    }
    const replay = await api(customer.page.url() === "about:blank" ? (await customer.page.goto("/login"), customer) : customer,
      "/api/staff-invitation", { token: new URL(used).searchParams.get("token"), name: "Replay", password });
    expect(replay.status).toBe(403);
    expect(replay.body.error).toBe("Invitation is invalid, expired or not authorized for this staging environment.");
  });

  let filingId = "";
  let otherFilingId = "";
  await test.step("two independent customers create applications", async () => {
    filingId = await customerWithFiling(customer);
    otherFilingId = await customerWithFiling(otherCustomer);
    expect(await filingStatus(otherCustomer, filingId)).toBe(404);
  });

  await test.step("administrator signs in with MFA; invalid codes are rejected", async () => {
    await signIn(admin);
    await expect(admin.page.getByRole("alert").filter({ hasText: "authenticator code" })).toBeVisible();
    await admin.page.screenshot({ path: screenshot("mfa-challenge"), fullPage: true });
    expect((await api(admin, "/api/workflows?resource=staff")).status).toBe(401);
    await admin.page.getByLabel("Authenticator code", { exact: true }).fill("000000");
    await admin.page.getByRole("button", { name: "Sign in securely" }).click();
    await expect(admin.page.getByRole("alert").filter({ hasText: "Invalid" })).toBeVisible();
    await signIn(admin, "totp");
    await expect(admin.page).toHaveURL(/\/admin$/);
    await admin.page.goto("/customers");
    await expect(admin.page.getByText(customer.email, { exact: true })).toBeVisible();
    await expect(admin.page.getByText(otherCustomer.email, { exact: true })).toBeVisible();
    await signIn(superAdmin, "totp");
    await expect(superAdmin.page).toHaveURL(/\/admin$/);
    await superAdmin.page.goto("/staff");
    await expect(superAdmin.page.getByText(admin.email, { exact: true })).toBeVisible();
    await superAdmin.page.screenshot({ path: screenshot("super-administrator-staff"), fullPage: true });
  });

  await test.step("assigned staff can view; unassigned staff are denied", async () => {
    expect(await filingStatus(preparer, filingId)).toBe(404);
    await assign(admin, filingId, preparer, reviewer);
    await admin.page.screenshot({ path: screenshot("administrator-assignment"), fullPage: true });
    await assign(admin, otherFilingId, otherPreparer, reviewer);

    for (const [who, shot] of [[preparer, "preparer-application"], [reviewer, "reviewer-application"]] as const) {
      await signIn(who, "totp");
      await expect(who.page).toHaveURL(/\/workspace$/);
      await who.page.getByRole("combobox", { name: "Application", exact: true }).selectOption(filingId);
      await openTab(who.page, "Questionnaire");
      await expect(who.page.getByText(`Questionnaire for ${customer.email}`)).toBeVisible();
      await who.page.screenshot({ path: screenshot(shot), fullPage: true });
    }
    expect(await queue(preparer)).toEqual([filingId]);
    expect(await filingStatus(preparer, otherFilingId)).toBe(404);
    expect(await filingStatus(otherPreparer, filingId)).toBe(404);
  });

  await test.step("reassignment removes the previous assignee's access", async () => {
    await assign(admin, filingId, otherPreparer, reviewer);
    expect(await filingStatus(preparer, filingId)).toBe(404);
    expect(await queue(preparer)).toEqual([]);
    expect(await filingStatus(otherPreparer, filingId)).toBe(200);
  });

  await test.step("role escalation and protected account changes are denied", async () => {
    const directory = (await api(superAdmin, "/api/workflows?resource=staff")).body.staff as Array<{ id: string; email: string }>;
    const id = (who: Person) => directory.find((item) => item.email === who.email)!.id;
    const escalations: Array<[Person, string, Record<string, unknown>]> = [
      [admin, "staff.update", { id: id(preparer), role: "administrator", isActive: true }],
      [admin, "staff.update", { id: id(superAdmin), role: "tax_preparer", isActive: false }],
      [admin, "staff.invite", { email: address("escalated"), role: "super_administrator" }],
      [preparer, "staff.update", { id: id(preparer), role: "super_administrator", isActive: true }],
      [preparer, "staff.invite", { email: address("escalated"), role: "tax_preparer" }],
      [preparer, "filing.assign", { filingId: otherFilingId, preparerEmail: preparer.email }],
      [customer, "staff.invite", { email: address("escalated"), role: "tax_preparer" }],
      // The last active super-administrator cannot remove their own access.
      [superAdmin, "staff.update", { id: id(superAdmin), role: "administrator", isActive: true }],
      [superAdmin, "staff.update", { id: id(superAdmin), role: "super_administrator", isActive: false }],
    ];
    for (const [who, action, data] of escalations) expect((await workflow(who, action, data)).status, action).toBe(403);
    expect((await api(customer, "/api/workflows?resource=staff")).status).toBe(403);
    expect((await api(preparer, "/api/workflows?resource=customers")).status).toBe(403);
    expect((await api(preparer, "/api/security", { action: "disable-mfa", code: await totp(preparer), password })).status).toBe(403);

    // Public registration ignores any requested role.
    const intruder = await person(browser, address("intruder"));
    await intruder.page.goto("/register");
    const registered = await api(intruder, "/api/register", {
      firstName: "Not", lastName: "Staff", email: intruder.email, password, role: "super_administrator",
    });
    expect(registered.status).toBe(201);
    await intruder.page.goto(registered.body.verificationUrl);
    await signIn(intruder);
    await expect(intruder.page).toHaveURL(/\/dashboard$/);
    expect((await api(intruder, "/api/workflows?resource=staff")).status).toBe(403);
  });

  await test.step("recovery codes work once and can be regenerated", async () => {
    const [first, second] = reviewer.recoveryCodes;
    await signIn(reviewer, { recovery: first });
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    await signIn(reviewer, { recovery: first });
    await expect(reviewer.page.getByRole("alert").filter({ hasText: "Invalid" })).toBeVisible();
    await signIn(reviewer, "totp");
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    await reviewer.page.goto("/mfa-setup");
    await reviewer.page.getByLabel("New authenticator code").fill(await totp(reviewer));
    await reviewer.page.getByRole("button", { name: "Regenerate recovery codes" }).click();
    await expect(reviewer.page.getByRole("region", { name: "Recovery codes" }).getByRole("listitem")).toHaveCount(10);
    await signIn(reviewer, { recovery: second });
    await expect(reviewer.page.getByRole("alert").filter({ hasText: "Invalid" })).toBeVisible();
  });

  await test.step("password recovery is private, single-use and revokes sessions", async () => {
    const requester = await person(browser, address("requester"));
    await requester.page.goto("/forgot-password");
    const known = await api(requester, "/api/password-reset", { action: "request", email: preparer.email });
    const unknown = await api(requester, "/api/password-reset", { action: "request", email: address("nobody") });
    expect(known).toEqual(unknown);
    const link = await mail(preparer.email);
    const token = new URL(link).searchParams.get("token")!;
    const replacement = "Replacement-Password-2026!";
    await requester.page.goto(link);
    await requester.page.getByLabel("New password").fill(replacement);
    await requester.page.getByLabel("Confirm password").fill(replacement);
    await requester.page.getByRole("button", { name: "Update password" }).click();
    await expect(requester.page.getByText("Password updated. Sign in with your new password.")).toBeVisible();
    expect((await api(requester, "/api/password-reset", { action: "complete", token, password: replacement })).status).toBe(400);
    expect((await api(preparer, "/api/workflows?resource=queue")).status).toBe(401);

    await signIn(preparer);
    await expect(preparer.page.getByRole("alert").filter({ hasText: "Invalid email or password." })).toBeVisible();
    preparer.password = replacement;
    await signIn(preparer);
    // A new password alone never yields a session: MFA is still required.
    await expect(preparer.page.getByLabel("Authenticator code", { exact: true })).toBeVisible();
    expect((await api(preparer, "/api/workflows?resource=queue")).status).toBe(401);
    await signIn(preparer, "totp");
    await expect(preparer.page).toHaveURL(/\/workspace$/);

    const statuses = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      statuses.push((await api(requester, "/api/password-reset", { action: "request", email: preparer.email })).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });

  await test.step("logout, expiry, revocation, suspension and role change end sessions", async () => {
    const directory = (await api(superAdmin, "/api/workflows?resource=staff")).body.staff as Array<{ id: string; email: string }>;
    const id = (who: Person) => directory.find((item) => item.email === who.email)!.id;
    const status = async (who: Person) => (await api(who, "/api/workflows?resource=queue")).status;

    const cookies = await preparer.page.context().cookies();
    expect((await api(preparer, "/api/auth", undefined, "DELETE")).status).toBe(200);
    await preparer.page.context().addCookies(cookies);
    expect(await status(preparer)).toBe(401);

    await signIn(preparer, "totp");
    await expect(preparer.page).toHaveURL(/\/workspace$/);
    const session = (await preparer.page.context().cookies()).find((cookie) => cookie.name === "ptf_session")!.value;
    await database.query("UPDATE auth_sessions SET expires_at=0 WHERE token_hash=$1", [createHash("sha256").update(session).digest("hex")]);
    expect(await status(preparer)).toBe(401);

    await signIn(preparer, "totp");
    await expect(preparer.page).toHaveURL(/\/workspace$/);
    expect((await workflow(admin, "staff.revoke-sessions", { id: id(preparer) })).status).toBe(200);
    expect(await status(preparer)).toBe(401);

    expect(await status(reviewer)).toBe(401);
    await signIn(reviewer, "totp");
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    await admin.page.goto("/staff");
    const row = admin.page.getByRole("listitem").filter({ hasText: reviewer.email });
    await row.getByRole("button", { name: "Suspend" }).click();
    await expect(row.getByRole("button", { name: "Reactivate" })).toBeVisible();
    expect(await status(reviewer)).toBe(401);
    await signIn(reviewer);
    await expect(reviewer.page.getByRole("alert").filter({ hasText: "Invalid email or password." })).toBeVisible();
    await row.getByRole("button", { name: "Reactivate" }).click();
    await expect(row.getByRole("button", { name: "Suspend" })).toBeVisible();
    await signIn(reviewer, "totp");
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    expect(await queue(reviewer)).toContain(filingId);

    await signIn(otherPreparer, "totp");
    await expect(otherPreparer.page).toHaveURL(/\/workspace$/);
    expect((await workflow(superAdmin, "staff.update", { id: id(otherPreparer), role: "tax_reviewer", isActive: true })).status).toBe(200);
    expect(await status(otherPreparer)).toBe(401);
    await signIn(otherPreparer, "totp");
    await expect(otherPreparer.page).toHaveURL(/\/workspace$/);
    expect(await filingStatus(otherPreparer, filingId)).toBe(404);
  });

  await test.step("administrator MFA reset requires a new password and new enrollment", async () => {
    const directory = (await api(admin, "/api/workflows?resource=staff")).body.staff as Array<{ id: string; email: string }>;
    const oldPassword = preparer.password;
    const oldSecret = preparer.secret;
    expect((await workflow(admin, "staff.reset-mfa", { id: directory.find((item) => item.email === preparer.email)!.id })).status).toBe(200);
    await signIn(preparer);
    await expect(preparer.page.getByRole("alert").filter({ hasText: "Invalid email or password." })).toBeVisible();
    preparer.password = "Recovered-Password-2026!";
    expect(preparer.password).not.toBe(oldPassword);
    await preparer.page.goto(await mail(preparer.email));
    await preparer.page.getByLabel("New password").fill(preparer.password);
    await preparer.page.getByLabel("Confirm password").fill(preparer.password);
    await preparer.page.getByRole("button", { name: "Update password" }).click();
    await expect(preparer.page.getByText("Password updated.")).toBeVisible();
    await signIn(preparer);
    await enroll(preparer);
    expect(preparer.secret).not.toBe(oldSecret);
  });

  await test.step("customer MFA is enforced at sign-in once enabled", async () => {
    await otherCustomer.page.goto("/account-settings");
    await otherCustomer.page.getByRole("button", { name: "Set up authenticator MFA" }).click();
    otherCustomer.secret = (await otherCustomer.page.locator("code").innerText()).trim();
    await otherCustomer.page.getByLabel("Current authenticator code").fill(await totp(otherCustomer));
    await otherCustomer.page.getByRole("button", { name: "Confirm MFA setup" }).click();
    await expect(otherCustomer.page.getByRole("region", { name: "Recovery codes" })).toBeVisible();
    await signIn(otherCustomer);
    await expect(otherCustomer.page.getByLabel("Authenticator code", { exact: true })).toBeVisible();
    await signIn(otherCustomer, "totp");
    await expect(otherCustomer.page).toHaveURL(/\/dashboard$/);
  });
});
