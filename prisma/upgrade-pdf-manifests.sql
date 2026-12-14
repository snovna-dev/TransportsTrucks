BEGIN;

ALTER TABLE "cargo"
    ADD COLUMN IF NOT EXISTS "position" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS "sender_id" BIGINT,
    ADD COLUMN IF NOT EXISTS "recipient_id" BIGINT,
    ADD COLUMN IF NOT EXISTS "cargo_owner_id" BIGINT,
    ADD COLUMN IF NOT EXISTS "policy_owner_name" VARCHAR(200);

ALTER TABLE "manifest_jobs"
    ADD COLUMN IF NOT EXISTS "source_job_id" BIGINT,
    ADD COLUMN IF NOT EXISTS "first_page" INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS "cargo_manifest_id_position_key" ON "cargo" ("manifest_id", "position");
CREATE INDEX IF NOT EXISTS "manifest_jobs_source_job_id_idx" ON "manifest_jobs" ("source_job_id");

DO $constraints$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'cargo'::regclass AND conname = 'cargo_sender_id_fkey') THEN
        ALTER TABLE "cargo" ADD CONSTRAINT "cargo_sender_id_fkey"
            FOREIGN KEY ("sender_id") REFERENCES "persons_or_companies" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'cargo'::regclass AND conname = 'cargo_recipient_id_fkey') THEN
        ALTER TABLE "cargo" ADD CONSTRAINT "cargo_recipient_id_fkey"
            FOREIGN KEY ("recipient_id") REFERENCES "persons_or_companies" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'cargo'::regclass AND conname = 'cargo_cargo_owner_id_fkey') THEN
        ALTER TABLE "cargo" ADD CONSTRAINT "cargo_cargo_owner_id_fkey"
            FOREIGN KEY ("cargo_owner_id") REFERENCES "persons_or_companies" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'manifest_jobs'::regclass AND conname = 'manifest_jobs_source_job_id_fkey') THEN
        ALTER TABLE "manifest_jobs" ADD CONSTRAINT "manifest_jobs_source_job_id_fkey"
            FOREIGN KEY ("source_job_id") REFERENCES "manifest_jobs" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END;
$constraints$;

UPDATE "cargo" AS cargo
SET "sender_id" = manifest."sender_id",
    "recipient_id" = manifest."recipient_id",
    "cargo_owner_id" = manifest."cargo_owner_id",
    "policy_owner_name" = manifest."policy_owner_name"
FROM "manifests" AS manifest
WHERE cargo."manifest_id" = manifest."id" AND cargo."position" = 1
  AND (cargo."sender_id", cargo."recipient_id", cargo."cargo_owner_id", cargo."policy_owner_name")
    IS DISTINCT FROM (manifest."sender_id", manifest."recipient_id", manifest."cargo_owner_id", manifest."policy_owner_name");

DROP INDEX IF EXISTS "cargo_manifest_id_key";

COMMIT;
