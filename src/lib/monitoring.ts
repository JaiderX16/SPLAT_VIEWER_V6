/**
 * Error reporting with Sentry, loaded only when the build sets VITE_SENTRY_DSN (main.tsx imports this lazily).
 * Uncaught errors and unhandled promise rejections are sent; no performance tracing, no personal data.
 */
import * as Sentry from '@sentry/browser';

export function startMonitoring(dsn: string) {
  Sentry.init({
    dsn,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
    tracesSampleRate: 0,
    // Only the error itself: no user fields, cookies, headers, bodies or query strings.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
  });
}
