/*
  Warnings:

  - You are about to drop the column `head_id` on the `departments` table. All the data in the column will be lost.

*/
-- Users now belong to a department.
ALTER TABLE "users" ADD COLUMN     "department_id" TEXT;

-- Existing admins ran everything, so they become Super Admins.
UPDATE "users" SET "role" = 'SUPER_ADMIN' WHERE "role" = 'ADMIN';

-- A department's head now belongs to that department.
UPDATE "users" SET "department_id" = d."id" FROM "departments" d WHERE d."head_id" = "users"."id";

-- DropForeignKey
ALTER TABLE "departments" DROP CONSTRAINT "departments_head_id_fkey";

-- DropIndex
DROP INDEX "departments_head_id_key";

-- AlterTable
ALTER TABLE "departments" DROP COLUMN "head_id";


-- CreateIndex
CREATE INDEX "users_department_id_idx" ON "users"("department_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
