import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// External origins the browser legitimately talks to:
// - Pusher Channels (realtime chat/notifications): HTTPS auth/fallback + WebSocket
// - Vercel Blob: direct client uploads and serving uploaded files/images
const PUSHER = "https://*.pusher.com wss://*.pusher.com";
const BLOB = "https://*.vercel-storage.com https://vercel.com";
// - Cloudflare Turnstile: the bot check on the self-serve signup form
const TURNSTILE = "https://challenges.cloudflare.com";

// Enforced baseline CSP. It shuts the high-impact doors (plugins, <base>
// hijacking, clickjacking, posting forms to foreign origins, loading scripts
// from foreign origins) without breaking what the app does today: Next.js
// hydration scripts, inline style attributes, and the print popups that
// document.write() inline HTML into about:blank windows (which inherit this
// policy). Script-level XSS defence comes from output escaping (src/lib/html.ts)
// until the strict policy below is clean enough to enforce.
const enforcedCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${TURNSTILE}${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${PUSHER} ${BLOB}${isProd ? "" : " ws: http://localhost:*"}`,
  `frame-src 'self' blob: ${BLOB} ${TURNSTILE}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join("; ");

// Strict policy, report-only: no inline scripts. Violations are POSTed to
// /api/csp-report so we can find and remove every inline script before
// switching this to enforcement (Phase 1 follow-up).
const reportOnlyCsp = [
  "default-src 'self'",
  `script-src 'self' ${TURNSTILE}`,
  `frame-src 'self' blob: ${BLOB} ${TURNSTILE}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${PUSHER} ${BLOB}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "report-uri /api/csp-report",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: enforcedCsp },
  { key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  ...(isProd
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
    : []),
];

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Self-contained server bundle for the Docker image (Dockerfile.prod copies
  // .next/standalone and runs server.js).
  output: "standalone",
  // Database drivers are loaded from node_modules at runtime instead of being
  // bundled (Sequelize references optional dialect packages we do not install).
  serverExternalPackages: ["sequelize", "mysql2"],
  poweredByHeader: false,
  compress: true,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // API responses carry personal data: never let a browser or proxy cache them.
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }] },
    ];
  },
};

export default nextConfig;
