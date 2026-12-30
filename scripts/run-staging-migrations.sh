#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=false
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
fi

MIGRATIONS=(
  "drizzle/0000_init_p0_3.sql"
  "drizzle/0001_rls.sql"
  "drizzle/0002_p0_3_1_rls_fix.sql"
  "drizzle/0003_p0_4_privacy_consent.sql"
  "drizzle/0004_p0_7_beta_gate.sql"
  "drizzle/0005_p0_7_1_beta_rls_and_cohort.sql"
)

echo "=== Doksim Staging Migration Runner (dry_run=${DRY_RUN}) ==="
if [[ "${DRY_RUN}" == "false" && "${DATABASE_URL_ADMIN:-}" == *"doksim_app"* ]]; then
  echo "ERROR: DATABASE_URL_ADMIN must be the Neon owner URL, not doksim_app (migrations need owner)." >&2
  exit 2
fi

if [[ "${DRY_RUN}" == "false" && -z "${DATABASE_URL_ADMIN:-}" ]]; then
  echo "ERROR: DATABASE_URL_ADMIN (Neon staging owner URL) is required." >&2
  exit 2
fi

for f in "${MIGRATIONS[@]}"; do
  if [[ ! -f "$f" ]]; then
    echo "ERROR: migration file missing from repo: $f" >&2
    exit 2
  fi
  if [[ "${DRY_RUN}" == "true" ]]; then
    echo "WOULD APPLY: $f"
  else
    echo "APPLYING: $f"
    psql "${DATABASE_URL_ADMIN}" -v ON_ERROR_STOP=1 -f "$f"
  fi
done

echo "=== Migration run complete ==="
