const express = require('express');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
const PAGE_SIZE = 50;

router.get('/', authenticate, async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const where = {
      NOT: [
        { entity: 'PHOTO_PROFIL' },
        {
          entity: 'UTILISATEUR',
          summary: { contains: 'mot de passe', mode: 'insensitive' }
        }
      ]
    };

    if (typeof req.query.action === 'string' && req.query.action) {
      where.action = req.query.action;
    }
    if (typeof req.query.entity === 'string' && req.query.entity) {
      where.entity = req.query.entity;
    }
    if (typeof req.query.user === 'string' && req.query.user.trim()) {
      where.OR = [
        { actorName: { contains: req.query.user.trim(), mode: 'insensitive' } },
        { actorEmail: { contains: req.query.user.trim(), mode: 'insensitive' } }
      ];
    }
    if (typeof req.query.from === 'string' && req.query.from) {
      const from = new Date(req.query.from);
      if (Number.isNaN(from.getTime())) {
        return res.status(400).json({ message: 'Date de début invalide' });
      }
      where.createdAt = { ...where.createdAt, gte: from };
    }
    if (typeof req.query.to === 'string' && req.query.to) {
      const to = new Date(req.query.to);
      if (Number.isNaN(to.getTime())) {
        return res.status(400).json({ message: 'Date de fin invalide' });
      }
      to.setDate(to.getDate() + 1);
      where.createdAt = { ...where.createdAt, lt: to };
    }

    const [items, total] = await prisma.$transaction([
      prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE
      }),
      prisma.auditLog.count({ where })
    ]);

    const counterIdsNeedingProperty = [...new Set(items
      .filter((item) => item.entity === 'COMPTEUR' && !item.after?.rgPropriete && !item.before?.rgPropriete)
      .map((item) => item.entityId)
      .filter((id) => id !== null)
      .map(Number)
      .filter(Number.isSafeInteger))];
    const counters = counterIdsNeedingProperty.length > 0
      ? await prisma.compteur.findMany({
        where: { id: { in: counterIdsNeedingProperty } },
        select: {
          id: true,
          propriete: { select: { rg: true } }
        }
      })
      : [];
    const propertyRgByCounterId = new Map(
      counters.map((counter) => [counter.id, counter.propriete.rg])
    );
    const counterLogsNeedingProperty = items.filter((item) =>
      item.entity === 'COMPTEUR' && !item.after?.rgPropriete && !item.before?.rgPropriete
    );
    const propertyIds = [...new Set(counterLogsNeedingProperty
      .map((item) => item.after?.proprieteId ?? item.before?.proprieteId)
      .filter((id) => id !== null && id !== undefined)
      .map(Number)
      .filter(Number.isSafeInteger))];
    const propertyNames = [...new Set(counterLogsNeedingProperty
      .map((item) => item.after?.propriete || item.before?.propriete)
      .filter((name) => typeof name === 'string' && name.trim()))];
    const properties = propertyIds.length > 0 || propertyNames.length > 0
      ? await prisma.propriete.findMany({
        where: {
          OR: [
            ...(propertyIds.length > 0 ? [{ id: { in: propertyIds } }] : []),
            ...(propertyNames.length > 0 ? [{ nomPropriete: { in: propertyNames } }] : [])
          ]
        },
        select: { id: true, nomPropriete: true, rg: true }
      })
      : [];
    const propertyRgById = new Map(properties.map((property) => [property.id, property.rg]));
    const propertyRgsByName = new Map();
    for (const property of properties) {
      const propertyRgs = propertyRgsByName.get(property.nomPropriete) || new Set();
      propertyRgs.add(property.rg);
      propertyRgsByName.set(property.nomPropriete, propertyRgs);
    }
    const propertyRgByName = new Map(
      [...propertyRgsByName]
        .filter(([, propertyRgs]) => propertyRgs.size === 1)
        .map(([name, propertyRgs]) => [name, propertyRgs.values().next().value])
    );

    res.json({
      items: items.map((item) => ({
        ...item,
        ...(item.entity === 'COMPTEUR'
          ? {
            relatedProprieteRG: item.after?.rgPropriete
              || item.before?.rgPropriete
              || propertyRgByCounterId.get(Number(item.entityId))
              || propertyRgById.get(Number(item.after?.proprieteId ?? item.before?.proprieteId))
              || propertyRgByName.get(item.after?.propriete || item.before?.propriete)
              || null
          }
          : {})
      })),
      page,
      pageSize: PAGE_SIZE,
      total,
      totalPages: Math.ceil(total / PAGE_SIZE)
    });
  } catch (err) {
    console.error('Erreur récupération du journal d’audit:', err);
    res.status(500).json({ message: 'Erreur récupération du journal d’audit' });
  }
});

module.exports = router;
