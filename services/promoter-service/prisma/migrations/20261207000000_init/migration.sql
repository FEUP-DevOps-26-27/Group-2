-- CreateTable
CREATE TABLE "promoter" (
    "promoter_id" TEXT NOT NULL,
    "tax_id" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promoter_pkey" PRIMARY KEY ("promoter_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "promoter_tax_id_key" ON "promoter"("tax_id");
