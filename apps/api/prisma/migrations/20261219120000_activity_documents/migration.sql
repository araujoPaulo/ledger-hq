-- CreateEnum
CREATE TYPE "ActivityDocumentKind" AS ENUM ('START', 'CHANGE', 'CURRENT');

-- CreateTable
CREATE TABLE "ActivityDocument" (
    "id" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "kind" "ActivityDocumentKind" NOT NULL,
    "changedOn" DATE,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ActivityDocument_clientId_idx" ON "ActivityDocument"("clientId");

-- AddForeignKey
ALTER TABLE "ActivityDocument" ADD CONSTRAINT "ActivityDocument_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "FiscalProfile"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Not expressible in schema.prisma. Guarded by schema-constraints.integration.test.ts.
CREATE UNIQUE INDEX "ActivityDocument_one_start_and_one_current"
  ON "ActivityDocument"("clientId", "kind") WHERE "kind" <> 'CHANGE';

ALTER TABLE "ActivityDocument" ADD CONSTRAINT "activity_document_changed_on"
  CHECK (("kind" = 'CHANGE') = ("changedOn" IS NOT NULL));
