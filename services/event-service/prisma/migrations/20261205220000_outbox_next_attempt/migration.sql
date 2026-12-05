-- AlterTable
ALTER TABLE "outbox" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(3);

-- Partial index for the relay's poll (Prisma does not model partial indexes).
CREATE INDEX "outbox_pending_idx" ON "outbox" ("occurred_at") WHERE "published_at" IS NULL;
