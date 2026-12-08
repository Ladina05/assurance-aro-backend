const express = require('express');
const prisma = require('../prismaClient');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

router.post('/', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const compteurId = Number(req.body.compteurId ?? req.body.sousCompteurId);
    const { numeroFacture, montant, mois, annee } = req.body;
    const consommationKwhValue = req.body.consommationKwh;
    let consommationKwh = null;

    if (consommationKwhValue !== undefined && consommationKwhValue !== null && String(consommationKwhValue).trim() !== '') {
      consommationKwh = Number(consommationKwhValue);
      if (!Number.isFinite(consommationKwh) || consommationKwh < 0) {
        return res.status(400).json({ message: 'La consommation doit être un nombre positif ou nul' });
      }
    }

    console.log('Données reçues:', { compteurId, numeroFacture, montant, consommationKwh, mois, annee });

    const nouvelleFacture = await prisma.facture.create({
      data: {
        compteurId,
        numeroFacture,
        montant: parseFloat(montant),
        consommationKwh,
        mois: parseInt(mois),
        annee: parseInt(annee)
      },
      include: {
        compteur: {
          include: {
            propriete: true
          }
        }
      }
    });

    res.status(201).json(nouvelleFacture);
  } catch (err) {
    console.error('Erreur création facture:', err);
    res.status(400).json({ message: 'Erreur création facture', detail: err.message });
  }
});

router.delete('/:id', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const id = parseInt(req.params.id);

    await prisma.$transaction(async (tx) => {
      const facture = await tx.facture.findUnique({
        where: { id },
        select: { id: true }
      });
      if (!facture) {
        const error = new Error('Facture non trouvée');
        error.status = 404;
        throw error;
      }

      await tx.facture.delete({ where: { id } });
    });

    res.json({ message: 'Facture supprimée' });
  } catch (err) {
    console.error('Erreur suppression facture:', err);
    res.status(err.status || 400).json({ message: 'Erreur suppression facture', detail: err.message });
  }
});

module.exports = router;
