import * as Sentry from "@sentry/nextjs";
import { buildSentryInitOptions } from "@/lib/observability/sentry-scrub";

const opts = buildSentryInitOptions({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  runtime: "client",
});

if (opts.enabled) {
  Sentry.init(opts as Parameters<typeof Sentry.init>[0]);
}
