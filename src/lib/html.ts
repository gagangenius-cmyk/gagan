/**
 * Escapes a value for safe interpolation into HTML text or a quoted attribute.
 *
 * Use this for EVERY untrusted value placed into an HTML string (print/receipt
 * popups written with document.write, html2canvas/jsPDF sources, email bodies,
 * dangerouslySetInnerHTML). Lead names, emails, remarks and so on can arrive
 * unauthenticated through the public web-to-leads form, so an unescaped
 * `<img src=x onerror=...>` would run with a staff member's session.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escapes, then turns newlines into <br/> for multi-line text blocks. */
export function escapeHtmlMultiline(value: unknown): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br/>');
}
