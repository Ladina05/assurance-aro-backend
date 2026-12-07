const express = require('express');
const prisma = require('../prismaClient');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/', authenticate, async (req, res) => {
  try {
    const proprieteId = req.query.proprieteId ? Number(req.query.proprieteId) : undefined;
    const compteurs = await prisma.compteur.findMany({
      where: proprieteId ? { proprieteId } : undefined,
      include: { propriete: true },
      orderBy: { id: 'asc' }
    });
    res.json(compteurs);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

router.post('/', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const proprieteId = Number(req.body.proprieteId ?? req.body.compteurId);
    const { numeroCompteur, typeCompteur } = req.body;
    const compteur = await prisma.compteur.create({
      data: {
        numeroCompteur,
        typeCompteur: typeCompteur || 'eau',
        proprieteId
      },
      include: { propriete: true }
    });
    res.status(201).json(compteur);
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: 'Erreur création sous-compteur', detail: err.message });
  }
});

router.put('/:id', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { numeroCompteur, typeCompteur } = req.body;
    const compteur = await prisma.compteur.update({
      where: { id },
      data: {
        numeroCompteur: numeroCompteur ?? undefined,
        typeCompteur: typeCompteur ?? undefined
      },
      include: { propriete: true }
    });
    res.json(compteur);
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: 'Erreur mise à jour sous-compteur', detail: err.message });
  }
});

module.exports = router;
