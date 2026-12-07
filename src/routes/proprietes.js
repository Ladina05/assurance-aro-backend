const express = require('express');
const prisma = require('../prismaClient');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/', authenticate, async (req, res) => {
  try {
    const loueParam = req.query.loue;
    const where = {};
    if (loueParam === 'true') where.loue = true;
    if (loueParam === 'false') where.loue = false;

    const proprietes = await prisma.propriete.findMany({
      where,
      include: {
        compteurs: {
          include: {
            factures: {
              where: {
                payee: false
              }
            }
          }
        }
      },
      orderBy: { id: 'asc' }
    });
    res.json(proprietes);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

router.post('/', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const { quartier, localisation, loue, codeImmeuble, codeLocal, nomPropriete, rg, typeBien, province, adresse, compteurs } = req.body;

    const newPropriete = await prisma.propriete.create({
      data: {
        quartier,
        localisation,
        loue: !!loue,
        codeImmeuble,
        codeLocal,
        nomPropriete,
        rg,
        typeBien,
        province,
        adresse,
        compteurs: compteurs && compteurs.length > 0 ? {
          create: compteurs.map(compteur => ({
            numeroCompteur: compteur.numeroCompteur,
            typeCompteur: compteur.typeCompteur || 'eau'
          }))
        } : undefined
      },
      include: { compteurs: true }
    });
    res.status(201).json(newPropriete);
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: 'Erreur création compteur', detail: err.message });
  }
});

router.put('/:id', authenticate, requireRole(['ADMIN', 'INSERTEUR']), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const data = req.body;

    const updated = await prisma.$transaction(async (tx) => {
      await tx.propriete.update({
        where: { id },
        data: {
          quartier: data.quartier,
          localisation: data.localisation,
          loue: data.loue ?? undefined,
          codeImmeuble: data.codeImmeuble,
          codeLocal: data.codeLocal,
          nomPropriete: data.nomPropriete,
          rg: data.rg,
          typeBien: data.typeBien,
          province: data.province,
          adresse: data.adresse
        }
      });

      if (Array.isArray(data.compteurs)) {
        const compteursExistants = await tx.compteur.findMany({
          where: { proprieteId: id },
          include: { factures: true }
        });

        const nouveauxNumeros = data.compteurs.map(compteur => compteur.numeroCompteur);
        const compteursASupprimer = compteursExistants.filter(compteur =>
          !nouveauxNumeros.includes(compteur.numeroCompteur)
        );

        for (const compteur of compteursASupprimer) {
          if (compteur.factures && compteur.factures.length > 0) {
            await tx.facture.deleteMany({
              where: { compteurId: compteur.id }
            });
          }
        }

        await tx.compteur.deleteMany({
          where: {
            id: { in: compteursASupprimer.map(compteur => compteur.id) }
          }
        });

        for (const compteurData of data.compteurs) {
          const compteurExistant = compteursExistants.find(
            compteur => compteur.numeroCompteur === compteurData.numeroCompteur
          );

          if (compteurExistant) {
            await tx.compteur.update({
              where: { id: compteurExistant.id },
              data: {
                typeCompteur: compteurData.typeCompteur || 'eau'
              }
            });
          } else {
            await tx.compteur.create({
              data: {
                numeroCompteur: compteurData.numeroCompteur,
                typeCompteur: compteurData.typeCompteur || 'eau',
                proprieteId: id
              }
            });
          }
        }
      }

      return tx.propriete.findUnique({
        where: { id },
        include: {
          compteurs: {
            include: {
              factures: true
            }
          }
        }
      });
    });

    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(400).json({
      message: 'Erreur mise à jour compteur',
      detail: err.message
    });
  }
});

router.delete('/:id', authenticate, requireRole(['ADMIN']), async (req, res) => {
  try {
    const id = Number(req.params.id);

    await prisma.$transaction(async (tx) => {
      const propriete = await tx.propriete.findUnique({
        where: { id },
        select: { id: true }
      });
      if (!propriete) {
        const error = new Error('Compteur non trouvé');
        error.status = 404;
        throw error;
      }

      const compteurs = await tx.compteur.findMany({
        where: { proprieteId: id },
        select: { id: true }
      });
      const compteurIds = compteurs.map(({ id: compteurId }) => compteurId);

      if (compteurIds.length > 0) {
        await tx.facture.deleteMany({
          where: { compteurId: { in: compteurIds } }
        });
        await tx.compteur.deleteMany({
          where: { id: { in: compteurIds } }
        });
      }

      // ON DELETE SET NULL preserves payment rows and their property snapshots.
      await tx.propriete.delete({ where: { id } });
    });

    res.json({ message: 'Supprimé' });
  } catch (err) {
    console.error(err);
    res.status(err.status || 400).json({ message: 'Erreur suppression', detail: err.message });
  }
});

module.exports = router;
