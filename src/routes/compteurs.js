const express = require('express');
const prisma = require('../prismaClient');
const { authenticate, requireRole } = require('../middleware/auth');
const { writeAuditLog } = require('../utils/auditLog');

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
    const compteur = await prisma.$transaction(async (tx) => {
      const created = await tx.compteur.create({
        data: {
          numeroCompteur,
          typeCompteur: typeCompteur || 'eau',
          proprieteId
        },
        include: { propriete: true }
      });
      await writeAuditLog(tx, req, {
        action: 'CREATE',
        entity: 'COMPTEUR',
        entityId: created.id,
        summary: `Ajout du compteur ${created.numeroCompteur}`,
        after: {
          numeroCompteur: created.numeroCompteur,
          typeCompteur: created.typeCompteur,
          propriete: created.propriete.nomPropriete,
          proprieteId: created.proprieteId,
          rgPropriete: created.propriete.rg
        }
      });
      return created;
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
    const compteur = await prisma.$transaction(async (tx) => {
      const before = await tx.compteur.findUnique({
        where: { id },
        include: { propriete: true }
      });
      if (!before) {
        const error = new Error('Compteur non trouvé');
        error.status = 404;
        throw error;
      }
      const updated = await tx.compteur.update({
        where: { id },
        data: {
          numeroCompteur: numeroCompteur ?? undefined,
          typeCompteur: typeCompteur ?? undefined
        },
        include: { propriete: true }
      });
      await writeAuditLog(tx, req, {
        action: 'UPDATE',
        entity: 'COMPTEUR',
        entityId: id,
        summary: `Modification du compteur ${updated.numeroCompteur}`,
        before: {
          numeroCompteur: before.numeroCompteur,
          typeCompteur: before.typeCompteur,
          propriete: before.propriete.nomPropriete,
          proprieteId: before.proprieteId,
          rgPropriete: before.propriete.rg
        },
        after: {
          numeroCompteur: updated.numeroCompteur,
          typeCompteur: updated.typeCompteur,
          propriete: updated.propriete.nomPropriete,
          proprieteId: updated.proprieteId,
          rgPropriete: updated.propriete.rg
        }
      });
      return updated;
    });
    res.json(compteur);
  } catch (err) {
    console.error(err);
    res.status(err.status || 400).json({ message: 'Erreur mise à jour sous-compteur', detail: err.message });
  }
});

module.exports = router;
