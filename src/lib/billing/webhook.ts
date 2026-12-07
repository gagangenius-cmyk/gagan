// Stripe webhook events -> control plane. Each event is applied at most once
// (stripe_events); a failure is recorded and answered with an error so Stripe
// retries it, and the retry runs again from the start.

import type Stripe from 'stripe';
import type mysql from 'mysql2/promise';
import { controlPool } from '@/lib/tenancy/control';
import { syncSubscription } from './subscriptions';

const SUBSCRIPTION_EVENTS = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.trial_will_end',
]);

const INVOICE_EVENTS = new Set(['invoice.paid', 'invoice.payment_failed', 'invoice.payment_succeeded']);

/** The subscription an event is about, if it is one we act on. */
function subscriptionIdOf(event: Stripe.Event): string | null {
  const object = event.data.object as unknown as Record<string, unknown>;
  if (SUBSCRIPTION_EVENTS.has(event.type)) return typeof object.id === 'string' ? object.id : null;
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.mode !== 'subscription') return null;
    return typeof session.subscription === 'string' ? session.subscription : session.subscription?.id ?? null;
  }
  if (INVOICE_EVENTS.has(event.type)) {
    const invoice = event.data.object as Stripe.Invoice;
    const ref = invoice.parent?.subscription_details?.subscription;
    return typeof ref === 'string' ? ref : ref?.id ?? null;
  }
  return null;
}

export type WebhookOutcome = 'processed' | 'duplicate' | 'ignored';

export async function handleStripeEvent(event: Stripe.Event): Promise<WebhookOutcome> {
  const pool = controlPool();
  await pool.query('INSERT IGNORE INTO stripe_events (id, type) VALUES (?, ?)', [event.id, event.type]);
  const [[seen]] = await pool.query<mysql.RowDataPacket[]>('SELECT processed_at FROM stripe_events WHERE id = ?', [event.id]);
  if (seen?.processed_at) return 'duplicate';

  const subscriptionId = subscriptionIdOf(event);
  try {
    const tenantId = subscriptionId ? await syncSubscription(subscriptionId, event.type) : null;
    await pool.query('UPDATE stripe_events SET processed_at = UTC_TIMESTAMP(), tenant_id = ?, error = NULL WHERE id = ?', [tenantId, event.id]);
    return subscriptionId ? 'processed' : 'ignored';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await pool.query('UPDATE stripe_events SET error = ? WHERE id = ?', [message.slice(0, 2000), event.id]).catch(() => {});
    throw error;
  }
}
