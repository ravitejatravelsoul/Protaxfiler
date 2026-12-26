// Regression: saving the profile form must not erase stored fields (SQLite mode).
import { expect, test } from "@playwright/test";

test("editing one profile field preserves the other stored information", async ({ page }) => {
  const email = `profile-${Date.now()}@synthetic.protaxfiler.test`;
  const password = "Synthetic-Password-2025!";
  await page.goto("/register");
  await page.getByLabel("First name").fill("Riley");
  await page.getByLabel("Last name").fill("Example");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Create password").fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await page.goto((await page.getByRole("link", { name: "Open local verification link" }).getAttribute("href"))!);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in securely" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  const stored = async () => JSON.parse((await (await page.request.get("/api/workflows?resource=profile")).json()).profile.data_json);
  const save = async () => {
    await page.getByRole("button", { name: "Save local profile" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();
  };

  // A newly registered customer starts with their own name and address filled in.
  await page.goto("/profile");
  await expect(page.getByLabel("First name")).toHaveValue("Riley");
  await expect(page.getByLabel("Email address")).toHaveValue(email);
  await page.getByLabel("Phone number").fill("555-0100");
  await page.getByLabel("Occupation").fill("Synthetic designer");
  await page.getByLabel("City").fill("Testville");
  await save();
  const first = await stored();

  // A slow load keeps the form disabled, so it cannot overwrite what is being typed.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/workflows?resource=profile", async (route) => { await held; await route.continue(); });
  await page.goto("/profile");
  await expect(page.getByLabel("City")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save local profile" })).toBeDisabled();
  release();
  await expect(page.getByLabel("City")).toHaveValue("Testville");
  await page.unroute("**/api/workflows?resource=profile");

  await page.getByLabel("City").fill("Sampleton");
  await save();
  expect(await stored()).toEqual({ ...first, city: "Sampleton" });

  // Clearing an optional field removes that field only.
  await page.getByLabel("Phone number").fill("");
  await save();
  const { phone, ...remaining } = { ...first, city: "Sampleton" };
  expect(phone).toBe("555-0100");
  expect(await stored()).toEqual(remaining);
  await page.reload();
  await expect(page.getByLabel("Occupation")).toHaveValue("Synthetic designer");
});
