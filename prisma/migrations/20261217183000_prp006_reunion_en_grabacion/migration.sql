-- AlterTable
ALTER TABLE "Meeting" ADD COLUMN     "recordingId" TEXT,
ADD COLUMN     "recordingOffsetMs" INTEGER;

-- AlterTable
ALTER TABLE "Transcript" ADD COLUMN     "translation" TEXT,
ADD COLUMN     "translationLang" TEXT;

-- CreateIndex
CREATE INDEX "Meeting_recordingId_idx" ON "Meeting"("recordingId");

-- AddForeignKey
ALTER TABLE "Meeting" ADD CONSTRAINT "Meeting_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "Recording"("id") ON DELETE SET NULL ON UPDATE CASCADE;

