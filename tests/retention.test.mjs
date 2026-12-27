import test from "node:test";
import assert from "node:assert/strict";
import { eligibleBackups, validatePolicy } from "../scripts/recovery/retention.mjs";

const policy = { version: 1, approvedBy: null, filingRecordYears: 7, documentYears: 7, backupDays: 35 };

test("a retention policy must be complete and consistent", () => {
  assert.equal(validatePolicy(policy), policy);
  for (const bad of [null, {}, { ...policy, filingRecordYears: 0 }, { ...policy, backupDays: "35" }, { ...policy, documentYears: 9 },
    { ...policy, autoDelete: true }, { ...policy, version: 2 }]) {
    assert.throws(() => validatePolicy(bad), /retention policy/i, JSON.stringify(bad));
  }
});

test("a backup holding a held document is retained even when it is old", () => {
  const backups = [
    { backupId: "old", createdAt: "2026-01-01T00:00:00Z", documentIds: ["a"] },
    { backupId: "old-held", createdAt: "2026-01-01T00:00:00Z", documentIds: ["a", "h"] },
    { backupId: "recent", createdAt: "2026-12-20T00:00:00Z", documentIds: ["a"] },
  ];
  const result = eligibleBackups(backups, policy, { documents: ["a"], heldDocuments: ["h"] }, new Date("2026-12-26T00:00:00Z"));
  assert.deepEqual(result.map((item) => [item.backup, item.eligible]), [["old", true], ["old-held", false], ["recent", false]]);
});
