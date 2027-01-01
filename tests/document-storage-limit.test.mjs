import assert from "node:assert/strict";
import { test } from "node:test";
import { documentStorageLimitBytes, documentStorageWarningPercent, minimumDocumentStorageLimitBytes } from "../lib/document-storage-limit.mjs";

test("document storage limits default to unlimited and accept explicit bounded configuration", () => {
  assert.equal(documentStorageLimitBytes({}), null);
  assert.equal(documentStorageLimitBytes({ PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES: String(5 * 1024 ** 3) }), 5 * 1024 ** 3);
  assert.throws(() => documentStorageLimitBytes({ PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES: "NaN" }), /must be an integer/);
  assert.throws(() => documentStorageLimitBytes({ PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES: String(minimumDocumentStorageLimitBytes - 1) }), /at least/);
});

test("document storage warning threshold is configurable and validated", () => {
  assert.equal(documentStorageWarningPercent({}), 75);
  assert.equal(documentStorageWarningPercent({ PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT: "90" }), 90);
  assert.throws(() => documentStorageWarningPercent({ PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT: "100" }), /from 1 to 99/);
});
