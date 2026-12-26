import type { PoolClient } from "pg";

export const defaultPageSize = 50;
export const maximumPageSize = 100;

export type PageRequest = { page: number; pageSize: number; sort: string; dir: "asc" | "desc"; orderBy: string };
export type Pagination = { page: number; pageSize: number; pages: number; total: number; sort: string; dir: "asc" | "desc" };
export type Query = (key: string) => string;

/**
 * Bounded paging parameters. `sorts` maps each accepted sort name to an output column
 * of the list query, so no request text ever becomes SQL. The id breaks every tie.
 */
export function pageRequest(query: Query, sorts: Record<string, string>, defaultSort: string, defaultDir: "asc" | "desc" = "desc"): PageRequest {
  const integer = (value: string, fallback: number, maximum: number) => (/^\d{1,6}$/.test(value) && Number(value) > 0 ? Math.min(Number(value), maximum) : fallback);
  const requested = query("sort");
  const sort = Object.hasOwn(sorts, requested) ? requested : defaultSort;
  const direction = query("dir");
  const dir = direction === "asc" || direction === "desc" ? direction : defaultDir;
  return {
    page: integer(query("page"), 1, 100_000),
    pageSize: integer(query("pageSize"), defaultPageSize, maximumPageSize),
    sort, dir,
    orderBy: `${sorts[sort]} ${dir} NULLS LAST, id ${dir}`,
  };
}

export function pagination(request: PageRequest, total: number): Pagination {
  const { page, pageSize, sort, dir } = request;
  return { page, pageSize, sort, dir, total, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Runs a list query under the caller's row-level security and returns one page of it. */
export async function paginate(client: PoolClient, request: PageRequest, sql: string, values: unknown[] = []) {
  const total = Number((await client.query(`SELECT count(*) AS total FROM (${sql}) matches`, values)).rows[0].total);
  const rows = (await client.query(
    `SELECT * FROM (${sql}) matches ORDER BY ${request.orderBy} LIMIT ${request.pageSize} OFFSET ${(request.page - 1) * request.pageSize}`, values)).rows;
  return { rows, pagination: pagination(request, total) };
}
