import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "@/lib/db/schema";

export type ConsentType =
  | "account_terms"
  | "ai_processing"
  | "cloud_sync"
  | "voice_live";

export type ConsentStatus = "granted" | "withdrawn";

export type PrivacyRequestType =
  | "grievance"
  | "access"
  | "correction"
  | "erasure"
  | "withdrawal_help"
  | "other";

export type PrivacyRequestStatus = "received" | "in_review" | "resolved";

/**
 * Granular, versioned, withdrawable user consent records.
 * Every state transition is also mirrored into append-only `audit_logs`.
 */
export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.googleSub, { onDelete: "cascade" }),
    consentType: text("consent_type").$type<ConsentType>().notNull(),
    version: text("version").notNull(),
    status: text("status").$type<ConsentStatus>().notNull(),
    source: text("source").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userTypeUnique: uniqueIndex("consent_records_user_type_uidx").on(
      table.userId,
      table.consentType
    ),
    userUpdatedIdx: index("consent_records_user_updated_idx").on(
      table.userId,
      table.updatedAt
    ),
    typeCheck: check(
      "consent_records_type_chk",
      sql`${table.consentType} IN ('account_terms', 'ai_processing', 'cloud_sync', 'voice_live')`
    ),
    statusCheck: check(
      "consent_records_status_chk",
      sql`${table.status} IN ('granted', 'withdrawn')`
    ),
  })
);

/**
 * Grievance & DPDP/GDPR rights request intake table.
 * Strictly stores request metadata + short non-PII summary (no conversation text).
 */
export const privacyRequests = pgTable(
  "privacy_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    referenceCode: text("reference_code").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.googleSub, { onDelete: "cascade" }),
    requestType: text("request_type").$type<PrivacyRequestType>().notNull(),
    summary: text("summary").notNull(),
    status: text("status").$type<PrivacyRequestStatus>().notNull().default("received"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    refUnique: uniqueIndex("privacy_requests_ref_uidx").on(table.referenceCode),
    userCreatedIdx: index("privacy_requests_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
    summaryLenCheck: check(
      "privacy_requests_summary_len_chk",
      sql`char_length(${table.summary}) BETWEEN 5 AND 1000`
    ),
  })
);

export type ConsentRecordRow = typeof consentRecords.$inferSelect;
export type PrivacyRequestRow = typeof privacyRequests.$inferSelect;
