'use client';

import { useEffect, useRef } from 'react';
import { getPusherClient } from '@/lib/pusherClient';

type Options = {
  /** Poll interval when there is no live (Pusher) connection. */
  intervalMs: number;
  /**
   * Interval while Pusher is connected: pushes deliver the updates, so the
   * poll only reconciles anything missed. Defaults to intervalMs (no push for
   * this data).
   */
  realtimeIntervalMs?: number;
  enabled?: boolean;
};

/**
 * Re-runs `callback` periodically - the initial load stays with the caller.
 * Compared with a bare setInterval it
 *   - pauses while the tab is hidden (background tabs made most of the
 *     polling traffic) and runs once immediately when the tab is shown again;
 *   - slows to `realtimeIntervalMs` while the Pusher socket is connected;
 *   - never overlaps runs (a slow request delays the next tick).
 */
export function useSmartPolling(callback: () => unknown, { intervalMs, realtimeIntervalMs, enabled = true }: Options) {
  const callbackRef = useRef(callback);
  useEffect(() => { callbackRef.current = callback; }, [callback]);

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let stopped = false;
    let running = false;

    const nextDelay = () => {
      const state = realtimeIntervalMs ? getPusherClient()?.connection?.state : undefined;
      return state === 'connected' ? realtimeIntervalMs! : intervalMs;
    };

    const run = async () => {
      if (running || stopped) return;
      running = true;
      try {
        await callbackRef.current();
      } catch {
        // Callers handle their own errors; a failed poll just waits for the next tick.
      } finally {
        running = false;
      }
    };

    const schedule = () => {
      window.clearTimeout(timer);
      if (stopped) return;
      timer = window.setTimeout(async () => {
        if (document.visibilityState === 'visible') await run();
        schedule();
      }, nextDelay());
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void run().then(schedule);
      }
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, intervalMs, realtimeIntervalMs]);
}
