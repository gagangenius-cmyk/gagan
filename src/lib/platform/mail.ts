// Emails from the platform itself (signup received, workspace ready) - not
// from a workspace, so nothing is logged in a tenant database. Optional:
// without RESEND_API_KEY / RESEND_FROM_EMAIL the message is skipped and the
// applicant sees the same information on their status page.

export async function sendPlatformEmail(to: string, subject: string, html: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.PLATFORM_FROM_EMAIL || process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from || !to) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, subject, html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) console.error(`Platform email "${subject}" failed: HTTP ${response.status}`);
    return response.ok;
  } catch (error) {
    console.error(`Platform email "${subject}" failed:`, error instanceof Error ? error.message : error);
    return false;
  }
}

/** Tells the platform admins (PLATFORM_NOTIFY_EMAIL) that something waits for them. */
export async function notifyPlatformAdmins(subject: string, text: string): Promise<void> {
  const to = process.env.PLATFORM_NOTIFY_EMAIL;
  if (!to) return;
  const escaped = text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
  await sendPlatformEmail(to, subject, `<p>${escaped}</p><p>Review it in the platform console.</p>`);
}
