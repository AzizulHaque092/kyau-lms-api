-- CreateEnum
CREATE TYPE "ClassMode" AS ENUM ('ONLINE', 'IN_PERSON');

-- AlterTable
ALTER TABLE "live_classes" ADD COLUMN     "mode" "ClassMode" NOT NULL DEFAULT 'ONLINE',
ADD COLUMN     "room" TEXT,
ALTER COLUMN "join_url" DROP NOT NULL;
