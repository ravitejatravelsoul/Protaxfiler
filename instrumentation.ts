export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertProductionConfiguration, assertStagingConfiguration, deploymentEnvironment } = await import("@/lib/deployment.mjs");
  if (deploymentEnvironment() === "staging") assertStagingConfiguration("app");
  if (deploymentEnvironment() === "production") assertProductionConfiguration("app");
  // A misconfigured storage setting stops startup instead of surfacing on the first upload.
  const { storageConfig, StorageConfigurationError } = await import("@/lib/object-store.mjs");
  if (storageConfig(process.env).kind === "s3" && !process.env.DATABASE_URL) {
    throw new StorageConfigurationError("Object storage requires PostgreSQL mode.");
  }
}
