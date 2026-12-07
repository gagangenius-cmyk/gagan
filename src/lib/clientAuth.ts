import jwt from 'jsonwebtoken';
import { getJwtSecret } from './jwtSecret';
import { audienceOption, hasRequiredAudience } from './auth';

const JWT_SECRET = getJwtSecret();

export interface ClientPrincipal {
  principalType: 'client';
  leadId: number;
  email: string;
  name: string;
}

/** `audience`: the tenant host (tokenAudience(request.headers)). */
export function generateClientToken(payload: Omit<ClientPrincipal, 'principalType'>, audience?: string): string {
  return jwt.sign({ ...payload, principalType: 'client' }, JWT_SECRET, {
    expiresIn: '12h',
    algorithm: 'HS256',
    ...audienceOption(audience),
  });
}

export function verifyClientToken(token: string): ClientPrincipal | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as ClientPrincipal;
    if (!hasRequiredAudience(decoded as unknown as Record<string, unknown>)) return null;
    return decoded.principalType === 'client' && Number.isFinite(Number(decoded.leadId)) ? decoded : null;
  } catch {
    return null;
  }
}
