import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export const isPostgresRuntime = Boolean(process.env.DATABASE_URL);
const pool = isPostgresRuntime
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.PG_POOL_MAX ?? 10),
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 15_000,
      application_name: "protaxfiler",
    })
  : null;

export function requirePgPool(): Pool {
  if (!pool) throw new Error("DATABASE_URL is required for PostgreSQL runtime mode.");
  return pool;
}

export async function withPgActor<T>(
  actorId: string,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await requirePgPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id',$1,true)", [actorId]);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function pgQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<QueryResult<T>> {
  return requirePgPool().query<T>(text, values);
}
