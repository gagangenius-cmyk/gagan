import type { SubjectQuery } from './subjectRequests';

export type PrivacyRequestBody = { query: SubjectQuery; leadIds: number[]; note: string | null; confirm: string | null };

/** Parses { email, phone, leadIds, note, confirm } from a privacy request body. */
export async function readPrivacyBody(request: Request): Promise<PrivacyRequestBody | null> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
  const leadIds = Array.isArray(body.leadIds)
    ? body.leadIds.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 50)
    : [];
  const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
  return {
    query: { email: text(body.email, 190), phone: text(body.phone, 40) },
    leadIds,
    note: text(body.note, 1000),
    confirm: text(body.confirm, 20),
  };
}
