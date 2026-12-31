import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { postgresClientConfig } from "@/lib/postgres-config.mjs";

export const isPostgresRuntime = Boolean(process.env.DATABASE_URL);
const pool = isPostgresRuntime
  ? new Pool({
      ...postgresClientConfig(process.env.DATABASE_URL!, "protaxfiler"),
      max: Number(process.env.PG_POOL_MAX ?? 10),
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 15_000,
    })
  : null;
// An idle connection lost to a database restart or network fault must not end the process.
pool?.on("error", (error) => console.error("PostgreSQL connection lost", { errorName: error.name }));

export function requirePgPool(): Pool {
  if (!pool) throw new Error("DATABASE_URL is required for PostgreSQL runtime mode.");
  return pool;
}

export async function withPgActor<T>(
  actorId: string,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await requirePgPool().connect();
  // A connection that drops mid-transaction reports it through the query, not as a crash.
  const ignore = () => {};
  client.on("error", ignore);
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id',$1,true)", [actorId]);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.off("error", ignore);
    client.release();
  }
}

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<QueryResult<T>> {
  return requirePgPool().query<T>(text, values);
}
