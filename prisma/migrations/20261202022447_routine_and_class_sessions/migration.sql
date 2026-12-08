/*
  Warnings:

  - You are about to drop the `live_classes` table. If the table is not empty, all the data it contains will be lost.

*/
-- CreateEnum
CREATE TYPE "ClassStatus" AS ENUM ('SCHEDULED', 'CANCELLED');

-- DropForeignKey
ALTER TABLE "live_classes" DROP CONSTRAINT "live_classes_section_id_fkey";

-- DropForeignKey
ALTER TABLE "live_classes" DROP CONSTRAINT "live_classes_teacher_id_fkey";

-- AlterTable
ALTER TABLE "materials" ADD COLUMN     "class_id" TEXT;

-- DropTable
DROP TABLE "live_classes";

-- DropEnum
DROP TYPE "LiveClassStatus";

-- CreateTable
CREATE TABLE "routine_slots" (
    "id" TEXT NOT NULL,
    "section_id" TEXT NOT NULL,
    "day_of_week" INTEGER NOT NULL,
    "start_time" TEXT NOT NULL,
    "duration_minutes" INTEGER NOT NULL,
    "mode" "ClassMode" NOT NULL DEFAULT 'IN_PERSON',
    "room" TEXT,
    "join_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "routine_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "class_sessions" (
    "id" TEXT NOT NULL,
    "section_id" TEXT NOT NULL,
    "routine_slot_id" TEXT,
    "slot_date" DATE,
    "created_by_id" TEXT,
    "topic" TEXT,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "duration_minutes" INTEGER NOT NULL,
    "original_starts_at" TIMESTAMP(3),
    "mode" "ClassMode" NOT NULL DEFAULT 'IN_PERSON',
    "room" TEXT,
    "join_url" TEXT,
    "zoom_meeting_id" TEXT,
    "start_url" TEXT,
    "status" "ClassStatus" NOT NULL DEFAULT 'SCHEDULED',
    "customized" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "class_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "routine_slots_section_id_idx" ON "routine_slots"("section_id");

-- CreateIndex
CREATE INDEX "class_sessions_section_id_starts_at_idx" ON "class_sessions"("section_id", "starts_at");

-- CreateIndex
CREATE INDEX "class_sessions_starts_at_idx" ON "class_sessions"("starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "class_sessions_routine_slot_id_slot_date_key" ON "class_sessions"("routine_slot_id", "slot_date");

-- CreateIndex
CREATE INDEX "materials_class_id_idx" ON "materials"("class_id");

-- AddForeignKey
ALTER TABLE "materials" ADD CONSTRAINT "materials_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "class_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routine_slots" ADD CONSTRAINT "routine_slots_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_routine_slot_id_fkey" FOREIGN KEY ("routine_slot_id") REFERENCES "routine_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
