export const minimumDocumentStorageLimitBytes = 10 * 1024 * 1024;

/** @param {Record<string, string | undefined>} [env] */
export function documentStorageLimitBytes(env = process.env) {
  const configured = env.PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES;
  if (configured === undefined || configured === "") return null;
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit) || limit < minimumDocumentStorageLimitBytes) {
    throw new Error(`PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES must be an integer of at least ${minimumDocumentStorageLimitBytes}.`);
  }
  return limit;
}

/** @param {Record<string, string | undefined>} [env] */
export function documentStorageWarningPercent(env = process.env) {
  const configured = env.PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT;
  const percent = configured === undefined || configured === "" ? 75 : Number(configured);
  if (!Number.isInteger(percent) || percent < 1 || percent > 99) {
    throw new Error("PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT must be an integer from 1 to 99.");
  }
  return percent;
}
