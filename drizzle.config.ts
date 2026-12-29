import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit uses DATABASE_URL_UNPOOLED (direct Neon endpoint) for DDL migrations,
 * falling back to DATABASE_URL if only one is set locally.
 * NEVER run migrations automatically inside Vercel build/deploy — run manually against
 * staging first, then production.
 */
export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || "",
  },
  strict: true,
  verbose: true,
});
