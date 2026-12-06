'use client';

// Cached reference data shared by many screens (filter dropdowns, branch /
// region / role pickers). Each list is fetched once and reused across pages
// for LOOKUP_STALE_MS instead of being re-downloaded on every mount.
//
// Keys include the signed-in user's id: some lists are scoped to the user's
// branch/region, and the cache must never carry one user's lists over to the
// next person who signs in on the same tab. Admin screens that edit these
// entities call `invalidateLookups(queryClient)` after a successful change.

import { useQuery, type QueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';
import { useAuth } from '@/contexts/AuthContext';

const LOOKUP_STALE_MS = 10 * 60 * 1000;

export type FilterOption = { value: string; label: string };

export type LeadFilterOptions = {
  statuses: FilterOption[];
  priorities: FilterOption[];
  branches: FilterOption[];
  regions: FilterOption[];
  countries: FilterOption[];
  services: FilterOption[];
  sources: FilterOption[];
  leadQualities: FilterOption[];
};

export const EMPTY_LEAD_FILTER_OPTIONS: LeadFilterOptions = {
  statuses: [], priorities: [], branches: [], regions: [],
  countries: [], services: [], sources: [], leadQualities: [],
};

export const lookupKeys = {
  all: ['lookups'] as const,
  leadFilterOptions: (userId: number | undefined) => ['lookups', userId, 'lead-filter-options'] as const,
  adminList: (userId: number | undefined, resource: AdminLookupResource) => ['lookups', userId, 'admin', resource] as const,
};

export function invalidateLookups(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: lookupKeys.all });
}

export function useLeadFilterOptions() {
  const { user } = useAuth();
  return useQuery({
    queryKey: lookupKeys.leadFilterOptions(user?.id),
    queryFn: async () => ({ ...EMPTY_LEAD_FILTER_OPTIONS, ...(await apiClient<Partial<LeadFilterOptions>>('/api/lead-filter-options')) }),
    staleTime: LOOKUP_STALE_MS,
    enabled: Boolean(user?.id),
  });
}

type AdminLookupResource = 'roles' | 'branches' | 'regions';
const ADMIN_LOOKUP_URL: Record<AdminLookupResource, string> = {
  roles: '/api/admin/roles?limit=100&status=1',
  branches: '/api/admin/branches?limit=200&status=1',
  regions: '/api/admin/regions?limit=200&status=1',
};

/** Active roles / branches / regions as returned by the admin list endpoints (`data` array). */
export function useAdminLookup<T = Record<string, unknown>>(resource: AdminLookupResource) {
  const { user } = useAuth();
  return useQuery({
    queryKey: lookupKeys.adminList(user?.id, resource),
    queryFn: async () => (await apiClient<{ data?: T[] }>(ADMIN_LOOKUP_URL[resource])).data ?? [],
    staleTime: LOOKUP_STALE_MS,
    enabled: Boolean(user?.id),
  });
}
