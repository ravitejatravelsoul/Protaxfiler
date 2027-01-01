import assert from "node:assert/strict";
import { test } from "node:test";
import { clientAddress } from "../lib/client-address.mjs";

test("Cloudflare client IP mode ignores caller-controlled forwarded headers", () => {
  const headers = new Headers({
    "cf-connecting-ip": "192.0.2.25",
    "x-forwarded-for": "198.51.100.80, 192.0.2.25",
  });
  assert.equal(clientAddress(headers, { PROTAXFILER_TRUST_CLOUDFLARE_CLIENT_IP: "true" }), "192.0.2.25");
  assert.equal(clientAddress(headers, {}), "198.51.100.80");
});

test("Cloudflare client IP mode fails closed instead of falling back to X-Forwarded-For", () => {
  const headers = new Headers({ "x-forwarded-for": "198.51.100.80" });
  assert.equal(clientAddress(headers, { PROTAXFILER_TRUST_CLOUDFLARE_CLIENT_IP: "true" }), "unknown");
  assert.equal(clientAddress(new Headers({ "cf-connecting-ip": "attacker.example" }), {
    PROTAXFILER_TRUST_CLOUDFLARE_CLIENT_IP: "true",
  }), "unknown");
});
