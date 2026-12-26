import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const baseURL = "http://localhost:3100";
const screenshotDirectory = path.join(process.cwd(), "docs", "review", "screenshots");
const demoPassword = "demo";

async function postJson(api: APIRequestContext, route: string, data: unknown) {
  return api.post(`${baseURL}${route}`, {
    headers: { Origin: baseURL },
    data,
  });
}

async function registerAndLogin(page: Page, email: string, firstName: string, referralCode = "") {
  await page.goto("/register");
  await page.getByLabel("First name").fill(firstName);
  await page.getByLabel("Last name").fill("Example");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Create password").fill("Synthetic-Password-2025!");
  await page.getByLabel("Confirm password").fill("Synthetic-Password-2025!");
  if (referralCode) await page.getByLabel("Referral code (optional)").fill(referralCode);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  const verificationLink = page.getByRole("link", { name: "Open local verification link" });
  await expect(verificationLink).toBeVisible();
  const verificationUrl = await verificationLink.getAttribute("href");
  await page.goto(verificationUrl!);
  await expect(page).toHaveURL(/\/login\?verified=1/);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("Synthetic-Password-2025!");
  await page.getByRole("button", { name: "Sign in securely" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

function totpCode(secret: string, now = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const character of secret) bits += alphabet.indexOf(character).toString(2).padStart(5, "0");
  const key = Buffer.alloc(Math.floor(bits.length / 8));
  for (let index = 0; index < key.length; index += 1) {
    key[index] = Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2);
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

async function signInAsDemo(page: Page, email: string, password = demoPassword) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in securely" }).click();
  const destination = email.startsWith("admin@")
    ? /\/admin$/
    : email.startsWith("demo@")
      ? /\/dashboard$/
      : /\/workspace$/;
  await expect(page).toHaveURL(destination);
}

test("registration, tenant boundaries, tax workflow, documents, referrals, leads and support", async ({ page, browser }) => {
  fs.mkdirSync(screenshotDirectory, { recursive: true });
  const health = await page.request.get(`${baseURL}/api/health`);
  expect(health.status()).toBe(200);
  expect((await health.json()).status).toBe("ok");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await expect(page.locator("body")).toContainText("Protaxfiler");
  await page.screenshot({ path: path.join(screenshotDirectory, "homepage-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(screenshotDirectory, "homepage-mobile.png"), fullPage: true });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await registerAndLogin(page, "customer-a@synthetic.protaxfiler.test", "Customer A", "DEMO-MARIA");
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-dashboard.png"), fullPage: true });

  const customerA = page.context().request;
  const createdA = await postJson(customerA, "/api/workflows", {
    action: "filing.create",
    data: { taxYear: 2025, filingType: "Original return", filingScope: "Federal and state" },
  });
  expect(createdA.status(), await createdA.text()).toBe(201);
  const { filingId: filingA } = await createdA.json() as { filingId: string };
  const createdPriorYear = await postJson(customerA, "/api/workflows", {
    action: "filing.create",
    data: { taxYear: 2024, filingType: "Original return", filingScope: "Federal and state" },
  });
  expect(createdPriorYear.status()).toBe(201);
  expect((await postJson(customerA, "/api/workflows", {
    action: "filing.create",
    data: { taxYear: 2025, filingType: "Original return", filingScope: "Federal" },
  })).status()).toBe(409);

  const questionnaire = {
    filingStatus: "Married filing jointly",
    incomeSources: ["W-2 wages", "Self-employment", "Rental"],
    businessIncome: "Synthetic side business details.",
    rentalIncome: "Synthetic rental details.",
    notes: "Synthetic test details only",
  };
  expect((await postJson(customerA, "/api/workflows", {
    action: "questionnaire.save",
    data: {
      filingId: filingA,
      answers: questionnaire,
      household: {
        spouse: { firstName: "Taylor", lastName: "Synthetic", relationship: "spouse" },
        dependents: [{ firstName: "Jamie", lastName: "Synthetic", relationship: "child", details: "Synthetic test dependent." }],
      },
    },
  })).status()).toBe(200);
  expect((await postJson(customerA, "/api/workflows", { action: "filing.submit", data: { filingId: filingA } })).status()).toBe(200);

  const customerBContext = await browser.newContext();
  const customerBPage = await customerBContext.newPage();
  await registerAndLogin(customerBPage, "customer-b@synthetic.protaxfiler.test", "Customer B");
  const customerB = customerBContext.request;
  const createdB = await postJson(customerB, "/api/workflows", {
    action: "filing.create",
    data: { taxYear: 2025, filingType: "Original return", filingScope: "Federal" },
  });
  expect(createdB.status()).toBe(201);
  const { filingId: filingB } = await createdB.json() as { filingId: string };
  expect([403, 404]).toContain((await customerB.get(`${baseURL}/api/workflows?resource=application&applicationId=${filingA}`)).status());
  expect([403, 404]).toContain((await customerA.get(`${baseURL}/api/workflows?resource=application&applicationId=${filingB}`)).status());

  const preparerContext = await browser.newContext();
  const preparerPage = await preparerContext.newPage();
  await signInAsDemo(preparerPage, "preparer@protaxfiler.test");
  await expect(preparerPage).toHaveURL(/\/workspace$/);
  const preparer = preparerContext.request;
  expect([403, 404]).toContain((await preparer.get(`${baseURL}/api/workflows?resource=application&applicationId=${filingA}`)).status());

  const reviewerContext = await browser.newContext();
  const reviewerPage = await reviewerContext.newPage();
  await signInAsDemo(reviewerPage, "reviewer@protaxfiler.test");
  const reviewer = reviewerContext.request;

  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await signInAsDemo(adminPage, "admin@protaxfiler.test");
  const admin = adminContext.request;
  expect((await postJson(admin, "/api/workflows", {
    action: "filing.assign",
    data: { filingId: filingA, preparerEmail: "preparer@protaxfiler.test", reviewerEmail: "reviewer@protaxfiler.test" },
  })).status()).toBe(200);
  expect((await postJson(admin, "/api/workflows", {
    action: "filing.assign",
    data: { filingId: filingB, preparerEmail: "missing@synthetic.protaxfiler.test" },
  })).status()).toBe(400);
  expect([403, 404]).toContain((await preparer.get(`${baseURL}/api/workflows?resource=application&applicationId=${filingB}`)).status());

  expect((await postJson(preparer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "In Preparation" },
  })).status()).toBe(200);
  const documentRequestResponse = await postJson(preparer, "/api/workflows", {
    action: "document.request",
    data: { filingId: filingA, category: "W-2", instructions: "Upload the synthetic 2025 W-2 example." },
  });
  expect(documentRequestResponse.status()).toBe(201);
  const openRequests = await customerA.get(`${baseURL}/api/workflows?resource=documents&applicationId=${filingA}`);
  const { requests } = await openRequests.json() as { requests: Array<{ id: string }> };
  expect(requests).toHaveLength(1);

  const validPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
  const uploaded = await customerA.post(`${baseURL}/api/documents`, {
    headers: { Origin: baseURL },
    multipart: {
      applicationId: filingA,
      category: "W-2",
      requestId: requests[0].id,
      file: { name: "synthetic-w2.pdf", mimeType: "application/pdf", buffer: validPdf },
    },
  });
  expect(uploaded.status()).toBe(201);
  const { documentId: w2DocumentId } = await uploaded.json() as { documentId: string };
  expect([403, 404]).toContain((await customerB.get(`${baseURL}/api/documents/${w2DocumentId}`)).status());
  expect((await postJson(preparer, "/api/workflows", {
    action: "document.review",
    data: { documentId: w2DocumentId, decision: "approved" },
  })).status()).toBe(200);

  const invalidUpload = await customerA.post(`${baseURL}/api/documents`, {
    headers: { Origin: baseURL },
    multipart: {
      applicationId: filingA,
      category: "1099",
      file: { name: "invalid.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a PDF") },
    },
  });
  expect(invalidUpload.status()).toBe(415);
  const oversizedUpload = await customerA.post(`${baseURL}/api/documents`, {
    headers: { Origin: baseURL },
    multipart: {
      applicationId: filingA,
      category: "1099",
      file: { name: "oversized.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) },
    },
  });
  expect(oversizedUpload.status()).toBe(413);

  const malwareAttempt = await customerA.post(`${baseURL}/api/documents`, {
    headers: { Origin: baseURL },
    multipart: {
      applicationId: filingA,
      category: "1099",
      file: { name: "synthetic-antivirus-test.pdf", mimeType: "application/pdf", buffer: Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*") },
    },
  });
  expect(malwareAttempt.status()).toBe(415);

  const preparedUpload = await preparer.post(`${baseURL}/api/documents`, {
    headers: { Origin: baseURL },
    multipart: {
      applicationId: filingA,
      category: "Prepared return",
      file: { name: "synthetic-prepared-return.pdf", mimeType: "application/pdf", buffer: validPdf },
    },
  });
  expect(preparedUpload.status()).toBe(201);
  const { documentId: originalReturnId } = await preparedUpload.json() as { documentId: string };
  expect((await postJson(preparer, "/api/workflows", {
    action: "document.review",
    data: { documentId: originalReturnId, decision: "approved" },
  })).status()).toBe(403);

  expect((await postJson(preparer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "Ready for Quality Review" },
  })).status()).toBe(200);
  expect((await postJson(reviewer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "In Quality Review" },
  })).status()).toBe(200);
  expect((await postJson(reviewer, "/api/workflows", {
    action: "document.review",
    data: { documentId: originalReturnId, decision: "approved", note: "Synthetic review approved." },
  })).status()).toBe(200);
  expect((await postJson(reviewer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "Ready for Customer Review" },
  })).status()).toBe(200);
  expect((await customerA.get(`${baseURL}/api/documents/${originalReturnId}`)).status()).toBe(200);

  expect((await postJson(admin, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "In Preparation" },
  })).status()).toBe(200);
  const replacementUpload = await preparer.post(`${baseURL}/api/documents`, {
    headers: { Origin: baseURL },
    multipart: {
      applicationId: filingA,
      category: "Prepared return",
      replaceDocumentId: originalReturnId,
      file: { name: "synthetic-prepared-return-v2.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n") },
    },
  });
  expect(replacementUpload.status()).toBe(201);
  const { documentId: replacementId } = await replacementUpload.json() as { documentId: string };
  expect((await postJson(preparer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "Ready for Quality Review" },
  })).status()).toBe(200);
  expect((await postJson(reviewer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "In Quality Review" },
  })).status()).toBe(200);
  expect((await postJson(reviewer, "/api/workflows", {
    action: "document.review",
    data: { documentId: replacementId, decision: "approved", note: "Synthetic replacement verified." },
  })).status()).toBe(200);
  expect((await customerA.get(`${baseURL}/api/documents/${originalReturnId}`)).status()).toBe(403);
  expect((await customerA.get(`${baseURL}/api/documents/${replacementId}`)).status()).toBe(200);
  expect((await postJson(reviewer, "/api/workflows", {
    action: "filing.status",
    data: { filingId: filingA, status: "Ready for Customer Review" },
  })).status()).toBe(200);
  const acknowledgement = await postJson(customerA, "/api/workflows", {
    action: "filing.customer-review",
    data: { filingId: filingA },
  });
  expect(acknowledgement.status()).toBe(200);
  expect((await acknowledgement.json()).message).toContain("not a signature or filing authorization");

  const referralResponse = await admin.get(`${baseURL}/api/workflows?resource=referral-admin`);
  const referralData = await referralResponse.json() as { referrals: Array<{ id: string; referred_name: string }> };
  const customerReferral = referralData.referrals.find((item) => item.referred_name === "Customer A Example");
  expect(customerReferral).toBeTruthy();
  expect((await postJson(admin, "/api/workflows", {
    action: "referral.update",
    data: { id: customerReferral!.id, status: "qualified" },
  })).status()).toBe(200);
  expect((await postJson(admin, "/api/workflows", {
    action: "referral.approve",
    data: { id: customerReferral!.id },
  })).status()).toBe(200);
  expect((await postJson(admin, "/api/workflows", {
    action: "referral.approve",
    data: { id: customerReferral!.id },
  })).status()).toBe(409);
  const referrerContext = await browser.newContext();
  const referrerPage = await referrerContext.newPage();
  await signInAsDemo(referrerPage, "demo@protaxfiler.test");
  const referrer = referrerContext.request;
  const referralState = await referrer.get(`${baseURL}/api/workflows?resource=referrals`);
  const { ledger } = await referralState.json() as { ledger: Array<{ id: string; entry_type: string }> };
  const credit = ledger.find((item) => item.entry_type === "credit");
  expect(credit).toBeTruthy();
  expect((await postJson(referrer, "/api/workflows", {
    action: "referral.redeem",
    data: { creditId: credit!.id },
  })).status()).toBe(200);
  expect((await postJson(referrer, "/api/workflows", {
    action: "referral.redeem",
    data: { creditId: credit!.id },
  })).status()).toBe(409);

  const lead = await postJson(customerA, "/api/workflows", {
    action: "lead.create",
    data: { name: "Synthetic consultation lead", email: "lead@synthetic.protaxfiler.test", message: "Consultation request for automated testing." },
  });
  expect(lead.status()).toBe(201);
  const leadsResponse = await admin.get(`${baseURL}/api/workflows?resource=leads`);
  const leadsData = await leadsResponse.json() as { leads: Array<{ id: string; name: string }> };
  const createdLead = leadsData.leads.find((item) => item.name === "Synthetic consultation lead");
  expect(createdLead).toBeTruthy();
  expect((await postJson(admin, "/api/workflows", {
    action: "lead.update",
    data: { id: createdLead!.id, status: "Contacted", staffEmail: "preparer@protaxfiler.test", appointmentAt: "2026-10-15T10:30", timezone: "America/Los_Angeles" },
  })).status()).toBe(200);
  const competingLeadResponse = await postJson(customerB, "/api/workflows", {
    action: "lead.create",
    data: { name: "Synthetic overlapping consultation", email: "overlap@synthetic.protaxfiler.test", message: "Appointment conflict test." },
  });
  expect(competingLeadResponse.status()).toBe(201);
  const competingLeads = await admin.get(`${baseURL}/api/workflows?resource=leads`);
  const competingLeadId = ((await competingLeads.json()) as { leads: Array<{ id: string; name: string }> }).leads.find((item) => item.name === "Synthetic overlapping consultation")?.id;
  expect(competingLeadId).toBeTruthy();
  expect((await postJson(admin, "/api/workflows", {
    action: "lead.update",
    data: { id: competingLeadId, status: "Qualified", staffEmail: "preparer@protaxfiler.test", appointmentAt: "2026-10-15T10:30", timezone: "America/Los_Angeles" },
  })).status()).toBe(409);
  expect((await postJson(customerB, "/api/workflows", {
    action: "support.create",
    data: { subject: "Synthetic support request", category: "documents", message: "Support-flow test only." },
  })).status()).toBe(201);
  const support = await customerB.get(`${baseURL}/api/workflows?resource=support`);
  const supportData = await support.json() as { supportRequests: Array<{ id: string; status: string }> };
  expect(supportData.supportRequests).toHaveLength(1);
  const supportId = supportData.supportRequests[0].id;
  expect((await postJson(admin, "/api/workflows", {
    action: "support.update",
    data: { id: supportId, status: "in_progress", priority: "high", staffEmail: "preparer@protaxfiler.test" },
  })).status()).toBe(200);
  const staffSupport = await preparer.get(`${baseURL}/api/workflows?resource=support`);
  expect((await staffSupport.json()).supportRequests).toHaveLength(1);
  expect((await postJson(preparer, "/api/workflows", {
    action: "support.reply",
    data: { id: supportId, message: "Internal triage note.", internal: true },
  })).status()).toBe(201);
  expect(await (await customerB.get(`${baseURL}/api/workflows?resource=support`)).text()).not.toContain("Internal triage note.");
  expect((await postJson(preparer, "/api/workflows", {
    action: "support.reply",
    data: { id: supportId, message: "Customer-visible support response." },
  })).status()).toBe(201);
  expect(await (await customerB.get(`${baseURL}/api/workflows?resource=support`)).text()).toContain("Customer-visible support response.");
  expect((await postJson(preparer, "/api/workflows", {
    action: "support.update",
    data: { id: supportId, status: "resolved" },
  })).status()).toBe(200);
  expect((await postJson(customerB, "/api/workflows", {
    action: "support.reply",
    data: { id: supportId, message: "Reopen this synthetic case." },
  })).status()).toBe(201);
  expect(((await (await customerB.get(`${baseURL}/api/workflows?resource=support`)).json()).supportRequests[0] as { status: string }).status).toBe("open");
  expect([403, 404]).toContain((await postJson(reviewer, "/api/workflows", {
    action: "support.reply",
    data: { id: supportId, message: "Unassigned staff cannot access this case." },
  })).status());

  const notifications = await customerA.get(`${baseURL}/api/workflows?resource=notifications`);
  const notificationData = await notifications.json() as { notifications: Array<{ id: string; category: string }>; unreadCount: number };
  expect(notificationData.notifications.some((item) => item.category === "documents")).toBe(true);
  expect(notificationData.unreadCount).toBeGreaterThan(0);
  const customerNotice = notificationData.notifications[0];
  expect([403, 404]).toContain((await postJson(customerB, "/api/workflows", { action: "notification.read", data: { id: customerNotice.id } })).status());
  expect((await postJson(customerA, "/api/workflows", { action: "notification.read", data: { id: customerNotice.id } })).status()).toBe(200);
  expect((await postJson(customerA, "/api/workflows", { action: "notification.preferences", data: { category: "documents", enabled: false } })).status()).toBe(200);

  const reportResponse = await admin.get(`${baseURL}/api/workflows?resource=reports`);
  expect(reportResponse.status()).toBe(200);
  const report = await reportResponse.json() as { metrics: { customers: number; activeApplications: number; openSupport: number } };
  expect(report.metrics.customers).toBeGreaterThanOrEqual(2);
  expect(report.metrics.activeApplications).toBeGreaterThan(0);
  expect(report.metrics.openSupport).toBeGreaterThan(0);
  expect((await admin.get(`${baseURL}/api/workflows?resource=audit`)).status()).toBe(200);
  expect((await customerA.get(`${baseURL}/api/workflows?resource=reports`)).status()).toBe(403);
  expect((await admin.get(`${baseURL}/api/workflows?resource=customers`)).status()).toBe(200);
  expect((await admin.get(`${baseURL}/api/workflows?resource=staff`)).status()).toBe(200);

  await page.goto("/dashboard");
  await expect(page.getByText("Welcome back, Customer A Example")).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-dashboard-workflow.png"), fullPage: true });
  await page.goto("/questionnaire");
  // A submitted filing opens on the summary of its answers.
  await expect(page.getByRole("heading", { name: "Check your answers" })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filing status")).toHaveValue("Married filing jointly");
  await expect(page.getByLabel("Self-employment context")).toHaveValue("Synthetic side business details.");
  await expect(page.getByLabel("Rental context")).toHaveValue("Synthetic rental details.");
  await expect(page.getByLabel("First name").nth(0)).toHaveValue("Taylor");
  await expect(page.getByLabel("First name").nth(1)).toHaveValue("Jamie");
  await expect(page.getByText("Dependent eligibility documents requested by your preparer")).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-questionnaire.png"), fullPage: true });
  await page.goto("/filing-review");
  await expect(page.getByText("Prepared return · 2025")).toBeVisible();
  await expect(page.getByRole("link", { name: "Download approved return copy" })).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-return-review.png"), fullPage: true });

  await adminPage.goto("/admin");
  await expect(adminPage.getByText("Assigned tax applications")).toBeVisible();
  await adminPage.screenshot({ path: path.join(screenshotDirectory, "administrator-workspace.png"), fullPage: true });
  await adminPage.goto("/reports");
  await expect(adminPage.getByText("Applications by tax year and status")).toBeVisible();
  await page.goto("/notifications");
  await expect(page.getByText("Notification inbox")).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-notifications.png"), fullPage: true });
  await adminPage.goto("/support");
  await expect(adminPage.getByText("Support queue")).toBeVisible();
  await adminPage.screenshot({ path: path.join(screenshotDirectory, "admin-support.png"), fullPage: true });
  await adminPage.goto("/staff");
  await expect(adminPage.getByText("Staff accounts and access")).toBeVisible();
  await adminPage.screenshot({ path: path.join(screenshotDirectory, "staff-management.png"), fullPage: true });
  await adminPage.goto("/customers");
  await expect(adminPage.getByText("Customer directory")).toBeVisible();
  await adminPage.screenshot({ path: path.join(screenshotDirectory, "customer-management.png"), fullPage: true });
  await reviewerPage.goto("/workspace");
  await expect(reviewerPage.getByText("Assigned tax applications")).toBeVisible();
  await reviewerPage.screenshot({ path: path.join(screenshotDirectory, "reviewer-workspace.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-dashboard-mobile.png"), fullPage: true });

  await page.goto("/documents");
  await expect(page.getByText("Tax-year document checklist")).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-documents.png"), fullPage: true });
  await preparerPage.goto("/workspace");
  await expect(preparerPage.getByText("Assigned tax applications")).toBeVisible();
  await preparerPage.screenshot({ path: path.join(screenshotDirectory, "staff-workspace.png"), fullPage: true });

  expect((await postJson(admin, "/api/workflows", {
    action: "staff.update",
    data: { id: "preparer-demo", role: "tax_preparer", isActive: false },
  })).status()).toBe(200);
  expect((await preparer.get(`${baseURL}/api/workflows?resource=queue`)).status()).toBe(401);
  expect((await postJson(admin, "/api/workflows", {
    action: "staff.update",
    data: { id: "preparer-demo", role: "tax_preparer", isActive: true },
  })).status()).toBe(200);
  expect((await preparer.get(`${baseURL}/api/workflows?resource=queue`)).status()).toBe(401);
  expect((await postJson(admin, "/api/workflows", {
    action: "staff.update",
    data: { id: "preparer-demo", role: "administrator", isActive: true },
  })).status()).toBe(403);
  expect((await postJson(admin, "/api/workflows", {
    action: "staff.update",
    data: { id: "admin-demo", role: "administrator", isActive: false },
  })).status()).toBe(409);

  await customerBContext.close();
  await preparerContext.close();
  await reviewerContext.close();
  await adminContext.close();
  await referrerContext.close();
});

test("login rate limiting, MFA, password recovery, session revocation and local invoice view", async ({ page }) => {
  const api = page.context().request;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalidLogin = await postJson(api, "/api/auth", {
      email: "rate-limit@synthetic.protaxfiler.test",
      password: "incorrect synthetic password",
    });
    expect(invalidLogin.status()).toBe(401);
  }
  expect((await postJson(api, "/api/auth", {
    email: "rate-limit@synthetic.protaxfiler.test",
    password: "incorrect synthetic password",
  })).status()).toBe(429);

  await registerAndLogin(page, "customer-security@synthetic.protaxfiler.test", "Security Customer");
  await page.goto("/account-settings");
  await expect(page.getByText("Authenticator security")).toBeVisible();
  const setup = await postJson(api, "/api/security", { action: "begin-mfa" });
  expect(setup.status()).toBe(200);
  const { secret } = await setup.json() as { secret: string };
  const confirm = await postJson(api, "/api/security", { action: "confirm-mfa", code: totpCode(secret) });
  expect(confirm.status()).toBe(200);
  const { recoveryCodes } = await confirm.json() as { recoveryCodes: string[] };
  expect(recoveryCodes).toHaveLength(10);
  await page.reload();
  await expect(page.getByText("Authenticator MFA is enabled.")).toBeVisible();

  await api.delete(`${baseURL}/api/auth`);
  const missingCode = await postJson(api, "/api/auth", { email: "customer-security@synthetic.protaxfiler.test", password: "Synthetic-Password-2025!" });
  expect(missingCode.status()).toBe(401);
  expect((await missingCode.json()).mfaRequired).toBe(true);
  const recoveryLogin = await postJson(api, "/api/auth", {
    email: "customer-security@synthetic.protaxfiler.test",
    password: "Synthetic-Password-2025!",
    recoveryCode: recoveryCodes[0],
  });
  expect(recoveryLogin.status()).toBe(200);
  await api.delete(`${baseURL}/api/auth`);
  expect((await postJson(api, "/api/auth", {
    email: "customer-security@synthetic.protaxfiler.test",
    password: "Synthetic-Password-2025!",
    recoveryCode: recoveryCodes[0],
  })).status()).toBe(401);
  expect((await postJson(api, "/api/auth", {
    email: "customer-security@synthetic.protaxfiler.test",
    password: "Synthetic-Password-2025!",
    totpCode: totpCode(secret),
  })).status()).toBe(200);

  const recovery = await postJson(api, "/api/password-reset", {
    action: "request",
    email: "customer-security@synthetic.protaxfiler.test",
  });
  expect(recovery.status()).toBe(200);
  const recoveryData = await recovery.json() as { recoveryUrl: string };
  const recoveryToken = new URL(recoveryData.recoveryUrl).searchParams.get("token");
  expect(recoveryToken).toBeTruthy();
  expect((await postJson(api, "/api/password-reset", {
    action: "complete",
    token: recoveryToken,
    password: "Synthetic-Password-Updated-2025!",
  })).status()).toBe(200);
  expect((await api.get(`${baseURL}/api/workflows?resource=filings`)).status()).toBe(401);
  expect((await postJson(api, "/api/auth", {
    email: "customer-security@synthetic.protaxfiler.test",
    password: "Synthetic-Password-Updated-2025!",
    totpCode: totpCode(secret),
  })).status()).toBe(200);

  await page.goto("/payments");
  await expect(page.getByText("No invoice records are linked to this account.")).toBeVisible();
  await page.screenshot({ path: path.join(screenshotDirectory, "customer-invoices.png"), fullPage: true });
});
