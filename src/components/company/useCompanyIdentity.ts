'use client';

import { useEffect, useSyncExternalStore } from 'react';
import {
  getLoadedCompanyIdentity,
  setCompanyIdentity,
  subscribeCompanyIdentity,
  type CompanyIdentityPayload,
} from '@/lib/companyIdentity';

let inFlight: Promise<void> | null = null;

/** Loads this workspace's identity once per page (see src/lib/companyIdentity.ts). */
export function loadCompanyIdentity(force = false): Promise<void> {
  if (!force && (getLoadedCompanyIdentity() || inFlight)) return inFlight ?? Promise.resolve();
  inFlight = fetch('/api/company-profile', { credentials: 'same-origin', cache: 'no-store' })
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setCompanyIdentity((await response.json()) as CompanyIdentityPayload);
    })
    .catch((error) => console.warn('Company profile could not be loaded:', error))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** The loaded identity (null until loaded); loads it on first use. */
export function useCompanyIdentity(): CompanyIdentityPayload | null {
  const identity = useSyncExternalStore(subscribeCompanyIdentity, getLoadedCompanyIdentity, () => null);
  useEffect(() => {
    void loadCompanyIdentity();
  }, []);
  return identity;
}
