-- CreateEnum
CREATE TYPE "PaymentDocumentType" AS ENUM ('CHEQUE', 'RECU');

-- CreateTable
CREATE TABLE "payment_batch_documents" (
    "id" SERIAL NOT NULL,
    "batchId" INTEGER NOT NULL,
    "documentType" "PaymentDocumentType" NOT NULL,
    "fileName" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_batch_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_batch_documents_batchId_documentType_key" ON "payment_batch_documents"("batchId", "documentType");

-- AddForeignKey
ALTER TABLE "payment_batch_documents" ADD CONSTRAINT "payment_batch_documents_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PaymentBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
