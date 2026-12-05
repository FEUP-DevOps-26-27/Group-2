-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EventCategory" AS ENUM ('MUSIC', 'THEATER', 'SPORTS', 'CONFERENCE', 'OTHER');

-- CreateTable
CREATE TABLE "event" (
    "event_id" TEXT NOT NULL,
    "promoter_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" "EventCategory" NOT NULL,
    "min_age" INTEGER,
    "max_tickets" INTEGER NOT NULL,
    "status" "EventStatus" NOT NULL,
    "place_id" TEXT,
    "reservation_id" TEXT,
    "place_name" TEXT,
    "city" TEXT,
    "start_date_time" TIMESTAMPTZ(3) NOT NULL,
    "end_date_time" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "outbox" (
    "id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "routing_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_message" (
    "message_id" TEXT NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_message_pkey" PRIMARY KEY ("message_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "event_reservation_id_key" ON "event"("reservation_id");

-- CreateIndex
CREATE INDEX "event_status_category_city_start_date_time_idx" ON "event"("status", "category", "city", "start_date_time");

-- CreateIndex
CREATE INDEX "event_promoter_id_status_idx" ON "event"("promoter_id", "status");

-- CreateIndex
CREATE INDEX "event_status_end_date_time_idx" ON "event"("status", "end_date_time");

-- CreateIndex
CREATE INDEX "event_promoter_id_place_id_status_idx" ON "event"("promoter_id", "place_id", "status");

-- CreateIndex
CREATE INDEX "outbox_published_at_occurred_at_idx" ON "outbox"("published_at", "occurred_at");
