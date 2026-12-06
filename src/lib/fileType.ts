// Detects a file's real type from its first bytes ("magic numbers").
//
// The browser-supplied `file.type` and the file extension are both chosen by
// the uploader, so an attacker can label an HTML/SVG page "image/png" and get
// it stored and later served from our origin (stored XSS) or pass off an
// executable as a PDF. Every upload is checked here instead, and only these
// document/image types are accepted. SVG and HTML are deliberately absent:
// both can carry script.

export type DetectedFileType = {
  mime: string;
  ext: string;
};

const startsWith = (buf: Uint8Array, bytes: number[], offset = 0) =>
  bytes.every((b, i) => buf[offset + i] === b);

const ascii = (buf: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...buf.subarray(start, end));

export function detectFileType(head: Uint8Array): DetectedFileType | null {
  if (head.length < 4) return null;
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: 'application/pdf', ext: 'pdf' }; // %PDF-
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', ext: 'png' };
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', ext: 'jpg' };
  if (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a') return { mime: 'image/gif', ext: 'gif' };
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (ascii(head, 4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)$/.test(ascii(head, 8, 12))) {
    return { mime: 'image/heic', ext: 'heic' };
  }
  // ZIP container: .docx / .xlsx / .pptx (Office Open XML).
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) return { mime: 'application/zip', ext: 'zip' };
  // OLE2 compound file: legacy .doc / .xls.
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return { mime: 'application/x-ole-storage', ext: 'ole' };
  }
  return null;
}

const OFFICE_EXTENSIONS: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
};

/**
 * The content type to store/serve a file as, or null when the bytes are not
 * an accepted type. Office containers are refined by extension (a ZIP that
 * claims .docx is served as docx; any other ZIP is rejected).
 */
export function resolveAllowedType(head: Uint8Array, fileName: string): DetectedFileType | null {
  const detected = detectFileType(head);
  if (!detected) return null;
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (detected.mime === 'application/zip') {
    return ['docx', 'xlsx', 'pptx'].includes(ext) ? { mime: OFFICE_EXTENSIONS[ext], ext } : null;
  }
  if (detected.mime === 'application/x-ole-storage') {
    return ['doc', 'xls'].includes(ext) ? { mime: OFFICE_EXTENSIONS[ext], ext } : null;
  }
  return detected;
}

/** Content types that are safe to render inline in the browser. */
export const INLINE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']);
