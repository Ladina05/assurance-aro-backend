async function writeAuditLog(tx, req, entry) {
  const actor = entry.actor || req.user || {};

  return tx.auditLog.create({
    data: {
      actorUserId: Number.isInteger(actor.id) ? actor.id : null,
      actorName: actor.name || 'Utilisateur inconnu',
      actorEmail: actor.email || '',
      actorRole: actor.role || 'INCONNU',
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId == null ? null : String(entry.entityId),
      summary: entry.summary,
      ...(entry.before === undefined ? {} : { before: entry.before }),
      ...(entry.after === undefined ? {} : { after: entry.after })
    }
  });
}

module.exports = { writeAuditLog };
