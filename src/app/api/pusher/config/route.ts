import { NextResponse } from 'next/server';
import { realtimeChannelPrefix } from '@/lib/pusherServer';

export const dynamic = 'force-dynamic';

// Tells the browser how this workspace's realtime channels are named (see
// realtimeChannelPrefix()). Not secret: subscribing still needs
// /api/pusher/auth, which checks the session and the channel's owner.
export async function GET() {
  return NextResponse.json({ channelPrefix: await realtimeChannelPrefix() });
}
