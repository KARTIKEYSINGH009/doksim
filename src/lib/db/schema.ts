import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export interface DossierFinding {
  id: string;
  claim: string;
  honestyLabel: "Observed" | "Plausible read" | "Speculative" | "Insufficient evidence";
  exactQuote: string;
  charStart?: number;
  charEnd?: number;
}

export interface CaseDossierJson {
  summary: string;
  findings: DossierFinding[];
  updatedAt?: string;
}

export interface DeskDrawerJson {
  folder?: string;
  tags?: string[];
  pinned?: boolean;
  notes?: string;
}

/**
 * Users table keyed by immutable Google OAuth `sub`.
 * Cloud sync is strictly OPT-IN (`syncOptIn` defaults to false).
 */
export const users = pgTable("users", {
  googleSub: text("google_sub").primaryKey(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  picture: text("picture"),
  sessionVersion: integer("session_version").notNull().default(1),
  syncOptIn: boolean("sync_opt_in").notNull().default(false),
  syncConsentVersion: text("sync_consent_version"),
  syncConsentedAt: timestamp("sync_consented_at", { withTimezone: true }),
  syncOptedOutAt: timestamp("sync_opted_out_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Synced cases table — stores ONLY user-confirmed, redacted extracted text + quote-backed dossier.
 * Raw screenshots, PDFs, and DOCX files are NEVER stored.
 *
 * NOTE: `messages` chat history sync is explicitly deferred until post-beta validation to keep
 * Neon free-tier storage tiny and minimize sensitive-text retention surface.
 */
export const cases = pgTable(
  "cases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.googleSub, { onDelete: "cascade" }),
    clientCaseId: text("client_case_id").notNull(),
    contentHash: text("content_hash").notNull(),
    title: text("title").notNull(),
    redactedText: text("redacted_text").notNull(),
    dossier: jsonb("dossier").$type<CaseDossierJson>().notNull(),
    deskDrawer: jsonb("desk_drawer").$type<DeskDrawerJson>().notNull().default({}),
    version: integer("version").notNull().default(1),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userClientCaseUnique: uniqueIndex("cases_user_client_case_uidx").on(
      table.userId,
      table.clientCaseId
    ),
    userUpdatedIdx: index("cases_user_updated_idx").on(table.userId, table.updatedAt),
    userContentHashIdx: index("cases_user_content_hash_idx").on(
      table.userId,
      table.contentHash
    ),
    titleLengthCheck: check("cases_title_len_chk", sql`char_length(${table.title}) <= 200`),
    redactedTextLengthCheck: check(
      "cases_redacted_text_len_chk",
      sql`char_length(${table.redactedText}) <= 50000`
    ),
    dossierBytesCheck: check(
      "cases_dossier_bytes_chk",
      sql`octet_length(${table.dossier}::text) <= 32768`
    ),
    drawerBytesCheck: check(
      "cases_drawer_bytes_chk",
      sql`octet_length(${table.deskDrawer}::text) <= 10240`
    ),
  })
);

/**
 * Append-only audit log for consent, export, hard-delete, and sync lifecycle events.
 * Stores HMAC-hashed user identifier (`userHash`) and zero conversation content.
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userHash: text("user_hash").notNull(),
    action: text("action").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userHashCreatedIdx: index("audit_logs_user_created_idx").on(
      table.userHash,
      table.createdAt
    ),
  })
);

export type UserRow = typeof users.$inferSelect;
export type CaseRow = typeof cases.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
