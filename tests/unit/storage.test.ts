import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-test-'));
vi.stubEnv('FILE_STORAGE_DRIVER', 'local');
vi.stubEnv('PRIVATE_STORAGE_DIR', dir);

let storage: typeof import('@/lib/storage');
beforeAll(async () => {
  storage = await import('@/lib/storage');
});

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(10)]);

async function rejected(data: Buffer, fileName: string) {
  try {
    await storage.storeFile(data, { prefix: 'x', fileName });
    return false;
  } catch (error) {
    return error instanceof storage.UploadRejectedError;
  }
}

describe('private file storage', () => {
  it('stores, reads back and deletes a file', async () => {
    const stored = await storage.storeFile(png, { prefix: 'opportunity-documents/42', fileName: 'scan.PNG' });
    expect(stored.url.startsWith('/api/files/opportunity-documents/42/')).toBe(true);
    expect(stored.url.endsWith('.png')).toBe(true);
    const read = await storage.readStoredFile(stored.key);
    expect(read?.contentType).toBe('image/png');
    expect(read?.data.length).toBe(png.length);
    await storage.deleteStoredFile(stored.url);
    expect(await storage.readStoredFile(stored.key)).toBeNull();
  });

  it('checks the real file type, not the name', async () => {
    expect(await rejected(Buffer.from('<html><script>alert(1)</script>'), 'evil.png')).toBe(true);
    expect(await rejected(Buffer.from('<svg onload=alert(1)>'), 'a.svg')).toBe(true);
    expect(await rejected(zip, 'a.docx')).toBe(false);
    expect(await rejected(zip, 'a.zip')).toBe(true);
    expect(await rejected(Buffer.alloc(0), 'a.pdf')).toBe(true);
  });

  it.each(['../etc/passwd', 'a/../../b', 'a/.hidden', 'a\\b'])('refuses the path %s', (key) => {
    expect(() => storage.sanitizeKey(key)).toThrow();
  });

  it('treats a leading slash as relative to the storage folder', () => {
    expect(storage.sanitizeKey('/abs')).toBe('abs');
  });

  it('never reads outside the storage folder', async () => {
    expect(await storage.readStoredFile('../../etc/passwd')).toBeNull();
  });
});
