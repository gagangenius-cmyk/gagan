import type { NextRequest } from 'next/server';
import { hostFromHeaders } from '@/lib/tenancy/host';

/**
 * The public origin of this request (scheme + host + port), for URLs Stripe
 * sends the browser back to. Uses the host the tenant was resolved from, so
 * a return URL always points at the same workspace.
 */
export function publicOrigin(request: NextRequest): string {
  const host = hostFromHeaders(request.headers);
  const rawHost = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '').split(',')[0].trim();
  const port = rawHost.match(/:(\d+)$/)?.[1];
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim();
  const proto = forwardedProto === 'http' || forwardedProto === 'https'
    ? forwardedProto
    : request.nextUrl.protocol.replace(':', '') || 'https';
  // Plain http only for local development hosts.
  const scheme = proto === 'http' && (host === 'localhost' || host.endsWith('.localhost')) ? 'http' : 'https';
  return `${scheme}://${host}${port && !['80', '443'].includes(port) ? `:${port}` : ''}`;
}
