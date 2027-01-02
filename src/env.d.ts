/// <reference types="vite/client" />

/** Build-time settings, all optional: see .env.example. */
interface ImportMetaEnv {
  /** Sentry project DSN. Without it no error reporting is loaded. */
  readonly VITE_SENTRY_DSN?: string;
  /** Sentry environment name; defaults to the Vite mode ("production"). */
  readonly VITE_SENTRY_ENVIRONMENT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
