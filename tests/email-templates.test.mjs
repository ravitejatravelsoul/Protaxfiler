import assert from "node:assert/strict";
import test from "node:test";
import { renderEmail } from "../lib/email/templates.mjs";

test("notification templates are specific to each supported category without revealing details", () => {
  const categories = ["application", "documents", "messages", "support", "billing", "referrals", "appointments"];
  const rendered = categories.map((category) => renderEmail({
    template: `notification.${category}`, title: "Account update", link: "/notifications",
  }, "https://staging.example.test"));
  assert.equal(new Set(rendered.map((email) => email.text.split("\n")[2])).size, categories.length);
  for (const email of rendered) {
    assert.match(email.text, /https:\/\/staging\.example\.test\/notifications/);
    assert.doesNotMatch(email.text, /taxpayer|social security|account number|password=/i);
    assert.match(email.html, /https:\/\/staging\.example\.test\/notifications/);
  }
});

test("notification links and titles remain confined to the configured origin and escaped", () => {
  const email = renderEmail({
    template: "notification.support", title: "<script>alert(1)</script>", link: "https://attacker.example/path",
  }, "https://staging.example.test");
  assert.match(email.text, /https:\/\/staging\.example\.test\/path/);
  assert.doesNotMatch(email.html, /<script>/);
  assert.match(email.html, /&lt;script&gt;/);
});
