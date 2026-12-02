-- Preserve the identifying data from a compteur on each payment so the
-- payment history remains readable after the compteur itself is removed.
ALTER TABLE "Payment"
  ADD COLUMN "mois" INTEGER,
  ADD COLUMN "annee" INTEGER,
  ADD COLUMN "compteurQuartier" TEXT,
  ADD COLUMN "compteurLocalisation" TEXT,
  ADD COLUMN "compteurCodeImmeuble" TEXT,
  ADD COLUMN "compteurCodeLocal" TEXT,
  ADD COLUMN "compteurNomPropriete" TEXT,
  ADD COLUMN "compteurTypeBien" TEXT,
  ADD COLUMN "compteurProvince" TEXT,
  ADD COLUMN "compteurAdresse" TEXT,
  ADD COLUMN "compteurRg" TEXT;

UPDATE "Payment" AS payment
SET
  "compteurQuartier" = compteur."quartier",
  "compteurLocalisation" = compteur."localisation",
  "compteurCodeImmeuble" = compteur."codeImmeuble",
  "compteurCodeLocal" = compteur."codeLocal",
  "compteurNomPropriete" = compteur."nomPropriete",
  "compteurTypeBien" = compteur."typeBien",
  "compteurProvince" = compteur."province",
  "compteurAdresse" = compteur."adresse",
  "compteurRg" = compteur."rg"
FROM "Compteur" AS compteur
WHERE payment."compteurId" = compteur."id";

UPDATE "Payment" AS payment
SET
  "mois" = (
    SELECT f."mois" FROM "Facture" AS f
    WHERE f."batchId" = payment."batchId"
      AND f."numeroFacture" = payment."numeroFacture"
    ORDER BY f."id" LIMIT 1
  ),
  "annee" = (
    SELECT f."annee" FROM "Facture" AS f
    WHERE f."batchId" = payment."batchId"
      AND f."numeroFacture" = payment."numeroFacture"
    ORDER BY f."id" LIMIT 1
  )
WHERE EXISTS (
  SELECT 1 FROM "Facture" AS f
  WHERE f."batchId" = payment."batchId"
    AND f."numeroFacture" = payment."numeroFacture"
);

UPDATE "Payment" AS payment
SET
  "mois" = COALESCE(batch."moisPaiement", EXTRACT(MONTH FROM batch."date")::INTEGER),
  "annee" = COALESCE(batch."anneePaiement", EXTRACT(YEAR FROM batch."date")::INTEGER)
FROM "PaymentBatch" AS batch
WHERE payment."batchId" = batch."id"
  AND (payment."mois" IS NULL OR payment."annee" IS NULL);

ALTER TABLE "Payment" ALTER COLUMN "compteurId" DROP NOT NULL;

ALTER TABLE "Payment" DROP CONSTRAINT "Payment_compteurId_fkey";
ALTER TABLE "Payment"
  ADD CONSTRAINT "Payment_compteurId_fkey"
  FOREIGN KEY ("compteurId") REFERENCES "Compteur"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
