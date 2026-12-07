// Private file storage for uploads (passports, payslips, signed agreements,
// proof of payment...).
//
// Drivers (FILE_STORAGE_DRIVER):
//   local - files are written under PRIVATE_STORAGE_DIR (default
//           ./private-storage/files; a Docker volume in production) and are
//           only reachable through the authenticated /api/files/<key> route,
//           which checks the caller may see that record.
//   blob  - legacy Vercel Blob behaviour: a public, unguessable URL. Kept so
//           an environment that still relies on it is not broken; prefer local.
// Default: local, unless only BLOB_READ_WRITE_TOKEN is configured.
//
// Every stored file is checked by content (src/lib/fileType.ts); the stored
// content type comes from those bytes, never from the uploader.
//
// Multi-tenant mode: keys (and the /api/files/<key> URLs saved in tenant
// databases) stay tenant-relative, but each tenant's files live under their
// own folder, tenant-<id>/<key>. A key that names a record of another tenant
// therefore never reaches that tenant's file, whatever the record ids.

import crypto from 'crypto';
import path from 'path';
import { promises as fs } from 'fs';
import { put } from '@vercel/blob';
import { resolveAllowedType, type DetectedFileType } from '@/lib/fileType';
import { isMultiTenant } from '@/lib/tenancy/host';
import { currentTenant } from '@/lib/tenancy/context';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const FILES_ROUTE_PREFIX = '/api/files/';

export class UploadRejectedError extends Error {
  status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

export type StoredFile = {
  url: string;
  key: string;
  contentType: string;
  size: number;
};

function driver(): 'local' | 'blob' {
  const explicit = (process.env.FILE_STORAGE_DRIVER || '').toLowerCase();
  if (explicit === 'local' || explicit === 'blob') return explicit;
  return process.env.BLOB_READ_WRITE_TOKEN && !process.env.PRIVATE_STORAGE_DIR ? 'blob' : 'local';
}

export function storageRoot(): string {
  return path.resolve(process.env.PRIVATE_STORAGE_DIR || path.join(process.cwd(), 'private-storage', 'files'));
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

/** Normalises a storage key; throws on anything that could escape the root. */
export function sanitizeKey(key: string): string {
  const segments = key.split('/').filter(Boolean);
  if (!segments.length || segments.length > 8) throw new UploadRejectedError('Invalid file path', 400);
  for (const segment of segments) {
    if (!SEGMENT.test(segment) || segment.includes('..')) throw new UploadRejectedError('Invalid file path', 400);
  }
  return segments.join('/');
}

export function safeFileName(name: string): string {
  const base = path.basename(name || 'file').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '');
  return (base || 'file').slice(0, 80);
}

/** Where the current tenant's keys live: `tenant-<id>` (multi) or '' (single). */
async function tenantFolder(): Promise<string> {
  if (!isMultiTenant()) return '';
  return `tenant-${(await currentTenant()).id}`;
}

/** Absolute path for a key, guaranteed to be inside the current tenant's storage root. */
export async function resolveKeyPath(key: string): Promise<string> {
  const folder = await tenantFolder();
  const root = folder ? path.join(storageRoot(), folder) : storageRoot();
  const full = path.resolve(root, sanitizeKey(key));
  if (!full.startsWith(root + path.sep)) throw new UploadRejectedError('Invalid file path', 400);
  return full;
}

async function toBuffer(data: File | Blob | Buffer | string): Promise<Buffer> {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(await data.arrayBuffer());
}

type StoreOptions = {
  /** Folder-like prefix, e.g. `opportunity-documents/42`. */
  prefix: string;
  /** Original file name (used for the extension check and the download name). */
  fileName: string;
  maxBytes?: number;
  /**
   * Skip content sniffing - ONLY for files the server generated itself
   * (e.g. a WPS text export), never for anything a user uploaded.
   */
  trustedContentType?: string;
  /** Restrict to a subset of the allowed types (e.g. images only). */
  allowedMimes?: string[];
};

export async function storeFile(data: File | Blob | Buffer | string, options: StoreOptions): Promise<StoredFile> {
  const buffer = await toBuffer(data);
  const maxBytes = options.maxBytes ?? MAX_UPLOAD_BYTES;
  if (buffer.length === 0) throw new UploadRejectedError('The file is empty');
  if (buffer.length > maxBytes) {
    throw new UploadRejectedError(`Files must be ${Math.floor(maxBytes / (1024 * 1024))} MB or smaller`, 413);
  }

  let type: DetectedFileType | null;
  if (options.trustedContentType) {
    type = { mime: options.trustedContentType, ext: (options.fileName.split('.').pop() || 'bin').toLowerCase() };
  } else {
    type = resolveAllowedType(buffer.subarray(0, 64), options.fileName);
    if (!type || (options.allowedMimes && !options.allowedMimes.includes(type.mime))) {
      throw new UploadRejectedError('Unsupported file type. Upload a PDF, image (JPEG/PNG/GIF/WebP/HEIC) or Office document.');
    }
  }

  const prefix = sanitizeKey(options.prefix);
  const stem = safeFileName(options.fileName).replace(/\.[A-Za-z0-9]{1,8}$/, '').slice(0, 60) || 'file';
  const key = `${prefix}/${crypto.randomUUID()}-${stem}.${type.ext}`;

  if (driver() === 'blob') {
    const folder = await tenantFolder();
    const blob = await put(folder ? `${folder}/${key}` : key, buffer, { access: 'public', contentType: type.mime, addRandomSuffix: true });
    return { url: blob.url, key, contentType: type.mime, size: buffer.length };
  }

  const full = await resolveKeyPath(key);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, buffer, { flag: 'wx', mode: 0o640 });
  return { url: `${FILES_ROUTE_PREFIX}${key}`, key, contentType: type.mime, size: buffer.length };
}

export async function readStoredFile(key: string): Promise<{ data: Buffer; contentType: string } | null> {
  let full: string;
  try {
    full = await resolveKeyPath(key);
  } catch (error) {
    if (!(error instanceof UploadRejectedError)) throw error;
    return null;
  }
  try {
    const data = await fs.readFile(full);
    const ext = (key.split('.').pop() || '').toLowerCase();
    const type = resolveAllowedType(data.subarray(0, 64), key)
      ?? (ext === 'txt' ? { mime: 'text/plain; charset=utf-8', ext } : ext === 'csv' ? { mime: 'text/csv; charset=utf-8', ext } : null);
    return { data, contentType: type?.mime || 'application/octet-stream' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Runs storeFile() and turns a rejected upload (bad type, too large) into a
 * ready-to-return 4xx response: `const r = await storeUpload(...); if (r instanceof Response) return r;`
 */
export async function storeUpload(
  data: File | Blob | Buffer | string,
  options: StoreOptions,
): Promise<StoredFile | Response> {
  try {
    return await storeFile(data, options);
  } catch (error) {
    if (error instanceof UploadRejectedError) {
      return Response.json({ error: error.message, success: false }, { status: error.status });
    }
    throw error;
  }
}

/** Deletes a file previously returned by storeFile(), by its URL. Missing files are ignored. */
export async function deleteStoredFile(url: string): Promise<void> {
  if (url.startsWith(FILES_ROUTE_PREFIX)) {
    try {
      await fs.unlink(await resolveKeyPath(decodeURIComponent(url.slice(FILES_ROUTE_PREFIX.length))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
