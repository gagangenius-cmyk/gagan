import { NextRequest, NextResponse } from 'next/server'
import { REFRESH_COOKIE, clearSessionCookies, revokeSessionByRefreshToken } from '@/lib/sessions'

export async function POST(request: NextRequest) {
  const response = NextResponse.json({ message: 'Logout successful' })
  // Always clear the cookies, even if revoking the server-side session fails.
  clearSessionCookies(response)
  try {
    const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value
    if (refreshToken) await revokeSessionByRefreshToken(refreshToken, 'logout')
  } catch (error) {
    console.error('Logout session revoke error:', error)
  }
  return response
}
