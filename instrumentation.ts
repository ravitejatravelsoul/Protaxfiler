export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Staging stops here on a missing, default or misplaced setting.
  const { assertStagingConfiguration } = await import("@/lib/deployment.mjs");
  assertStagingConfiguration("app");
  // A misconfigured storage setting stops startup instead of surfacing on the first upload.
  const { storageConfig, StorageConfigurationError } = await import("@/lib/object-store.mjs");
  if (storageConfig(process.env).kind === "s3" && !process.env.DATABASE_URL) {
    throw new StorageConfigurationError("Object storage requires PostgreSQL mode.");
  }
}
