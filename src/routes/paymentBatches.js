const express = require('express');
const path = require('path');
const prisma = require('../prismaClient');
const { authenticate, requireRole } = require('../middleware/auth');
const { uploadPdf } = require('../config/upload');
const { writeBatchPdf } = require('../utils/batchPdf');
const { writeAuditLog } = require('../utils/auditLog');

const router = express.Router();

function getStoredFileName(originalName) {
  const baseName = path.basename(originalName, path.extname(originalName))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 80);
  return `${baseName || 'document'}.pdf`;
}

async function uploadBatchDocument(req, res, { documentType, filenameField, label }) {
  try {
    const id = Number(req.params.id);
    if (!req.file) return res.status(400).json({ message: 'Fichier manquant' });

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'Identifiant de lot invalide' });
    }

    if (!req.file.buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      return res.status(400).json({ message: 'Le fichier fourni n’est pas un PDF valide' });
    }

    const fileName = getStoredFileName(req.file.originalname);
    const updated = await prisma.$transaction(async (tx) => {
      const batch = await tx.paymentBatch.findUnique({
        where: { id },
        select: { id: true }
      });
      if (!batch) return null;

      const existingDocument = await tx.paymentBatchDocument.findUnique({
        where: {
          batchId_documentType: { batchId: id, documentType }
        },
        select: { fileName: true }
      });
      await tx.paymentBatchDocument.upsert({
        where: {
          batchId_documentType: { batchId: id, documentType }
        },
        create: {
          batchId: id,
          documentType,
          fileName,
          content: req.file.buffer
        },
        update: {
          fileName,
          content: req.file.buffer
        }
      });

      const result = await tx.paymentBatch.update({
        where: { id },
        data: { [filenameField]: fileName },
        select: { id: true, chequePdf: true, recuPdf: true }
      });
      await writeAuditLog(tx, req, {
        action: existingDocument ? 'UPDATE' : 'CREATE',
        entity: 'DOCUMENT_LOT',
        entityId: id,
        summary: `${existingDocument ? 'Remplacement' : 'Ajout'} du ${label} pour le lot ${id}`,
        ...(existingDocument ? { before: { nomFichier: existingDocument.fileName } } : {}),
        after: { nomFichier: fileName, type: label }
      });
      return result;
    });

    if (!updated) return res.status(404).json({ message: 'Lot de paiement non trouvé' });
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: `Erreur upload ${label}`, detail: err.message });
  }
}

async function downloadBatchDocument(req, res, { documentType, label }) {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'Identifiant de lot invalide' });
    }

    const document = await prisma.paymentBatchDocument.findUnique({
      where: { batchId_documentType: { batchId: id, documentType } },
      select: { fileName: true, content: true }
    });
    if (!document) return res.status(404).json({ message: `${label} non trouvé` });

    const content = Buffer.from(document.content);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', content.length);
    res.setHeader('Content-Disposition', `attachment; filename="${document.fileName}"`);
    res.send(content);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: `Erreur téléchargement ${label.toLowerCase()}`, detail: err.message });
  }
}

async function deleteBatchDocument(req, res, { documentType, filenameField, label }) {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'Identifiant de lot invalide' });
    }

    const deleted = await prisma.$transaction(async (tx) => {
      const document = await tx.paymentBatchDocument.findUnique({
        where: { batchId_documentType: { batchId: id, documentType } },
        select: { id: true }
      });
      if (!document) return false;

      await tx.paymentBatchDocument.delete({ where: { id: document.id } });
      await tx.paymentBatch.update({
        where: { id },
        data: { [filenameField]: null }
      });
      await writeAuditLog(tx, req, {
        action: 'DELETE',
        entity: 'DOCUMENT_LOT',
        entityId: id,
        summary: `Suppression du ${label} du lot ${id}`
      });
      return true;
    });

    if (!deleted) return res.status(404).json({ message: `${label} non trouvé` });
    res.json({ message: `${label} supprimé` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: `Erreur suppression ${label.toLowerCase()}`, detail: err.message });
  }
}

router.post('/:id/cheque', authenticate, requireRole(['ADMIN', 'INSERTEUR']), uploadPdf('cheque'),
  (req, res) => uploadBatchDocument(req, res, {
    documentType: 'CHEQUE',
    filenameField: 'chequePdf',
    label: 'chèque'
  })
);

router.get('/:id/cheque', authenticate, (req, res) => downloadBatchDocument(req, res, {
  documentType: 'CHEQUE',
  label: 'Chèque'
}));

router.delete('/:id/cheque', authenticate, requireRole(['ADMIN']), (req, res) => deleteBatchDocument(req, res, {
  documentType: 'CHEQUE',
  filenameField: 'chequePdf',
  label: 'Chèque'
}));

router.post('/:id/recu', authenticate, requireRole(['ADMIN', 'INSERTEUR']), uploadPdf('recu'),
  (req, res) => uploadBatchDocument(req, res, {
    documentType: 'RECU',
    filenameField: 'recuPdf',
    label: 'reçu'
  })
);

router.get('/:id/recu', authenticate, (req, res) => downloadBatchDocument(req, res, {
  documentType: 'RECU',
  label: 'Reçu'
}));

router.delete('/:id/recu', authenticate, requireRole(['ADMIN']), (req, res) => deleteBatchDocument(req, res, {
  documentType: 'RECU',
  filenameField: 'recuPdf',
  label: 'Reçu'
}));

router.get('/:id/pdf', authenticate, writeBatchPdf);

router.post('/', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const { moisPaiement, anneePaiement } = req.body;

    const factures = await prisma.facture.findMany({
      where: {
        payee: false,
        compteur: {
          propriete: {
            loue: false
          }
        }
      },
      include: {
        compteur: {
          include: {
            propriete: true
          }
        }
      }
    });

    if (!factures.length)
      return res.status(400).json({ message: 'Aucune facture à payer' });

    const total = factures.reduce((sum, f) => sum + parseFloat(f.montant), 0);

    const batch = await prisma.$transaction(async (tx) => {
      const newBatch = await tx.paymentBatch.create({
        data: {
          total,
          moisPaiement: moisPaiement || new Date().getMonth() + 1,
          anneePaiement: anneePaiement || new Date().getFullYear()
        }
      });

      await tx.paymentCounterSnapshot.createMany({
        data: factures.map((facture) => ({
          batchId: newBatch.id,
          sourceFactureId: facture.id,
          proprieteId: facture.compteur.proprieteId,
          compteurId: facture.compteur.id,
          proprieteRg: facture.compteur.propriete.rg,
          proprieteNom: facture.compteur.propriete.nomPropriete,
          quartier: facture.compteur.propriete.quartier,
          localisation: facture.compteur.propriete.localisation,
          numeroCompteur: facture.compteur.numeroCompteur,
          typeCompteur: facture.compteur.typeCompteur,
          numeroFacture: facture.numeroFacture,
          mois: facture.mois,
          annee: facture.annee,
          montant: facture.montant,
          consommationKwh: facture.consommationKwh
        }))
      });

      const facturesGroupes = factures.reduce((acc, facture) => {
        const key = facture.numeroFacture;
        if (!acc[key]) {
          acc[key] = {
            ...facture,
            montant: facture.montant,
            typeCompteur: [facture.compteur.typeCompteur],
            numeroCompteur: [facture.compteur.numeroCompteur],
            mois: facture.mois,
            annee: facture.annee,
            proprieteId: facture.compteur.proprieteId,
            propriete: facture.compteur.propriete
          };
        } else {
          acc[key].montant += facture.montant;
          acc[key].typeCompteur.push(facture.compteur.typeCompteur);
          acc[key].numeroCompteur.push(facture.compteur.numeroCompteur);
        }
        return acc;
      }, {});

      for (const [numeroFacture, factureGroupe] of Object.entries(facturesGroupes)) {
        await tx.payment.create({
          data: {
            montant: parseFloat(factureGroupe.montant),
            numeroFacture: numeroFacture,
            numeroCompteur: factureGroupe.numeroCompteur.join(' / '),
            typeCompteur: factureGroupe.typeCompteur.join(' / '),
            mois: factureGroupe.mois,
            annee: factureGroupe.annee,
            proprieteQuartier: factureGroupe.propriete.quartier,
            proprieteLocalisation: factureGroupe.propriete.localisation,
            proprieteCodeImmeuble: factureGroupe.propriete.codeImmeuble,
            proprieteCodeLocal: factureGroupe.propriete.codeLocal,
            proprieteNom: factureGroupe.propriete.nomPropriete,
            proprieteTypeBien: factureGroupe.propriete.typeBien,
            proprieteProvince: factureGroupe.propriete.province,
            proprieteAdresse: factureGroupe.propriete.adresse,
            proprieteRg: factureGroupe.propriete.rg,
            proprieteId: factureGroupe.proprieteId,
            batchId: newBatch.id
          }
        });
      }

      await tx.facture.updateMany({
        where: {
          id: { in: factures.map(f => f.id) }
        },
        data: {
          payee: true,
          batchId: newBatch.id
        }
      });

      await writeAuditLog(tx, req, {
        action: 'CREATE',
        entity: 'LOT_PAIEMENT',
        entityId: newBatch.id,
        summary: `Création du lot de paiement ${newBatch.id} (${factures.length} facture(s))`,
        after: {
          total,
          moisPaiement: newBatch.moisPaiement,
          anneePaiement: newBatch.anneePaiement,
          nombreFactures: factures.length
        }
      });
      return newBatch;
    });

    res.status(201).json({ message: 'Paiement effectué', batch });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur paiement', detail: err.message });
  }
});

router.get('/', authenticate, async (req, res) => {
  try {
    const batches = await prisma.paymentBatch.findMany({ orderBy: { date: 'desc' } });
    res.json(batches);
  } catch (err) {
    res.status(500).json({ message: 'Erreur récupération historique' });
  }
});

router.get('/:id', authenticate, async (req, res) => {
  try {
    const id = Number(req.params.id);

    const batch = await prisma.paymentBatch.findUnique({
      where: { id },
      include: {
        payments: {
          include: {
            propriete: true
          }
        },
        factures: {
          orderBy: { id: 'asc' },
          select: {
            numeroFacture: true,
            consommationKwh: true,
            compteur: {
              select: {
                numeroCompteur: true,
                typeCompteur: true
              }
            }
          }
        }
      }
    });

    if (!batch) return res.status(404).json({ message: 'Batch non trouvé' });

    const consommationsParFacture = batch.factures.reduce((consommations, facture) => {
      const consommationsFacture = consommations.get(facture.numeroFacture) || [];
      consommationsFacture.push({
        numeroCompteur: facture.compteur.numeroCompteur,
        typeCompteur: facture.compteur.typeCompteur,
        consommationKwh: facture.consommationKwh
      });
      consommations.set(facture.numeroFacture, consommationsFacture);
      return consommations;
    }, new Map());

    const paymentsWithFloat = batch.payments.map(p => ({
      ...p,
      propriete: p.propriete || {
        quartier: p.proprieteQuartier,
        localisation: p.proprieteLocalisation,
        codeImmeuble: p.proprieteCodeImmeuble,
        codeLocal: p.proprieteCodeLocal,
        nomPropriete: p.proprieteNom,
        typeBien: p.proprieteTypeBien,
        province: p.proprieteProvince,
        adresse: p.proprieteAdresse,
        rg: p.proprieteRg
      },
      typeCompteur: p.typeCompteur.split(' / '),
      numeroCompteur: p.numeroCompteur.split(' / '),
      montant: parseFloat(p.montant),
      consommations: consommationsParFacture.get(p.numeroFacture) || []
    }));

    const { factures, ...batchDetails } = batch;
    res.json({ ...batchDetails, payments: paymentsWithFloat, total: parseFloat(batch.total) });
  } catch (err) {
    console.error('Erreur récupération batch:', err);
    res.status(500).json({ message: 'Erreur récupération batch' });
  }
});

router.delete('/:id', authenticate, requireRole(['ADMIN']), async (req, res) => {
  try {
    const id = Number(req.params.id);

    await prisma.$transaction(async (tx) => {
      const batch = await tx.paymentBatch.findUnique({
        where: { id },
        include: { payments: true }
      });
      if (!batch) {
        const error = new Error('Lot de paiement non trouvé');
        error.status = 404;
        throw error;
      }

      const payments = await tx.payment.findMany({
        where: { batchId: id },
        select: {
          id: true,
          numeroFacture: true,
          montant: true,
          numeroCompteur: true,
          typeCompteur: true,
          proprieteId: true
        }
      });

      for (const payment of payments) {
        await tx.compteur.findFirst({
          where: {
            numeroCompteur: payment.numeroCompteur,
            typeCompteur: payment.typeCompteur,
            proprieteId: payment.proprieteId
          }
        });
      }

      await tx.payment.deleteMany({ where: { batchId: id } });
      await tx.paymentBatch.delete({ where: { id } });
      await writeAuditLog(tx, req, {
        action: 'DELETE',
        entity: 'LOT_PAIEMENT',
        entityId: id,
        summary: `Suppression du lot de paiement ${id}`,
        before: {
          total: batch.total,
          moisPaiement: batch.moisPaiement,
          anneePaiement: batch.anneePaiement,
          nombrePaiements: batch.payments.length
        }
      });
    });

    res.json({ message: 'Historique supprimé et données restaurées' });
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ message: 'Erreur suppression batch', detail: err.message });
  }
});

module.exports = router;
