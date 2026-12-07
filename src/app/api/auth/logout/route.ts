import { NextRequest, NextResponse } from 'next/server'
import { REFRESH_COOKIE, clearSessionCookies, revokeSessionByRefreshToken } from '@/lib/sessions'
import { verifyToken } from '@/lib/auth'
import { recordSecurityEvent } from '@/lib/securityAudit'

export async function POST(request: NextRequest) {
  const response = NextResponse.json({ message: 'Logout successful' })
  // Always clear the cookies, even if revoking the server-side session fails.
  clearSessionCookies(response)
  try {
    const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value
    if (refreshToken) await revokeSessionByRefreshToken(refreshToken, 'logout')
    const accessToken = request.cookies.get('auth-token')?.value
    const user = accessToken ? verifyToken(accessToken) : null
    if (user || refreshToken) await recordSecurityEvent({ event: 'auth.logout', request, actor: user ? { id: user.id, name: user.name } : null })
  } catch (error) {
    console.error('Logout session revoke error:', error)
  }
  return response
}
