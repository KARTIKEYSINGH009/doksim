import * as Sentry from "@sentry/nextjs";
import { buildSentryInitOptions } from "@/lib/observability/sentry-scrub";

const opts = buildSentryInitOptions({
  dsn: process.env.SENTRY_DSN,
  runtime: "server",
});

if (opts.enabled) {
  Sentry.init(opts as Parameters<typeof Sentry.init>[0]);
}
