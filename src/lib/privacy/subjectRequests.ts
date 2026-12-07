// Personal-data requests from a data subject (a lead / client) - GDPR and
// UAE PDPL right of access and right to erasure - for the current workspace.
//
// The tables holding a person's data are discovered from the schema rather
// than listed by hand, so new tables are covered automatically:
//   - linked tables: a column referencing the lead (lead, lead_id, leadId...)
//   - contact tables: an email / phone column whose value matches the person
// Export returns every such row (secrets such as password hashes left out).
// Erasure de-identifies instead of deleting rows, so payments, contracts and
// case history stay consistent and can be kept for the legal retention
// period, but no longer identify the person:
//   - identity columns (names, contacts, ID / passport numbers, birth date,
//     IP, signatures) are blanked in every table;
//   - free text (remarks, notes, messages) is blanked outside financial and
//     legal records;
//   - uploaded files linked to the lead are deleted;
//   - the client-portal login is removed.

import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { deleteStoredFile } from '@/lib/storage';

type Column = {
  table: string;
  column: string;
  dataType: string;
  nullable: boolean;
  maxLength: number | null;
  generated: boolean;
  unique: boolean;
};

const LEAD_TABLE = 'crm_forum_leads';
const LEAD_REF = /^(lead|lead_?id|leadid|crm_lead_id|forum_lead_id)$/i;
const snake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

// Staff, security and system tables are not about data subjects.
const EXCLUDED_TABLES = /^(crm_employee|crm_hr_|hr_|crm_auth_|crm_role|crm_permission|crm_security_audit_log|data_access_audit_log|schema_migrations|crm_privacy_requests|crm_tenant_settings|crm_company_profile|crm_branch)/i;
// Financial and legal records: identities are blanked, their text is kept.
const RECORD_TABLES = /(pay|fee|refund|invoice|receipt|discount|accounting|3party|contract|agreement|closure|decision|quotation)/i;

const EMAIL_COLUMN = /(^|_)(e_?mail|email_address|otp_email|to_email|recipient_email|client_email)$/;
const PHONE_COLUMN = /(^|_)(phone|mobile|whatsapp_number|whatsapp|contact_number|phone_number|tel|telephone)$/;
const IDENTITY_COLUMN = new RegExp([
  '^(fname|mname|lname|pa_fname|pa_lname|salutation|suffix|client_actual_name)$',
  '(^|_)(first|middle|last|full|client|applicant|customer|father|mother|spouse|guardian|sponsor|beneficiary|contact|lead|actual)_name$',
  'e_?mail', 'phone', 'mobile', 'whatsapp', 'address', 'street', 'postal', 'zip_code', 'passport', '(^|_)dob$', 'birth',
  'nationality', 'id_number', 'id_no$', 'national_id', 'emirates', 'id_expiry', 'id_issue', 'signature', '(^|_)i_p$',
  'ip_address', '(^|_)browser$', '(^|_)hostname$', '(^|_)otp', 'password', 'photo', 'selfie', 'decision_maker',
].join('|'));
// A bare "name" column identifies the person only outside records tables (there it is a fee / item name).
const BARE_NAME = /^name$/;
const FREE_TEXT = /(remark|note|comment|message|body|content|description|reason|answer|response|feedback|observation|summary|details|_text$|^text$|query|enquiry|subject|tags)/;
const FILE_COLUMN = /(^|_)(file|file_url|file_path|path|url|attachment|attachment_url|document_url|image|image_url)$/;
const SECRET_COLUMN = /(password|otp|token|secret|hash)/;

const STRING_TYPES = new Set(['varchar', 'char', 'text', 'tinytext', 'mediumtext', 'longtext']);
const DATE_TYPES = new Set(['date', 'datetime', 'timestamp']);

async function schema(transaction?: Transaction): Promise<Map<string, Column[]>> {
  const columns = await sequelize.query<{
    table_name: string; column_name: string; data_type: string; is_nullable: string;
    character_maximum_length: number | null; extra: string | null;
  }>(
    `SELECT c.table_name AS table_name, c.column_name AS column_name, c.data_type AS data_type, c.is_nullable AS is_nullable,
            c.character_maximum_length AS character_maximum_length, c.extra AS extra
       FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = DATABASE()`,
    { type: QueryTypes.SELECT, transaction },
  );
  const uniques = await sequelize.query<{ table_name: string; column_name: string }>(
    `SELECT table_name AS table_name, column_name AS column_name FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND non_unique = 0 AND index_name <> 'PRIMARY'`,
    { type: QueryTypes.SELECT, transaction },
  );
  const uniqueSet = new Set(uniques.map((row) => `${row.table_name}.${row.column_name}`));
  const byTable = new Map<string, Column[]>();
  for (const row of columns) {
    if (!/^[A-Za-z0-9_]+$/.test(row.table_name) || !/^[A-Za-z0-9_]+$/.test(row.column_name)) continue;
    const list = byTable.get(row.table_name) ?? [];
    list.push({
      table: row.table_name,
      column: row.column_name,
      dataType: String(row.data_type).toLowerCase(),
      nullable: row.is_nullable === 'YES',
      maxLength: row.character_maximum_length === null ? null : Number(row.character_maximum_length),
      generated: /GENERATED/i.test(row.extra || ''),
      unique: uniqueSet.has(`${row.table_name}.${row.column_name}`),
    });
    byTable.set(row.table_name, list);
  }
  return byTable;
}

const q = (identifier: string) => `\`${identifier}\``;

export type SubjectQuery = { email?: string | null; phone?: string | null };
export type SubjectMatch = { id: number; name: string; email: string | null; phone: string | null; status: string | null; created: string | null };

function normalizeQuery(query: SubjectQuery) {
  const email = String(query.email ?? '').trim().toLowerCase();
  const digits = String(query.phone ?? '').replace(/\D/g, '');
  // Last 9 digits: the same number written +971 50..., 00971 50... or 050...
  const phoneSuffix = digits.length >= 7 ? digits.slice(-9) : '';
  return { email: /^[^\s@]+@[^\s@]+$/.test(email) ? email : '', phoneSuffix };
}

/** Lead records of the person, by email and / or phone. */
export async function findSubjects(query: SubjectQuery): Promise<SubjectMatch[]> {
  const { email, phoneSuffix } = normalizeQuery(query);
  if (!email && !phoneSuffix) return [];
  const conditions: string[] = [];
  if (email) conditions.push('LOWER(TRIM(email)) = :email');
  if (phoneSuffix) {
    for (const column of ['phone', 'mobile', 'whatsapp_number']) {
      conditions.push(`REGEXP_REPLACE(COALESCE(${column}, ''), '[^0-9]', '') LIKE :phoneLike`);
    }
  }
  return sequelize.query<SubjectMatch>(
    // sql-safe: conditions are fixed fragments; values are replacements
    `SELECT id, TRIM(CONCAT_WS(' ', fname, mname, lname)) AS name, email, COALESCE(NULLIF(phone, ''), mobile) AS phone, status,
            DATE_FORMAT(created, '%Y-%m-%d') AS created
       FROM crm_forum_leads WHERE ${conditions.join(' OR ')} ORDER BY id LIMIT 50`,
    { replacements: { email, phoneLike: `%${phoneSuffix}` }, type: QueryTypes.SELECT },
  );
}

/** Masked description of the subject for the request register (j***@example.com, ***4567). */
export function subjectHint(query: SubjectQuery): string {
  const { email, phoneSuffix } = normalizeQuery(query);
  const parts: string[] = [];
  if (email) {
    const [local, domain] = email.split('@');
    parts.push(`${local.slice(0, 1)}***@${domain}`);
  }
  if (phoneSuffix) parts.push(`***${phoneSuffix.slice(-4)}`);
  return parts.join(', ').slice(0, 190) || 'unknown';
}

type Plan = {
  linked: Array<{ table: string; refColumn: string; columns: Column[] }>;
  contact: Array<{ table: string; columns: Column[]; matchColumns: Column[] }>;
  leadColumns: Column[];
};

function plan(tables: Map<string, Column[]>): Plan {
  const linked: Plan['linked'] = [];
  const contact: Plan['contact'] = [];
  for (const [table, columns] of tables) {
    if (table === LEAD_TABLE || EXCLUDED_TABLES.test(table)) continue;
    const ref = columns.find((column) => LEAD_REF.test(column.column));
    if (ref) {
      linked.push({ table, refColumn: ref.column, columns });
      continue;
    }
    const matchColumns = columns.filter((column) =>
      STRING_TYPES.has(column.dataType) && (EMAIL_COLUMN.test(snake(column.column)) || PHONE_COLUMN.test(snake(column.column))));
    if (matchColumns.length) contact.push({ table, columns, matchColumns });
  }
  return { linked, contact, leadColumns: tables.get(LEAD_TABLE) ?? [] };
}

function contactCondition(matchColumns: Column[], email: string, phoneSuffix: string): string | null {
  const parts: string[] = [];
  for (const column of matchColumns) {
    const name = snake(column.column);
    if (email && EMAIL_COLUMN.test(name)) parts.push(`LOWER(TRIM(${q(column.column)})) = :email`);
    if (phoneSuffix && PHONE_COLUMN.test(name)) parts.push(`REGEXP_REPLACE(COALESCE(${q(column.column)}, ''), '[^0-9]', '') LIKE :phoneLike`);
  }
  return parts.length ? `(${parts.join(' OR ')})` : null;
}

const exportable = (columns: Column[]) => columns.filter((column) => !SECRET_COLUMN.test(snake(column.column))).map((column) => q(column.column)).join(', ');

export type SubjectExport = {
  generatedAt: string;
  leadIds: number[];
  leads: Record<string, unknown>[];
  linkedRecords: Record<string, Record<string, unknown>[]>;
  matchedByContact: Record<string, Record<string, unknown>[]>;
};

const ROW_LIMIT = 1000;

/** Every record of the person in this workspace, for a right-of-access answer. */
export async function exportSubject(leadIds: number[], query: SubjectQuery): Promise<SubjectExport> {
  const ids = [...new Set(leadIds.filter((id) => Number.isInteger(id) && id > 0))];
  const { email, phoneSuffix } = normalizeQuery(query);
  const tables = await schema();
  const { linked, contact, leadColumns } = plan(tables);
  const result: SubjectExport = { generatedAt: new Date().toISOString(), leadIds: ids, leads: [], linkedRecords: {}, matchedByContact: {} };
  if (ids.length) {
    result.leads = await sequelize.query(
      // sql-safe: column list comes from information_schema, quoted
      `SELECT ${exportable(leadColumns)} FROM ${LEAD_TABLE} WHERE id IN (:ids)`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    );
    for (const { table, refColumn, columns } of linked) {
      // sql-safe: identifiers from information_schema, quoted
      const rows = await sequelize.query<Record<string, unknown>>(
        `SELECT ${exportable(columns)} FROM ${q(table)} WHERE ${q(refColumn)} IN (:ids) LIMIT ${ROW_LIMIT}`,
        { replacements: { ids }, type: QueryTypes.SELECT },
      );
      if (rows.length) result.linkedRecords[table] = rows;
    }
  }
  for (const { table, columns, matchColumns } of contact) {
    const condition = contactCondition(matchColumns, email, phoneSuffix);
    if (!condition) continue;
    // sql-safe: identifiers from information_schema, quoted; values are replacements
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT ${exportable(columns)} FROM ${q(table)} WHERE ${condition} LIMIT ${ROW_LIMIT}`,
      { replacements: { email, phoneLike: `%${phoneSuffix}` }, type: QueryTypes.SELECT },
    );
    if (rows.length) result.matchedByContact[table] = rows;
  }
  return result;
}

type Assignment = { sql: string; replacements: Record<string, unknown> };

const MARKER = '[erased]';

function blankValue(column: Column, leadId: number, index: number): Assignment | null {
  if (column.generated) return null;
  const key = `v${index}`;
  if (STRING_TYPES.has(column.dataType)) {
    if (column.unique) {
      return column.nullable
        ? { sql: `${q(column.column)} = NULL`, replacements: {} }
        : { sql: `${q(column.column)} = :${key}`, replacements: { [key]: `erased-${leadId}-${index}`.slice(0, column.maxLength ?? 64) } };
    }
    const fits = column.maxLength === null || column.maxLength >= MARKER.length;
    if (fits) return { sql: `${q(column.column)} = :${key}`, replacements: { [key]: MARKER } };
    return column.nullable ? { sql: `${q(column.column)} = NULL`, replacements: {} } : { sql: `${q(column.column)} = ''`, replacements: {} };
  }
  if (DATE_TYPES.has(column.dataType) && column.nullable) return { sql: `${q(column.column)} = NULL`, replacements: {} };
  if (column.dataType === 'json' && column.nullable) return { sql: `${q(column.column)} = NULL`, replacements: {} };
  return null;
}

function erasableColumns(table: string, columns: Column[]): Column[] {
  const records = RECORD_TABLES.test(table);
  return columns.filter((column) => {
    const name = snake(column.column);
    if (LEAD_REF.test(column.column) || column.column === 'id') return false;
    if (IDENTITY_COLUMN.test(name)) return true;
    if (!records && BARE_NAME.test(name)) return true;
    if (!records && FREE_TEXT.test(name) && STRING_TYPES.has(column.dataType)) return true;
    return false;
  });
}

export type ErasureSummary = { leadIds: number[]; tables: Record<string, number>; filesDeleted: number; portalLoginsRemoved: number };

/** De-identifies the person everywhere in this workspace. Irreversible. */
export async function eraseSubject(leadIds: number[], query: SubjectQuery): Promise<ErasureSummary> {
  const ids = [...new Set(leadIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) throw new Error('No lead records selected');
  const { email, phoneSuffix } = normalizeQuery(query);
  const tables = await schema();
  const { linked, contact, leadColumns } = plan(tables);
  const summary: ErasureSummary = { leadIds: ids, tables: {}, filesDeleted: 0, portalLoginsRemoved: 0 };
  const files: string[] = [];

  await sequelize.transaction(async (transaction) => {
    const run = async (table: string, columns: Column[], where: string, replacements: Record<string, unknown>, leadId: number) => {
      const assignments = columns.map((column, index) => blankValue(column, leadId, index)).filter((item): item is Assignment => item !== null);
      if (!assignments.length) return;
      // sql-safe: identifiers from information_schema, quoted; values are replacements
      const [, meta] = (await sequelize.query(
        `UPDATE ${q(table)} SET ${assignments.map((item) => item.sql).join(', ')} WHERE ${where}`,
        { replacements: Object.assign({}, replacements, ...assignments.map((item) => item.replacements)), transaction },
      )) as [unknown, { affectedRows?: number } | number];
      const affected = typeof meta === 'number' ? meta : Number(meta?.affectedRows) || 0;
      if (affected) summary.tables[table] = (summary.tables[table] ?? 0) + affected;
    };

    // Files linked to the lead: remember them, delete after the commit.
    for (const { table, refColumn, columns } of linked) {
      const fileColumns = columns.filter((column) => STRING_TYPES.has(column.dataType) && FILE_COLUMN.test(snake(column.column)));
      for (const column of fileColumns) {
        // sql-safe: identifiers from information_schema, quoted
        const rows = await sequelize.query<{ value: string | null }>(
          `SELECT ${q(column.column)} AS value FROM ${q(table)} WHERE ${q(refColumn)} IN (:ids) AND ${q(column.column)} IS NOT NULL AND ${q(column.column)} <> ''`,
          { replacements: { ids }, type: QueryTypes.SELECT, transaction },
        );
        files.push(...rows.map((row) => String(row.value)));
      }
    }

    for (const leadId of ids) {
      // The lead itself: identity and free text, then a neutral display name.
      await run(LEAD_TABLE, erasableColumns(LEAD_TABLE, leadColumns), 'id = :leadId', { leadId }, leadId);
      await sequelize.query(
        `UPDATE ${LEAD_TABLE} SET fname = 'Erased', lname = :label WHERE id = :leadId`,
        { replacements: { leadId, label: `person #${leadId}` }, transaction },
      );
      for (const { table, refColumn, columns } of linked) {
        const fileColumns = columns.filter((column) => STRING_TYPES.has(column.dataType) && FILE_COLUMN.test(snake(column.column)));
        await run(table, [...erasableColumns(table, columns), ...fileColumns], `${q(refColumn)} = :leadId`, { leadId }, leadId);
      }
    }

    for (const { table, columns, matchColumns } of contact) {
      const condition = contactCondition(matchColumns, email, phoneSuffix);
      if (!condition) continue;
      await run(table, erasableColumns(table, columns), condition, { email, phoneLike: `%${phoneSuffix}` }, ids[0]);
    }

    // No client-portal login left for the person.
    if (tables.has('crm_client_credentials')) {
      const [, meta] = (await sequelize.query('DELETE FROM crm_client_credentials WHERE lead_id IN (:ids)', { replacements: { ids }, transaction })) as [unknown, { affectedRows?: number }];
      summary.portalLoginsRemoved = Number(meta?.affectedRows) || 0;
    }
  });

  for (const url of new Set(files)) {
    try {
      await deleteStoredFile(url);
      summary.filesDeleted += 1;
    } catch (error) {
      console.error('Privacy erasure: a file could not be deleted:', error);
    }
  }
  return summary;
}

export async function recordPrivacyRequest(entry: {
  type: 'access' | 'erasure';
  hint: string;
  leadIds: number[];
  status: 'completed' | 'failed';
  user: { id: number; name?: string | null };
  note?: string | null;
  summary?: unknown;
}): Promise<void> {
  await sequelize.query(
    `INSERT INTO crm_privacy_requests (request_type, subject_hint, lead_ids, status, handled_by, handled_by_name, note, summary)
     VALUES (:type, :hint, :leadIds, :status, :userId, :userName, :note, :summary)`,
    {
      replacements: {
        type: entry.type, hint: entry.hint, leadIds: JSON.stringify(entry.leadIds), status: entry.status,
        userId: entry.user.id, userName: entry.user.name ?? null, note: entry.note?.slice(0, 1000) ?? null,
        summary: entry.summary === undefined ? null : JSON.stringify(entry.summary),
      },
    },
  );
}
