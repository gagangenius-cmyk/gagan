'use client';

/**
 * Uploads a file from the browser to this app's private storage
 * (POST /api/files/upload) and resolves with `{ url, pathname, ... }` - the
 * same shape callers used from Vercel Blob's `upload()`. The returned `url` is
 * an authenticated `/api/files/...` link, not a public URL: only signed-in
 * users allowed to see the related record can open it. The file's real type
 * is checked on the server; only PDFs, images and Office documents are kept.
 *
 * `pathname` is used as the storage folder (e.g. `opportunity-documents/42/x`):
 * keep the record id in it, since access checks are based on it.
 */
export type UploadedFile = {
  url: string;
  downloadUrl: string;
  pathname: string;
  contentType: string;
  size: number;
};

export async function uploadFileToBlob(
  file: File,
  pathname: string,
  onProgress?: (percentage: number) => void,
): Promise<UploadedFile> {
  try {
    return await sendUpload(file, pathname, onProgress);
  } catch (error) {
    // XHR bypasses the fetch wrapper's session refresh: renew once and retry.
    if ((error as { status?: number }).status === 401) {
      const refreshed = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
      if (refreshed.ok) return sendUpload(file, pathname, onProgress);
    }
    throw error;
  }
}

function sendUpload(
  file: File,
  pathname: string,
  onProgress?: (percentage: number) => void,
): Promise<UploadedFile> {
  const form = new FormData();
  form.append('file', file);
  form.append('pathname', pathname);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files/upload');
    xhr.withCredentials = true;
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      };
    }
    xhr.onload = () => {
      let body: { error?: string } & Partial<UploadedFile> = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* non-JSON error page */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.url) {
        onProgress?.(100);
        resolve(body as UploadedFile);
      } else {
        reject(Object.assign(new Error(body.error || `Upload failed (${xhr.status})`), { status: xhr.status }));
      }
    };
    xhr.onerror = () => reject(new Error('Upload failed: network error'));
    xhr.send(form);
  });
}
