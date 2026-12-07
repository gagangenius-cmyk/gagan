import PusherClient, { type Channel } from 'pusher-js';

// Browser-side counterpart to src/lib/pusherServer.ts. Returns null when the
// public env vars aren't set, so every caller can treat "no realtime" as a
// normal, expected state (they already poll independently) rather than an
// error to handle.
let client: PusherClient | null | undefined;

export function getPusherClient(): PusherClient | null {
  if (client !== undefined) return client;

  const key = process.env.NEXT_PUBLIC_PUSHER_KEY;
  const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER;
  if (!key || !cluster) {
    client = null;
    return null;
  }

  client = new PusherClient(key, {
    cluster,
    authEndpoint: '/api/pusher/auth',
    // Same-origin request — the browser already attaches the staff
    // (auth-token) or client-portal (client-auth-token) session cookie
    // automatically, same as every other fetch call in this app.
  });
  return client;
}

// This workspace's channel-name prefix (see realtimeChannelPrefix() in
// src/lib/pusherServer.ts), fetched once per page load.
let channelPrefix: Promise<string> | null = null;
function getChannelPrefix(): Promise<string> {
  channelPrefix ??= fetch('/api/pusher/config', { credentials: 'same-origin' })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
    .then((body: { channelPrefix?: unknown }) => (typeof body.channelPrefix === 'string' ? body.channelPrefix : ''))
    .catch((error) => {
      channelPrefix = null;
      throw error;
    });
  return channelPrefix;
}

/**
 * Subscribes to this workspace's private channel `baseName` (e.g.
 * chatChannelName(7)) and lets `bind` attach handlers; `bind` returns the
 * function that detaches them. Returns a cleanup for useEffect. Does nothing
 * when realtime isn't configured - callers poll anyway.
 */
export function subscribeTenantChannel(baseName: string, bind: (channel: Channel) => () => void): () => void {
  const pusher = getPusherClient();
  if (!pusher) return () => {};
  let cancelled = false;
  let cleanup: (() => void) | null = null;
  getChannelPrefix()
    .then((prefix) => {
      if (cancelled) return;
      const name = `private-${prefix}${baseName}`;
      const unbind = bind(pusher.subscribe(name));
      cleanup = () => {
        unbind();
        pusher.unsubscribe(name);
      };
    })
    .catch((error) => console.warn('Realtime updates unavailable:', error));
  return () => {
    cancelled = true;
    cleanup?.();
  };
}

// Keyed on opportunityId alone — see src/lib/pusherServer.ts for why.
export const chatChannelName = (opportunityId: number): string =>
  `ops-chat-${opportunityId}`;

export interface ChatPushMessage {
  id: number;
  text: string;
  file: string | null;
  fromClient: boolean;
  created: string;
}

// Mirrors src/lib/pusherServer.ts's notificationChannelName/NotificationPushPayload.
export const notificationChannelName = (userId: number): string =>
  `notifications-${userId}`;

export interface NotificationPushPayload {
  id: number;
  type: string;
  title: string;
  message: string;
  priority: string;
  isRead: boolean;
  createdAt: string;
  relatedId: number | null;
  relatedType: string | null;
  link: string | null;
}

// Mirrors src/lib/pusherServer.ts's leadPoolChannelName/LeadPoolEvent.
export const leadPoolChannelName = (branchId: number): string =>
  `lead-pool-${branchId}`;

export type LeadPoolEvent = 'lead-pool:new' | 'lead-pool:claimed';

export interface LeadPoolEventPayload {
  leadId: number;
  branchId?: number;
}
