export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
      throw new Error('JWT_SECRET must be set in production. Set it in .env.production before starting the server.');
    }

    // Scheduled jobs must run in exactly one process. With several app
    // replicas (docker-compose.prod.yml) the web replicas set
    // RUN_SCHEDULED_JOBS=false and a single `worker` container runs them;
    // otherwise every replica would send every reminder/report once each.
    // Unset = run them (single-process deployments keep working unchanged).
    if (process.env.RUN_SCHEDULED_JOBS === 'false') return;

    const { startRenewalReminderCron } = await import('@/lib/renewal-reminder-cron');
    await startRenewalReminderCron();

    const { startMonthlyReportCron } = await import('@/lib/monthly-report-cron');
    await startMonthlyReportCron();

    const { startLeadPoolSlaCron } = await import('@/lib/lead-pool-sla-cron');
    await startLeadPoolSlaCron();

    const { startAutomationRulesCron } = await import('@/lib/automation-rules-cron');
    await startAutomationRulesCron();

    // Multi-tenant only: nightly usage snapshot.
    const { startBillingUsageCron } = await import('@/lib/billing/usage-cron');
    await startBillingUsageCron();

    // Retention of the security log (and, multi-tenant, workspace deletion).
    const { startComplianceCron } = await import('@/lib/compliance-cron');
    await startComplianceCron();
  }
}

// Next.js's own catch-all for errors that escape a route/Server Component's
// own try/catch entirely (most API routes here already catch and return a
// normal error response themselves, so this is a backstop for what they
// don't - not full coverage on its own; see src/lib/errorTracking.ts's own
// comment for why route-by-route adoption still matters for the rest).
export async function onRequestError(
  error: unknown,
  request: { path: string; method: string; headers?: Record<string, string | string[] | undefined> },
) {
  const { captureError } = await import('@/lib/errorTracking');
  const host = request.headers?.host;
  captureError(error, { route: `${request.method} ${request.path}`, tenant: Array.isArray(host) ? host[0] : host ?? null });
}
