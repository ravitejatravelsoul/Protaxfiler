// User acceptance: customer, preparer, reviewer and administrator complete their work through
// the visible screens only. The one command-line step is the first super-administrator, which
// has no screen by design. The database is read only to confirm what the screens reported.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, expectNoSidewaysScroll } from "../support/accessibility";
import {
  accept, address, assign, configureSyntheticPaymentInstructions, confirmInformation, connectDatabase, database, enroll, invite, openTab, password, person, signIn, totp, unlockFinancialActions, type Person,
} from "./postgres-helpers";
import { startApplication, stopApplication, type ApplicationServer } from "./postgres-server";

let server: ApplicationServer;

test.beforeAll(async () => {
  server = await startApplication();
  await connectDatabase();
  // Test-database housekeeping so reruns start from the same place.
  await database.query("DELETE FROM auth_rate_limits WHERE key_hash LIKE 'lead:%'");
  await database.query("UPDATE referral_campaigns SET enabled=false");
});

test.afterAll(async () => {
  await database?.query("UPDATE referral_campaigns SET enabled=false").catch(() => {});
  await database?.end();
  if (server) await stopApplication(server);
});

const pdf = (label: string) => ({ name: `synthetic-${label}.pdf`, mimeType: "application/pdf",
  buffer: Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Synthetic (${label} ${Date.now()}) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`) });
const shown = (page: Page, text: string | RegExp) => expect(page.getByText(text).locator("visible=true").first()).toBeVisible();

/** Desktop and mobile: no sideways scrolling, no serious accessibility finding, one picture each. */
async function capture(who: Person, name: string) {
  const page = who.page;
  const before = page.viewportSize()!;
  await page.addStyleTag({ content: "nextjs-portal{display:none}" });
  for (const [size, width] of [["desktop", 1440], ["mobile", 390]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSidewaysScroll(page, `${name} at ${width}`);
    await expectAccessible(page, `${name} at ${width}`);
    await page.screenshot({ path: `docs/review/screenshots/acceptance/${size}-${name}.jpg`, fullPage: true, type: "jpeg", quality: 60 });
  }
  await page.setViewportSize(before);
}

async function register(who: Person, first: string, last: string, url = "/register") {
  const page = who.page;
  await page.goto(url);
  await page.getByLabel("First name").fill(first);
  await page.getByLabel("Last name").fill(last);
  await page.getByLabel("Email address").fill(who.email);
  await page.getByLabel("Create password").fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await page.goto((await page.getByRole("link", { name: "Open local verification link" }).getAttribute("href"))!);
  await signIn(who);
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function openCase(who: Person, filingId: string, tab?: string) {
  await who.page.goto(`/queue?applicationId=${filingId}`);
  await expect(who.page.getByText(filingId, { exact: true })).toBeVisible();
  if (tab) await openTab(who.page, tab);
}

async function caseStatus(who: Person, status: string, reason = "") {
  if (reason) await who.page.getByLabel(/^Reason \(required/).fill(reason);
  await who.page.getByRole("button", { name: status, exact: true }).click();
  await expect(who.page.getByRole("region", { name: "Case summary" })).toContainText(status);
}

async function uploadDocument(page: Page, file: ReturnType<typeof pdf>, button = "Upload and scan") {
  await page.getByLabel("Choose synthetic document").setInputFiles(file);
  await page.getByRole("button", { name: button }).click();
  await shown(page, "Document scanned and saved for staff review.");
  await expect(page.getByRole("button", { name: "Upload and scan" })).toBeEnabled();
}

async function uploadReturn(who: Person, label: string) {
  await openTab(who.page, "Return");
  await who.page.getByLabel("Prepared return file").setInputFiles(pdf(label));
  await who.page.getByRole("button", { name: "Upload prepared return" }).click();
  await shown(who.page, "Prepared return scanned and queued");
}

async function qualityApprove(who: Person, filingId: string) {
  await openCase(who, filingId);
  await caseStatus(who, "In Quality Review");
  await openTab(who.page, "Return");
  await who.page.getByRole("checkbox", { name: /^I verified/ }).check();
  await who.page.getByRole("button", { name: "Approve" }).click();
  await expect(who.page.getByRole("region", { name: "Case summary" })).toContainText("Ready for Customer Review");
}

test("customer, preparer, reviewer and administrator complete their work on screen", async ({ browser }) => {
  test.setTimeout(900_000);
  const superAdmin = await person(browser, address("super-uat"));
  const admin = await person(browser, address("admin-uat"));
  const preparer = await person(browser, address("preparer-uat"));
  const otherPreparer = await person(browser, address("preparer-uat2"));
  const reviewer = await person(browser, address("reviewer-uat"));
  const customer = await person(browser, address("customer-uat"));
  const friend = await person(browser, address("friend-uat"));
  const visitor = await person(browser, address("visitor-uat"));
  const errors: string[] = [];
  let filingId = "";

  await test.step("staff are invited, set passwords and enrol in MFA", async () => {
    const output = execFileSync(process.execPath, ["scripts/provision-local-staff.mjs", "--email", superAdmin.email, "--role", "super_administrator", "--test"],
      { encoding: "utf8", env: { ...process.env, ENABLE_LOCAL_WORKFLOWS: "true" } });
    superAdmin.password = /password: (\S+)/.exec(output)![1];
    await signIn(superAdmin);
    await enroll(superAdmin);
    for (const [invitee, role] of [[admin, "administrator"], [preparer, "tax_preparer"], [otherPreparer, "tax_preparer"], [reviewer, "tax_reviewer"]] as const) {
      await invite(superAdmin, invitee, role);
      await accept(invitee);
      await enroll(invitee);
    }
  });

  await test.step("the administrator opens a referral campaign", async () => {
    const page = admin.page;
    await page.goto("/referral-admin");
    await page.getByLabel("Campaign name").fill("Acceptance campaign");
    await page.getByLabel("Reward value").fill("10.00");
    await page.getByLabel("Qualifying milestone").selectOption("account_verified");
    await page.getByLabel("Terms").fill("Synthetic terms for acceptance testing.");
    await page.getByRole("checkbox", { name: "Enable this local campaign" }).check();
    await page.getByRole("button", { name: "Create campaign" }).click();
    await shown(page, "Referral campaign created.");
  });

  await test.step("a customer registers, adds MFA and signs in with it", async () => {
    await register(customer, "Avery", "Acceptance");
    customer.page.on("pageerror", (error) => errors.push(error.message));
    await customer.page.goto("/account-settings");
    await customer.page.getByRole("button", { name: "Set up authenticator MFA" }).click();
    customer.secret = (await customer.page.locator("code").innerText()).trim();
    await customer.page.getByLabel("Current authenticator code").fill(await totp(customer));
    await customer.page.getByRole("button", { name: "Confirm MFA setup" }).click();
    await expect(customer.page.getByRole("region", { name: "Recovery codes" })).toBeVisible();
    await signIn(customer, "totp");
    await expect(customer.page).toHaveURL(/\/dashboard$/);
  });

  await test.step("profile: validation, saving and reloading", async () => {
    const page = customer.page;
    await page.goto("/profile");
    await expect(page.getByLabel("First name")).toHaveValue("Avery");
    await page.getByLabel("First name").fill("");
    await page.getByRole("button", { name: "Save local profile" }).click();
    await expect(page.getByLabel("First name")).toHaveAttribute("aria-invalid", "true");
    await page.getByLabel("First name").fill("Avery");
    await page.getByLabel("Phone number").fill("555-0100 100");
    await page.getByLabel("Occupation").fill("Synthetic analyst");
    await page.getByLabel("Street address").fill("1 Sample Way");
    await page.getByLabel("City").fill("Testville");
    await page.getByLabel("State").fill("CA");
    await page.getByLabel("Postal code").fill("90000");
    await page.getByRole("button", { name: "Save local profile" }).click();
    await shown(page, "Profile saved.");
    await page.reload();
    await expect(page.getByLabel("City")).toHaveValue("Testville");
    await expect(page.getByRole("progressbar", { name: "Profile completion" })).toHaveAttribute("aria-valuenow", "100");
    await capture(customer, "customer-profile");
  });

  await test.step("a filing is opened and the questionnaire completed step by step", async () => {
    const page = customer.page;
    await page.goto("/new-filing");
    await page.getByLabel("Tax year").selectOption("2025");
    await page.getByLabel("Filing type").selectOption("Original return");
    await page.getByLabel("Federal or state").selectOption("Federal");
    await page.getByRole("button", { name: "Create local filing" }).click();
    await shown(page, "Filing workspace created.");
    filingId = (await database.query<{ id: string }>("SELECT a.id FROM applications a JOIN users u ON u.id=a.customer_id WHERE u.email=$1", [customer.email])).rows[0].id;

    await page.goto("/questionnaire");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Choose a filing status" })).toBeVisible();
    await page.getByLabel("Filing status").selectOption("Married filing jointly");
    await shown(page, "You have unsaved changes.");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByLabel("W-2 wages").check();
    await page.getByRole("button", { name: "Save and continue" }).click();
    const spouse = page.locator("section").filter({ has: page.getByRole("heading", { name: "Spouse information" }) }).last();
    await spouse.getByLabel("First name").fill("Sam");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "both spouse names" })).toBeVisible();
    await spouse.getByLabel("Last name").fill("Acceptance");
    await expect(page.getByRole("alert").filter({ hasText: "both spouse names" })).toHaveCount(0);
    await page.getByRole("button", { name: "Add dependent" }).click();
    const dependent = page.getByRole("group", { name: "Dependent 1" });
    await dependent.getByLabel("First name").fill("Drew");
    await dependent.getByLabel("Last name").fill("Acceptance");
    await capture(customer, "customer-questionnaire-household");
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByLabel("Notes for your preparer").fill("Synthetic note, reference 123-45-6789.");
    await page.getByRole("button", { name: "Save and resume later" }).click();
    await shown(page, "Your answers are saved.");
    // What was saved is still there after leaving, and it resumes on the summary.
    await page.goto("/dashboard");
    await page.goto("/questionnaire");
    await expect(page.getByRole("heading", { name: "Check your answers" }).locator("visible=true")).toBeVisible();
    await shown(page, "Drew Acceptance");
    await capture(customer, "customer-questionnaire-review");
  });

  await test.step("documents are uploaded and the filing submitted", async () => {
    const page = customer.page;
    await page.goto("/documents");
    await expect(page.getByRole("progressbar", { name: "Documents provided" })).toHaveAttribute("aria-valuenow", "0");
    await page.getByRole("button", { name: "Add W-2 wage statement" }).click();
    await expect(page.getByLabel("Category")).toHaveValue("W-2");
    await uploadDocument(page, pdf("w2"));
    await expect(page.getByRole("progressbar", { name: "Documents provided" })).toHaveAttribute("aria-valuenow", "100");
    await page.goto("/questionnaire");
    await page.getByRole("button", { name: "Submit for professional review" }).click();
    await shown(page, "Confirm your filing information for this tax year before submitting.");
    await confirmInformation(customer);
    await capture(customer, "customer-filing-information");
    await page.getByRole("button", { name: "Submit for professional review" }).click();
    await shown(page, "Filing submitted for staff review.");
    await expect(page.getByLabel("Filing status")).toBeDisabled();
  });

  await test.step("the administrator assigns staff", async () => {
    await signIn(admin, "totp");
    await expect(admin.page).toHaveURL(/\/admin$/);
    await assign(admin, filingId, preparer, reviewer);
  });

  await test.step("the preparer reads the case by section, rejects a file and asks for another", async () => {
    await signIn(preparer, "totp");
    await expect(preparer.page).toHaveURL(/\/workspace$/);
    preparer.page.on("pageerror", (error) => errors.push(error.message));
    await openCase(preparer, filingId);
    const page = preparer.page;
    await expect(page.locator("main pre")).toHaveCount(0);
    await capture(preparer, "staff-overview");
    await openTab(page, "Personal");
    await shown(page, "Sam Acceptance");
    await shown(page, "Drew Acceptance");
    await capture(preparer, "staff-household");
    await openTab(page, "Questionnaire");
    await shown(page, "Married filing jointly");
    // An identifier typed into free text is not shown.
    await shown(page, "[number hidden]");
    await expect(page.getByRole("tabpanel")).not.toContainText("123-45-6789");
    await capture(preparer, "staff-questionnaire");
    await openTab(page, "Income");
    await shown(page, "1 × W-2");
    await capture(preparer, "staff-income");

    // Tabs follow the keyboard pattern.
    await page.getByRole("tab", { name: /^Income/ }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: /^Documents/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: /^Documents/ })).toBeFocused();

    await caseStatus(preparer, "In Preparation");
    await page.getByRole("textbox", { name: "Review note (required to reject)" }).fill("The synthetic W-2 is unreadable.");
    await capture(preparer, "staff-documents");
    await page.getByRole("button", { name: "Reject" }).click();
    await shown(page, "Document rejected.");
    await openTab(page, "Requests");
    await page.getByLabel("Category").selectOption("W-2");
    await page.getByLabel("Instructions").fill("Upload a clear synthetic W-2.");
    await page.getByRole("button", { name: "Save document request" }).click();
    await shown(page, "Additional document request saved.");
    await capture(preparer, "staff-requests");
    await caseStatus(preparer, "Awaiting Customer Documents", "Waiting for a clear W-2.");
  });

  await test.step("the customer responds to the request", async () => {
    const page = customer.page;
    await page.goto("/dashboard");
    await expect(page.getByRole("region", { name: "Outstanding requests" })).toContainText("Upload a clear synthetic W-2.");
    await page.goto("/documents");
    await shown(page, "The synthetic W-2 is unreadable.");
    await capture(customer, "customer-documents");
    await page.getByRole("button", { name: "Upload for this request" }).click();
    await uploadDocument(page, pdf("w2-clear"));
    await shown(page, "Nothing is waiting on you right now.");
  });

  await test.step("preparer and customer exchange messages", async () => {
    await customer.page.goto("/messages");
    const mine = customer.page.getByRole("region", { name: "Secure messages" });
    await mine.getByRole("textbox", { name: "Message" }).fill("Is the new copy readable?");
    await mine.getByRole("button", { name: "Send message" }).click();
    await shown(customer.page, "Secure message saved.");
    await openCase(preparer, filingId, "Messages");
    const theirs = preparer.page.getByRole("region", { name: "Secure messages" });
    await expect(theirs).toContainText("Is the new copy readable?");
    await theirs.getByRole("textbox", { name: "Message" }).fill("Yes, it is readable. Thank you.");
    await theirs.getByRole("button", { name: "Send message" }).click();
    await shown(preparer.page, "Secure message saved.");
    await capture(preparer, "staff-messages");
    await customer.page.goto("/messages");
    await expect(mine).toContainText("Yes, it is readable.");
  });

  await test.step("the preparer approves, completes a task and uploads the return", async () => {
    const page = preparer.page;
    await openCase(preparer, filingId);
    await caseStatus(preparer, "In Preparation");
    await openTab(page, "Documents");
    await page.getByRole("button", { name: "Approve" }).click();
    await shown(page, "Document approved.");
    await openTab(page, "Tasks");
    await page.getByLabel("Task title").fill("Reconcile synthetic wages");
    await page.getByRole("button", { name: "Create task" }).click();
    const tasks = page.getByRole("region", { name: "Preparation task list" });
    await tasks.getByRole("button", { name: "Mark complete" }).click();
    await expect(tasks.getByRole("button", { name: "Mark complete" })).toHaveCount(0);
    await capture(preparer, "staff-tasks-history");
    await uploadReturn(preparer, "return-v1");
    await caseStatus(preparer, "Ready for Quality Review");
  });

  await test.step("the reviewer approves the return", async () => {
    await signIn(reviewer, "totp");
    await expect(reviewer.page).toHaveURL(/\/workspace$/);
    await qualityApprove(reviewer, filingId);
    await capture(reviewer, "staff-return-review");
  });

  await test.step("the customer asks for a correction, then acknowledges the corrected return", async () => {
    const page = customer.page;
    await page.goto("/filing-review");
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download approved return copy" }).click();
    expect((await download).suggestedFilename()).toContain("Prepared");
    await capture(customer, "customer-return-review");
    await page.getByLabel("What needs to be corrected?").fill("Please correct the synthetic city.");
    await page.getByRole("button", { name: "Request a correction" }).click();
    await shown(page, "Correction request sent to your tax professional.");

    await openCase(preparer, filingId, "Return");
    await shown(preparer.page, "Please correct the synthetic city.");
    await caseStatus(preparer, "In Preparation");
    await uploadReturn(preparer, "return-v2");
    await caseStatus(preparer, "Ready for Quality Review");
    await qualityApprove(reviewer, filingId);

    await page.goto("/filing-review");
    await page.getByRole("button", { name: "Acknowledge receipt of review copy" }).click();
    await shown(page, "Version 2 · Review receipt recorded");
    await capture(customer, "customer-return-receipt");
  });

  await test.step("support: a case is opened, assigned, answered and followed up", async () => {
    const page = customer.page;
    await page.goto("/help");
    const subject = `Acceptance question ${Date.now()}`;
    await page.getByLabel("Subject").fill(subject);
    await page.getByLabel("Category").selectOption("filing");
    await page.getByLabel("How can we help?").fill("Synthetic support question.");
    await page.getByRole("button", { name: "Save support case" }).click();
    await expect(page.getByRole("button", { name: new RegExp(subject) })).toBeVisible();

    await admin.page.goto("/support");
    await admin.page.getByLabel("Search cases").fill(subject);
    await admin.page.getByRole("button", { name: "Search", exact: true }).click();
    await admin.page.getByRole("button", { name: new RegExp(subject) }).click();
    await admin.page.getByLabel("Assign staff").fill(preparer.email);
    await admin.page.getByRole("button", { name: "Save case routing" }).click();
    await expect.poll(async () => (await database.query("SELECT 1 FROM support_requests s JOIN users u ON u.id=s.assigned_staff_id WHERE u.email=$1", [preparer.email])).rowCount).toBe(1);

    await preparer.page.goto("/support-queue");
    await preparer.page.getByRole("button", { name: new RegExp(subject) }).click();
    await preparer.page.getByLabel("Reply").fill("Synthetic answer from your preparer.");
    await preparer.page.getByRole("button", { name: "Save reply" }).click();
    await expect(preparer.page.getByRole("listitem").filter({ hasText: "Synthetic answer from your preparer." })).toBeVisible();

    await page.goto("/help");
    await expect(page.getByRole("listitem").filter({ hasText: "Synthetic answer from your preparer." })).toBeVisible();
    await page.getByLabel("Reply").fill("Thank you, that answers it.");
    await page.getByRole("button", { name: "Save reply" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Thank you, that answers it." })).toBeVisible();
    await capture(customer, "customer-support");
  });

  await test.step("invoice: customer reports a manual payment and an administrator verifies it", async () => {
    await configureSyntheticPaymentInstructions(admin, "Synthetic acceptance-test instructions only. No transfer can be made.");
    const page = admin.page;
    await page.goto("/billing");
    await unlockFinancialActions(admin);
    await page.getByRole("combobox", { name: /^Customer/ }).selectOption({ label: `Avery Acceptance · ${customer.email}` });
    await page.getByLabel("Service description").fill("Acceptance preparation service");
    await page.getByLabel("Service charge (USD)").fill("150.00");
    await page.getByRole("button", { name: "Create invoice" }).click();
    await shown(page, "Invoice saved.");
    await customer.page.goto("/payments");
    const customerInvoice = customer.page.getByRole("listitem", { name: "Invoice Acceptance preparation service" });
    await customerInvoice.getByLabel("Method").selectOption("zelle");
    await customerInvoice.getByLabel("Amount sent (USD)").fill("50.00");
    await customerInvoice.getByLabel("Date sent").fill(new Date().toISOString().slice(0, 10));
    await customerInvoice.getByLabel("Non-sensitive transaction reference").fill(`SYNTHETIC-${randomUUID()}`);
    await customerInvoice.getByRole("button", { name: "Report external payment" }).click();
    await shown(customer.page, "Payment report saved for staff verification. The invoice is not marked paid yet.");
    await expect(customerInvoice).toContainText("Balance $150.00");
    await page.goto("/billing");
    await unlockFinancialActions(admin);
    const pendingInvoice = page.getByRole("listitem", { name: "Invoice Acceptance preparation service" }).first();
    await pendingInvoice.getByRole("button", { name: "Verify payment" }).click();
    await expect(pendingInvoice).toContainText("Balance $100.00");
  });

  await test.step("referral: a friend registers from the shared link and the reward is approved and used", async () => {
    await customer.page.goto("/referrals");
    const code = await customer.page.getByTestId("referral-code").innerText();
    await register(friend, "Fran", "Friendly", `/register?ref=${code}`);
    await admin.page.goto("/referral-admin");
    const row = admin.page.getByRole("listitem", { name: "Referral of Fran Friendly" }).first();
    await row.getByRole("button", { name: "Qualify" }).click();
    await row.getByRole("button", { name: "Approve local credit" }).click();
    await expect(row).toContainText("approved");

    await customer.page.goto("/referrals");
    await expect(customer.page.getByTestId("credit-balance")).toHaveText("$10.00");
    await expect(customer.page.locator("main")).toContainText("Fran F.");
    await expect(customer.page.locator("main")).not.toContainText(friend.email);
    await capture(customer, "customer-referrals");
    await customer.page.goto("/payments");
    const own = customer.page.getByRole("listitem", { name: "Invoice Acceptance preparation service" });
    await own.getByRole("button", { name: "Apply referral credit" }).click();
    await shown(customer.page, "Referral credit applied to the invoice.");
    await expect(own).toContainText("Balance $90.00");
    await capture(customer, "customer-invoices");
    // The friend sees none of the referrer's records.
    await friend.page.goto("/payments");
    await shown(friend.page, "No invoices to show.");
  });

  await test.step("appointments: only the assigned preparer sees who they are meeting", async () => {
    const contact = visitor.page;
    await contact.goto("/contact");
    await contact.getByLabel("Your name").fill("Morgan Visitor");
    await contact.getByLabel("Email address").fill(visitor.email);
    await contact.getByRole("textbox", { name: "How can we help?" }).fill("I would like a synthetic consultation.");
    await contact.getByRole("button", { name: "Save local inquiry" }).click();
    await shown(contact, "Your inquiry was saved locally for this demo.");

    await admin.page.goto("/leads");
    const lead = admin.page.getByRole("region", { name: `Lead ${visitor.email}` });
    await lead.getByLabel("Assign staff email").fill(preparer.email);
    await lead.getByRole("button", { name: "Save lead" }).click();
    await lead.getByLabel("Date and time").fill("2032-05-04T10:00");
    await lead.getByRole("button", { name: "Schedule appointment" }).click();
    await expect(lead.getByTestId("appointment")).toContainText("2032-05-04 10:00");

    await preparer.page.goto("/workspace");
    const upcoming = preparer.page.getByRole("region", { name: "Upcoming appointments" });
    await expect(upcoming).toContainText("Morgan Visitor");
    await expect(upcoming).not.toContainText(visitor.email);
    await capture(preparer, "staff-workspace");
    await signIn(otherPreparer, "totp");
    await expect(otherPreparer.page).toHaveURL(/\/workspace$/);
    await otherPreparer.page.goto("/workspace");
    await expect(otherPreparer.page.getByRole("region", { name: "Upcoming appointments" })).toContainText("No upcoming appointments.");
    await expect(otherPreparer.page.locator("main")).not.toContainText("Morgan Visitor");

    await lead.getByLabel("Cancellation reason").fill("Synthetic calendar change.");
    await lead.getByRole("button", { name: "Cancel appointment" }).click();
    await expect(lead.getByTestId("appointment")).toContainText("Not scheduled");
    await preparer.page.goto("/workspace");
    await expect(upcoming).toContainText("No upcoming appointments.");
  });

  await test.step("administrative permissions", async () => {
    for (const route of ["/admin", "/staff", "/leads", "/billing"]) {
      await preparer.page.goto(route);
      await expect(preparer.page, route).toHaveURL(/\/workspace$/);
    }
    await customer.page.goto("/workspace");
    await expect(customer.page).toHaveURL(/\/dashboard$/);
    // The unassigned preparer has no case to open.
    await otherPreparer.page.goto(`/queue?applicationId=${filingId}`);
    await shown(otherPreparer.page, "No applications are currently assigned to this workspace.");

    await admin.page.goto("/staff");
    const row = admin.page.getByRole("listitem").filter({ hasText: otherPreparer.email });
    await row.getByRole("button", { name: "Suspend" }).click();
    await expect(row.getByRole("button", { name: "Reactivate" })).toBeVisible();
    await otherPreparer.page.goto("/workspace");
    await expect(otherPreparer.page).toHaveURL(/\/login/);
    await row.getByRole("button", { name: "Reactivate" }).click();
    await expect(row.getByRole("button", { name: "Suspend" })).toBeVisible();
    expect(errors).toEqual([]);
  });
});
