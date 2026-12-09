CREATE TABLE "payment_counter_snapshots" (
    "id" SERIAL NOT NULL,
    "batchId" INTEGER NOT NULL,
    "sourceFactureId" INTEGER,
    "proprieteId" INTEGER NOT NULL,
    "compteurId" INTEGER NOT NULL,
    "proprieteRg" TEXT NOT NULL,
    "proprieteNom" TEXT,
    "quartier" TEXT,
    "localisation" TEXT,
    "numeroCompteur" TEXT NOT NULL,
    "typeCompteur" TEXT NOT NULL,
    "numeroFacture" TEXT NOT NULL,
    "mois" INTEGER NOT NULL,
    "annee" INTEGER NOT NULL,
    "montant" DOUBLE PRECISION NOT NULL,
    "consommationKwh" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_counter_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "payment_counter_snapshots_sourceFactureId_key"
ON "payment_counter_snapshots"("sourceFactureId");
CREATE INDEX "payment_counter_snapshots_compteurId_annee_mois_idx"
ON "payment_counter_snapshots"("compteurId", "annee", "mois");
CREATE INDEX "payment_counter_snapshots_proprieteRg_compteurId_idx"
ON "payment_counter_snapshots"("proprieteRg", "compteurId");

ALTER TABLE "payment_counter_snapshots"
ADD CONSTRAINT "payment_counter_snapshots_batchId_fkey"
FOREIGN KEY ("batchId") REFERENCES "PaymentBatch"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "payment_counter_snapshots" (
    "batchId",
    "sourceFactureId",
    "proprieteId",
    "compteurId",
    "proprieteRg",
    "proprieteNom",
    "quartier",
    "localisation",
    "numeroCompteur",
    "typeCompteur",
    "numeroFacture",
    "mois",
    "annee",
    "montant",
    "consommationKwh"
)
SELECT
    f."batchId",
    f."id",
    c."proprieteId",
    c."id",
    p."rg",
    p."nomPropriete",
    p."quartier",
    p."localisation",
    c."numeroCompteur",
    c."typeCompteur",
    f."numeroFacture",
    f."mois",
    f."annee",
    f."montant",
    f."consommationKwh"
FROM "Facture" f
JOIN "Compteur" c ON c."id" = f."compteurId"
JOIN "Propriete" p ON p."id" = c."proprieteId"
WHERE f."payee" = TRUE
  AND f."batchId" IS NOT NULL;
