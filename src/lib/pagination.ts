// Shared parsing for list endpoints' `limit` / `page` query parameters.
//
// Without an upper bound a single request like `?limit=99999999` makes the
// database read and the server serialise an entire table - an easy way to tie
// up connections and memory (application-level DoS). Invalid input (NaN,
// negative, zero) falls back to the default instead of reaching SQL.

/** Largest page any list endpoint returns unless it opts into a different cap. */
export const DEFAULT_MAX_LIMIT = 1000;

export function parseLimit(
  value: string | null | undefined,
  fallback: number,
  max: number = DEFAULT_MAX_LIMIT
): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return Math.min(fallback, max);
  return Math.min(parsed, max);
}

export function parsePage(value: string | null | undefined): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}
