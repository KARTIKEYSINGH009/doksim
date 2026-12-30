import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "@/lib/db/schema";

export type BetaMemberSource = "invite" | "allowlist" | "admin";
export type BetaMemberStatus = "active" | "revoked";
export type BetaFeedbackCategory = "bug" | "confusing" | "wrong_read" | "feature";
export type BetaFeedbackTriageStatus =
  | "new"
  | "triaged"
  | "added_to_eval"
  | "resolved";

export const betaInvites = pgTable("beta_invites", {
  id: uuid("id").defaultRandom().primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  label: text("label").notNull().default("beta-wave"),
  maxUses: integer("max_uses").notNull().default(1),
  uses: integer("uses").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdBy: text("created_by").notNull().default("admin"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const betaMembers = pgTable("beta_members", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.googleSub, { onDelete: "cascade" }),
  source: text("source").$type<BetaMemberSource>().notNull(),
  inviteId: uuid("invite_id").references(() => betaInvites.id, {
    onDelete: "set null",
  }),
  status: text("status").$type<BetaMemberStatus>().notNull().default("active"),
  invitedAt: timestamp("invited_at", { withTimezone: true }).notNull().defaultNow(),
  onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const betaFeedback = pgTable("beta_feedback", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.googleSub, { onDelete: "cascade" }),
  category: text("category").$type<BetaFeedbackCategory>().notNull(),
  rating: integer("rating"),
  message: text("message").notNull(),
  redactedExcerpt: text("redacted_excerpt"),
  triageStatus: text("triage_status")
    .$type<BetaFeedbackTriageStatus>()
    .notNull()
    .default("new"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const betaWaitlist = pgTable("beta_waitlist", {
  id: uuid("id").defaultRandom().primaryKey(),
  emailHash: text("email_hash").notNull().unique(),
  emailMasked: text("email_masked").notNull(),
  note: text("note"),
  consentGranted: boolean("consent_granted").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const betaAllowlist = pgTable("beta_allowlist", {
  id: uuid("id").defaultRandom().primaryKey(),
  emailHash: text("email_hash").notNull().unique(),
  emailMasked: text("email_masked").notNull(),
  addedBy: text("added_by").notNull().default("admin"),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const betaAuditLog = pgTable("beta_audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  targetId: text("target_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
