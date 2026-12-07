-- Rename the property and physical-meter tables without recreating or deleting rows.
ALTER TABLE "Compteur" RENAME TO "Propriete";
ALTER TABLE "SousCompteur" RENAME TO "Compteur";

ALTER TABLE "Compteur" RENAME COLUMN "compteurId" TO "proprieteId";
ALTER TABLE "Facture" RENAME COLUMN "sousCompteurId" TO "compteurId";
ALTER TABLE "Payment" RENAME COLUMN "compteurId" TO "proprieteId";

ALTER TABLE "Payment" RENAME COLUMN "compteurQuartier" TO "proprieteQuartier";
ALTER TABLE "Payment" RENAME COLUMN "compteurLocalisation" TO "proprieteLocalisation";
ALTER TABLE "Payment" RENAME COLUMN "compteurCodeImmeuble" TO "proprieteCodeImmeuble";
ALTER TABLE "Payment" RENAME COLUMN "compteurCodeLocal" TO "proprieteCodeLocal";
ALTER TABLE "Payment" RENAME COLUMN "compteurNomPropriete" TO "proprieteNom";
ALTER TABLE "Payment" RENAME COLUMN "compteurTypeBien" TO "proprieteTypeBien";
ALTER TABLE "Payment" RENAME COLUMN "compteurProvince" TO "proprieteProvince";
ALTER TABLE "Payment" RENAME COLUMN "compteurAdresse" TO "proprieteAdresse";
ALTER TABLE "Payment" RENAME COLUMN "compteurRg" TO "proprieteRg";

ALTER TABLE "Propriete" RENAME CONSTRAINT "Compteur_pkey" TO "Propriete_pkey";
ALTER TABLE "Compteur" RENAME CONSTRAINT "SousCompteur_pkey" TO "Compteur_pkey";
ALTER INDEX "SousCompteur_numeroCompteur_key" RENAME TO "Compteur_numeroCompteur_key";
ALTER TABLE "Compteur" RENAME CONSTRAINT "SousCompteur_compteurId_fkey" TO "Compteur_proprieteId_fkey";
ALTER TABLE "Facture" RENAME CONSTRAINT "Facture_sousCompteurId_fkey" TO "Facture_compteurId_fkey";
ALTER TABLE "Payment" RENAME CONSTRAINT "Payment_compteurId_fkey" TO "Payment_proprieteId_fkey";
