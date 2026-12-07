import { NextRequest, NextResponse } from 'next/server';
import { clearPlatformCookies, notFound, onPlatformHost } from '@/lib/platform/auth';

export async function POST(request: NextRequest) {
  if (!onPlatformHost(request)) return notFound();
  const response = NextResponse.json({ success: true });
  clearPlatformCookies(response);
  return response;
}
