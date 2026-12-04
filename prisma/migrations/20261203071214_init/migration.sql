-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'INSERTEUR', 'CLIENT', 'PENDING');

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "profilePicture" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'PENDING',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "used" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Compteur" (
    "id" SERIAL NOT NULL,
    "quartier" TEXT NOT NULL,
    "localisation" TEXT NOT NULL,
    "loue" BOOLEAN NOT NULL DEFAULT false,
    "codeImmeuble" TEXT DEFAULT 'N/A',
    "codeLocal" TEXT DEFAULT 'N/A',
    "nomPropriete" TEXT NOT NULL DEFAULT 'N/A',
    "typeBien" TEXT NOT NULL DEFAULT 'placement',
    "province" TEXT NOT NULL DEFAULT 'N/A',
    "adresse" TEXT DEFAULT 'N/A',
    "rg" TEXT NOT NULL,

    CONSTRAINT "Compteur_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SousCompteur" (
    "id" SERIAL NOT NULL,
    "numeroCompteur" TEXT NOT NULL,
    "typeCompteur" TEXT NOT NULL DEFAULT 'eau',
    "compteurId" INTEGER NOT NULL,

    CONSTRAINT "SousCompteur_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Facture" (
    "id" SERIAL NOT NULL,
    "numeroFacture" TEXT NOT NULL,
    "montant" DOUBLE PRECISION NOT NULL,
    "mois" INTEGER NOT NULL,
    "annee" INTEGER NOT NULL,
    "sousCompteurId" INTEGER NOT NULL,
    "payee" BOOLEAN NOT NULL DEFAULT false,
    "batchId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Facture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentBatch" (
    "id" SERIAL NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "total" DOUBLE PRECISION NOT NULL,
    "chequePdf" TEXT,
    "recuPdf" TEXT,
    "moisPaiement" INTEGER,
    "anneePaiement" INTEGER,

    CONSTRAINT "PaymentBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" SERIAL NOT NULL,
    "montant" DOUBLE PRECISION NOT NULL,
    "numeroFacture" TEXT,
    "numeroCompteur" TEXT NOT NULL,
    "typeCompteur" TEXT NOT NULL,
    "mois" INTEGER,
    "annee" INTEGER,
    "compteurQuartier" TEXT,
    "compteurLocalisation" TEXT,
    "compteurCodeImmeuble" TEXT,
    "compteurCodeLocal" TEXT,
    "compteurNomPropriete" TEXT,
    "compteurTypeBien" TEXT,
    "compteurProvince" TEXT,
    "compteurAdresse" TEXT,
    "compteurRg" TEXT,
    "compteurId" INTEGER,
    "batchId" INTEGER NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_key" ON "password_reset_tokens"("token");

-- CreateIndex
CREATE UNIQUE INDEX "SousCompteur_numeroCompteur_key" ON "SousCompteur"("numeroCompteur");

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SousCompteur" ADD CONSTRAINT "SousCompteur_compteurId_fkey" FOREIGN KEY ("compteurId") REFERENCES "Compteur"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Facture" ADD CONSTRAINT "Facture_sousCompteurId_fkey" FOREIGN KEY ("sousCompteurId") REFERENCES "SousCompteur"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Facture" ADD CONSTRAINT "Facture_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PaymentBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_compteurId_fkey" FOREIGN KEY ("compteurId") REFERENCES "Compteur"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PaymentBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
