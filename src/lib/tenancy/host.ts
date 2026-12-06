// Tenant identity helpers that are safe to import anywhere (including
// src/proxy.ts): no database access, no Node-only modules.
//
// A tenant is identified by the host the request arrives on - a subdomain
// such as acme.yourcrm.com or a custom domain mapped in the control plane.
// nginx sets Host and X-Forwarded-Host from the real request host ($host), so
// behind it these headers are trustworthy. A client that sends a different
// Host simply talks to that other tenant, exactly as if it had browsed there:
// its cookies were issued for its own host and carry that host as the JWT
// audience, which src/proxy.ts and requireAuth() compare on every request.

export type TenancyMode = 'single' | 'multi';

/**
 * single (default): the existing one-company deployment - DATABASE_URL names
 *   the database, nothing below changes behaviour.
 * multi: one database per tenant, resolved from the request host through the
 *   control plane (CONTROL_DATABASE_URL); DATABASE_URL names only the server.
 */
export function tenancyMode(): TenancyMode {
  return (process.env.TENANCY_MODE || '').toLowerCase() === 'multi' ? 'multi' : 'single';
}

export const isMultiTenant = () => tenancyMode() === 'multi';

/** Lower-cased host without port or trailing dot; '' when unusable. */
export function normalizeHost(raw: string | null | undefined): string {
  const first = String(raw || '').split(',')[0].trim().toLowerCase();
  const host = first.replace(/:\d+$/, '').replace(/\.$/, '');
  return /^[a-z0-9.-]{1,253}$/.test(host) ? host : '';
}

type HeaderSource = { get(name: string): string | null };

/** The public host a request was made to. */
export function hostFromHeaders(headers: HeaderSource): string {
  return normalizeHost(headers.get('x-forwarded-host') || headers.get('host'));
}

/**
 * Audience claim for tokens issued on this request: the tenant host in
 * multi-tenant mode, nothing in single mode (tokens stay as they were).
 */
export function tokenAudience(headers: HeaderSource): string | undefined {
  if (!isMultiTenant()) return undefined;
  return hostFromHeaders(headers) || undefined;
}

/**
 * True when a decoded token may be used on this request. In multi-tenant mode
 * every token must name the request host as its audience; a token minted for
 * tenant A is refused on tenant B even though both share one signing secret.
 */
export function audienceMatches(claims: { aud?: unknown } | null | undefined, headers: HeaderSource): boolean {
  if (!isMultiTenant()) return true;
  const host = hostFromHeaders(headers);
  const aud = claims?.aud;
  return Boolean(host) && (aud === host || (Array.isArray(aud) && aud.length === 1 && aud[0] === host));
}
