const express = require('express');
const path = require('path');
const prisma = require('../prismaClient');
const { authenticate, requireRole } = require('../middleware/auth');
const { uploadPdf } = require('../config/upload');
const { writeBatchPdf } = require('../utils/batchPdf');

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

      return tx.paymentBatch.update({
        where: { id },
        data: { [filenameField]: fileName },
        select: { id: true, chequePdf: true, recuPdf: true }
      });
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
        sousCompteur: {
          compteur: {
            loue: false
          }
        }
      },
      include: {
        sousCompteur: {
          include: {
            compteur: true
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

      const facturesGroupes = factures.reduce((acc, facture) => {
        const key = facture.numeroFacture;
        if (!acc[key]) {
          acc[key] = {
            ...facture,
            montant: facture.montant,
            typeCompteur: [facture.sousCompteur.typeCompteur],
            numeroCompteur: [facture.sousCompteur.numeroCompteur],
            mois: facture.mois,
            annee: facture.annee,
            compteurId: facture.sousCompteur.compteurId,
            compteur: facture.sousCompteur.compteur
          };
        } else {
          acc[key].montant += facture.montant;
          acc[key].typeCompteur.push(facture.sousCompteur.typeCompteur);
          acc[key].numeroCompteur.push(facture.sousCompteur.numeroCompteur);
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
            compteurQuartier: factureGroupe.compteur.quartier,
            compteurLocalisation: factureGroupe.compteur.localisation,
            compteurCodeImmeuble: factureGroupe.compteur.codeImmeuble,
            compteurCodeLocal: factureGroupe.compteur.codeLocal,
            compteurNomPropriete: factureGroupe.compteur.nomPropriete,
            compteurTypeBien: factureGroupe.compteur.typeBien,
            compteurProvince: factureGroupe.compteur.province,
            compteurAdresse: factureGroupe.compteur.adresse,
            compteurRg: factureGroupe.compteur.rg,
            compteurId: factureGroupe.compteurId,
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
            compteur: true
          }
        },
      }
    });

    if (!batch) return res.status(404).json({ message: 'Batch non trouvé' });

    const paymentsWithFloat = batch.payments.map(p => ({
      ...p,
      compteur: p.compteur || {
        quartier: p.compteurQuartier,
        localisation: p.compteurLocalisation,
        codeImmeuble: p.compteurCodeImmeuble,
        codeLocal: p.compteurCodeLocal,
        nomPropriete: p.compteurNomPropriete,
        typeBien: p.compteurTypeBien,
        province: p.compteurProvince,
        adresse: p.compteurAdresse,
        rg: p.compteurRg
      },
      typeCompteur: p.typeCompteur.split(' / '),
      numeroCompteur: p.numeroCompteur.split(' / '),
      montant: parseFloat(p.montant)
    }));

    res.json({ ...batch, payments: paymentsWithFloat, total: parseFloat(batch.total) });
  } catch (err) {
    console.error('Erreur récupération batch:', err);
    res.status(500).json({ message: 'Erreur récupération batch' });
  }
});

router.delete('/:id', authenticate, requireRole(['ADMIN']), async (req, res) => {
  try {
    const id = Number(req.params.id);

    await prisma.$transaction(async (tx) => {
      const payments = await tx.payment.findMany({
        where: { batchId: id },
        select: {
          id: true,
          numeroFacture: true,
          montant: true,
          numeroCompteur: true,
          typeCompteur: true,
          compteurId: true
        }
      });

      for (const payment of payments) {
        await tx.sousCompteur.findFirst({
          where: {
            numeroCompteur: payment.numeroCompteur,
            typeCompteur: payment.typeCompteur,
            compteurId: payment.compteurId
          }
        });
      }

      await tx.payment.deleteMany({ where: { batchId: id } });
      await tx.paymentBatch.delete({ where: { id } });
    });

    res.json({ message: 'Historique supprimé et données restaurées' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur suppression batch', detail: err.message });
  }
});

module.exports = router;
