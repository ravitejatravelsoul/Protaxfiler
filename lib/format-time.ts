/** Accepts both SQLite ("YYYY-MM-DD HH:MM:SS", UTC) and ISO 8601 timestamps. */
export function formatTime(value: string): string {
  return new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`).toLocaleString();
}
