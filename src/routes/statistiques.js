const express = require('express');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const prisma = require('../prismaClient');
const { authenticate } = require('../middleware/auth');
const { formatMontantFR } = require('../utils/format');

const router = express.Router();

async function getEvolutionData(rg, annee) {
  const [paiements, proprieteActuelle] = await Promise.all([
    prisma.payment.findMany({
      where: {
        annee: parseInt(annee),
        proprieteRg: rg.toString()
      }
    }),
    prisma.propriete.findFirst({
      where: { rg: rg.toString() }
    })
  ]);
  if (paiements.length === 0 && !proprieteActuelle) return null;
  const propriete = proprieteActuelle || {
    rg: paiements[0]?.proprieteRg,
    quartier: paiements[0]?.proprieteQuartier,
    localisation: paiements[0]?.proprieteLocalisation,
    nomPropriete: paiements[0]?.proprieteNom,
    adresse: null
  };

  const statistiquesMois = {};
  for (let mois = 1; mois <= 12; mois++) {
    statistiquesMois[mois] = {
      mois: mois,
      nomMois: new Date(parseInt(annee), mois - 1, 1).toLocaleString('fr-FR', { month: 'long' }),
      montant: 0
    };
  }

  paiements.forEach(paiement => {
    const mois = paiement.mois;
    if (mois >= 1 && mois <= 12) {
      statistiquesMois[mois].montant += parseFloat(paiement.montant || 0);
    }
  });

  const resultat = Object.values(statistiquesMois).map(item => ({
    mois: item.mois,
    nomMois: item.nomMois.charAt(0).toUpperCase() + item.nomMois.slice(1),
    montant: parseFloat(item.montant.toFixed(2))
  }));

  const totalAnnuel = parseFloat(resultat.reduce((sum, item) => sum + item.montant, 0).toFixed(2));

  return { propriete, resultat, totalAnnuel };
}

function getYearQuery(req) {
  const annee = Number(req.query.annee);
  return Number.isInteger(annee) && annee >= 1900 && annee <= 9999 ? annee : null;
}

function getConsumptionUnit(typeCompteur) {
  return String(typeCompteur || '').toLowerCase().includes('eau') ? 'm³' : 'kWh';
}

function formatConsumption(value, unit) {
  if (value == null) return '-';
  if (typeof value !== 'number') return String(value);
  return `${Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} ${unit}`;
}

function getMonthlyEvolution(paiements, annee) {
  const statistiquesMois = Array.from({ length: 12 }, (_, index) => {
    const nomMois = new Date(annee, index, 1).toLocaleString('fr-FR', { month: 'long' });
    return {
      mois: index + 1,
      nomMois: nomMois.charAt(0).toUpperCase() + nomMois.slice(1),
      montant: 0,
      consommationKwh: null
    };
  });

  for (const paiement of paiements) {
    if (paiement.mois >= 1 && paiement.mois <= 12) {
      const statistiqueMois = statistiquesMois[paiement.mois - 1];
      statistiqueMois.montant += Number(paiement.montant || 0);
      if (paiement.consommationKwh != null) {
        statistiqueMois.consommationKwh =
          (statistiqueMois.consommationKwh ?? 0) + Number(paiement.consommationKwh);
      }
    }
  }

  const resultat = statistiquesMois.map((item) => ({
    ...item,
    montant: Number(item.montant.toFixed(2)),
    consommationKwh: item.consommationKwh == null
      ? null
      : Number(item.consommationKwh.toFixed(2))
  }));
  const totalAnnuel = Number(resultat.reduce((sum, item) => sum + item.montant, 0).toFixed(2));

  return { resultat, totalAnnuel };
}

async function getCounterEvolutionData(compteurId, annee) {
  const [compteur, paiements] = await Promise.all([
    prisma.paymentCounterSnapshot.findFirst({
      where: { compteurId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
    }),
    prisma.paymentCounterSnapshot.findMany({
      where: { compteurId, annee },
      orderBy: [{ mois: 'asc' }, { numeroFacture: 'asc' }, { id: 'asc' }],
      select: { id: true, mois: true, numeroFacture: true, montant: true, consommationKwh: true }
    })
  ]);
  if (!compteur) return null;
  const propriete = await prisma.propriete.findUnique({
    where: { id: compteur.proprieteId },
    select: { adresse: true }
  });

  const { resultat, totalAnnuel } = getMonthlyEvolution(paiements, annee);
  const lignes = resultat.flatMap((statistique) => {
    const facturesDuMois = paiements.filter((paiement) => paiement.mois === statistique.mois);
    if (facturesDuMois.length === 0) {
      return [{
        id: `mois-${statistique.mois}`,
        mois: statistique.mois,
        nomMois: statistique.nomMois,
        numeroFacture: '-',
        consommationKwh: null,
        montant: 0
      }];
    }

    return facturesDuMois.map((paiement) => ({
      id: paiement.id,
      mois: statistique.mois,
      nomMois: statistique.nomMois,
      numeroFacture: paiement.numeroFacture,
      consommationKwh: paiement.consommationKwh,
      montant: Number(paiement.montant || 0)
    }));
  });

  return {
    compteur: {
      id: compteur.compteurId,
      numeroCompteur: compteur.numeroCompteur,
      typeCompteur: compteur.typeCompteur,
      rg: compteur.proprieteRg,
      nomPropriete: compteur.proprieteNom,
      quartier: compteur.quartier,
      localisation: compteur.localisation,
      adresse: propriete?.adresse ?? null
    },
    annee,
    statistiques: resultat,
    lignes,
    totalAnnuel
  };
}

router.get('/evolution', authenticate, async (req, res) => {
  try {
    const { rg, annee } = req.query;

    if (!rg || !annee) {
      return res.status(400).json({
        message: 'Le RG de la propriété et l\'année sont requis'
      });
    }

    const data = await getEvolutionData(rg, annee);
    if (!data) {
      return res.status(404).json({
        message: 'Propriété non trouvée avec ce RG'
      });
    }

    const { propriete, resultat, totalAnnuel } = data;

    res.json({
      propriete: {
        id: propriete.id,
        rg: propriete.rg,
        quartier: propriete.quartier,
        localisation: propriete.localisation,
        nomPropriete: propriete.nomPropriete,
        adresse: propriete.adresse ?? null
      },
      annee: parseInt(annee),
      statistiques: resultat,
      totalAnnuel
    });
  } catch (err) {
    console.error('Erreur statistiques évolution:', err);
    res.status(500).json({
      message: 'Erreur lors du calcul des statistiques',
      detail: err.message
    });
  }
});

router.get('/evolution/compteurs/options', authenticate, async (req, res) => {
  try {
    const compteurs = await prisma.paymentCounterSnapshot.findMany({
      distinct: ['compteurId'],
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        compteurId: true,
        proprieteRg: true,
        proprieteNom: true,
        quartier: true,
        localisation: true,
        numeroCompteur: true,
        typeCompteur: true
      }
    });

    res.json(compteurs);
  } catch (err) {
    console.error('Erreur récupération des compteurs payés:', err);
    res.status(500).json({
      message: 'Erreur lors de la récupération des compteurs payés',
      detail: err.message
    });
  }
});

router.get('/evolution/compteurs', authenticate, async (req, res) => {
  try {
    const compteurId = Number(req.query.compteurId);
    const annee = getYearQuery(req);
    if (!Number.isSafeInteger(compteurId) || compteurId <= 0 || !annee) {
      return res.status(400).json({ message: 'Un compteur et une année valide sont requis' });
    }

    const data = await getCounterEvolutionData(compteurId, annee);
    if (!data) {
      return res.status(404).json({ message: 'Aucun historique de paiement trouvé pour ce compteur' });
    }

    res.json(data);
  } catch (err) {
    console.error('Erreur évolution par compteur:', err);
    res.status(500).json({
      message: 'Erreur lors du calcul de l’évolution par compteur',
      detail: err.message
    });
  }
});

router.get('/general', authenticate, async (req, res) => {
  try {
    const { annee } = req.query;
    const anneeCourante = annee ? parseInt(annee) : new Date().getFullYear();

    const paiements = await prisma.payment.findMany({
      where: {
        annee: anneeCourante
      }
    });

    const statistiquesMois = {};

    for (let mois = 1; mois <= 12; mois++) {
      statistiquesMois[mois] = {
        mois: mois,
        nomMois: new Date(anneeCourante, mois - 1, 1).toLocaleString('fr-FR', { month: 'long' }),
        montant: 0,
        nombreFactures: 0
      };
    }

    paiements.forEach(paiement => {
      const mois = paiement.mois;
      if (mois >= 1 && mois <= 12) {
        statistiquesMois[mois].montant += parseFloat(paiement.montant || 0);
        statistiquesMois[mois].nombreFactures += 1;
      }
    });

    const resultat = Object.values(statistiquesMois).map(item => ({
      mois: item.mois,
      nomMois: item.nomMois.charAt(0).toUpperCase() + item.nomMois.slice(1),
      montant: parseFloat(item.montant.toFixed(2)),
      nombrePaiements: item.nombreFactures
    }));

    const totalAnnuel = parseFloat(resultat.reduce((sum, item) => sum + item.montant, 0).toFixed(2));
    const totalPaiements = resultat.reduce((sum, item) => sum + item.nombrePaiements, 0);

    res.json({
      annee: anneeCourante,
      statistiques: resultat,
      totalAnnuel: totalAnnuel,
      totalPaiements: totalPaiements,
      moyenneMensuelle: parseFloat((totalAnnuel / 12).toFixed(2))
    });
  } catch (err) {
    console.error('Erreur statistiques générales:', err);
    res.status(500).json({
      message: 'Erreur lors du calcul des statistiques générales',
      detail: err.message
    });
  }
});

router.get('/evolution/export-excel', authenticate, async (req, res) => {
  try {
    const { rg, annee } = req.query;

    if (!rg || !annee) {
      return res.status(400).json({
        message: 'Le RG de la propriété et l\'année sont requis'
      });
    }

    const data = await getEvolutionData(rg, annee);
    if (!data) {
      return res.status(404).json({
        message: 'Propriété non trouvée avec ce RG'
      });
    }

    const { propriete, resultat, totalAnnuel } = data;

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Évolution des paiements');

    const titre = `Évolution des paiements - ${propriete.quartier} - ${propriete.nomPropriete} - RG: ${propriete.rg} - Année: ${annee}`;

    worksheet.mergeCells('A1:B1');
    worksheet.getCell('A1').value = titre;
    worksheet.getCell('A1').font = { bold: true, size: 14 };
    worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

    worksheet.addRow(['Mois', 'Montant (Ar)']);

    const headerRow = worksheet.getRow(2);
    headerRow.font = { bold: true };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE8F5E8' }
    };

    resultat.forEach(stat => {
      worksheet.addRow([stat.nomMois, stat.montant]);
    });

    worksheet.addRow(['TOTAL ANNÉE', totalAnnuel]);
    const totalRow = worksheet.getRow(resultat.length + 3);
    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD4EDDA' }
    };

    worksheet.columns = [
      { width: 20 },
      { width: 25 }
    ];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=evolution_paiements_${propriete.rg}_${annee}.xlsx`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Erreur export Excel:', err);
    res.status(500).json({
      message: 'Erreur lors de l\'export Excel',
      detail: err.message
    });
  }
});

router.get('/evolution/export-pdf', authenticate, async (req, res) => {
  try {
    const { rg, annee } = req.query;

    if (!rg || !annee) {
      return res.status(400).json({
        message: 'Le RG de la propriété et l\'année sont requis'
      });
    }

    const data = await getEvolutionData(rg, annee);
    if (!data) {
      return res.status(404).json({
        message: 'Propriété non trouvée avec ce RG'
      });
    }

    const { propriete, resultat } = data;

    const doc = new PDFDocument({ margin: 40 });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=evolution_paiements_${propriete.rg}_${annee}.pdf`);

    doc.pipe(res);

    const titre = `Évolution des paiements - Année ${annee}`;
    const sousTitre = `${propriete.quartier} - ${propriete.nomPropriete} - RG: ${propriete.rg}`;

    doc.fontSize(18).font('Helvetica-Bold').text(titre, { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(12).font('Helvetica').text(sousTitre, { align: 'center' });
    doc.moveDown(1);

    const startX = 50;
    const colWidths = [200, 150];
    const tableWidth = colWidths.reduce((a, b) => a + b, 0);
    const rowHeight = 25;
    const headerHeight = 30;

    let yPosition = doc.y;

    doc.rect(startX, yPosition, tableWidth, headerHeight).stroke();
    doc.rect(startX, yPosition + headerHeight, tableWidth, rowHeight * resultat.length).stroke();

    doc.rect(startX, yPosition, colWidths[0], headerHeight).fillAndStroke('#f8f9fa', '#000');
    doc.rect(startX + colWidths[0], yPosition, colWidths[1], headerHeight).fillAndStroke('#f8f9fa', '#000');

    doc.fontSize(10).font('Helvetica-Bold');
    doc.fillColor('#000');
    doc.text('Mois', startX + 10, yPosition + 10, { width: colWidths[0] - 20, align: 'left' });
    doc.text('Montant (Ar)', startX + colWidths[0] + 10, yPosition + 10, { width: colWidths[1] - 20, align: 'right' });

    yPosition += headerHeight;

    doc.fontSize(10).font('Helvetica');

    resultat.forEach((stat) => {
      doc.moveTo(startX, yPosition).lineTo(startX + tableWidth, yPosition).stroke();
      doc.moveTo(startX + colWidths[0], yPosition).lineTo(startX + colWidths[0], yPosition + rowHeight).stroke();

      doc.text(stat.nomMois, startX + 10, yPosition + 8, {
        width: colWidths[0] - 20,
        align: 'left'
      });

      doc.text(formatMontantFR(stat.montant), startX + colWidths[0] + 10, yPosition + 8, {
        width: colWidths[1] - 20,
        align: 'right'
      });

      yPosition += rowHeight;
    });

    doc.moveTo(startX, yPosition).lineTo(startX + tableWidth, yPosition).stroke();

    doc.end();
  } catch (err) {
    console.error('Erreur export PDF:', err);
    res.status(500).json({
      message: 'Erreur lors de l\'export PDF',
      detail: err.message
    });
  }
});

router.get('/evolution/compteurs/export-excel', authenticate, async (req, res) => {
  try {
    const compteurId = Number(req.query.compteurId);
    const annee = getYearQuery(req);
    if (!Number.isSafeInteger(compteurId) || compteurId <= 0 || !annee) {
      return res.status(400).json({ message: 'Un compteur et une année valide sont requis' });
    }

    const data = await getCounterEvolutionData(compteurId, annee);
    if (!data) {
      return res.status(404).json({ message: 'Aucun historique de paiement trouvé pour ce compteur' });
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Évolution par compteur');
    const titre = `Évolution du compteur ${data.compteur.numeroCompteur} (${data.compteur.typeCompteur}) - RG ${data.compteur.rg} - Année ${annee}`;

    worksheet.mergeCells('A1:D1');
    worksheet.getCell('A1').value = titre;
    worksheet.getCell('A1').font = { bold: true, size: 14 };
    worksheet.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    const consommationUnit = getConsumptionUnit(data.compteur.typeCompteur);
    worksheet.addRow(['Mois', 'N° Facture', `Consommation (${consommationUnit})`, 'Montant (Ar)']);
    worksheet.getRow(2).font = { bold: true };

    data.lignes.forEach((ligne) => {
      worksheet.addRow([ligne.nomMois, ligne.numeroFacture, ligne.consommationKwh, ligne.montant]);
    });
    worksheet.addRow(['TOTAL ANNÉE', '', '', data.totalAnnuel]);
    worksheet.getRow(data.lignes.length + 3).font = { bold: true };
    worksheet.columns = [{ width: 18 }, { width: 24 }, { width: 24 }, { width: 25 }];

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=evolution_compteur_${compteurId}_${annee}.xlsx`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Erreur export Excel évolution par compteur:', err);
    res.status(500).json({
      message: 'Erreur lors de l’export Excel par compteur',
      detail: err.message
    });
  }
});

router.get('/evolution/compteurs/export-pdf', authenticate, async (req, res) => {
  try {
    const compteurId = Number(req.query.compteurId);
    const annee = getYearQuery(req);
    if (!Number.isSafeInteger(compteurId) || compteurId <= 0 || !annee) {
      return res.status(400).json({ message: 'Un compteur et une année valide sont requis' });
    }

    const data = await getCounterEvolutionData(compteurId, annee);
    if (!data) {
      return res.status(404).json({ message: 'Aucun historique de paiement trouvé pour ce compteur' });
    }

    const doc = new PDFDocument({ margin: 40 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=evolution_compteur_${compteurId}_${annee}.pdf`);
    doc.pipe(res);

    doc.fontSize(18).font('Helvetica-Bold')
      .text(`Évolution des paiements - ${annee}`, { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(12).font('Helvetica').text(
      `Compteur ${data.compteur.numeroCompteur} (${data.compteur.typeCompteur}) — RG ${data.compteur.rg}`,
      { align: 'center' }
    );
    doc.moveDown(1);

    const consommationUnit = getConsumptionUnit(data.compteur.typeCompteur);
    const startX = 50;
    const columnWidths = [100, 110, 150, 130];
    const tableWidth = columnWidths.reduce((sum, width) => sum + width, 0);
    const rowHeight = 25;
    let y = doc.y;

    const drawRow = (month, invoiceNumber, consumption, amount, bold = false) => {
      doc.rect(startX, y, tableWidth, rowHeight).stroke();
      let columnX = startX;
      for (const width of columnWidths.slice(0, -1)) {
        columnX += width;
        doc.moveTo(columnX, y).lineTo(columnX, y + rowHeight).stroke();
      }
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      doc.text(month, startX + 8, y + 8, { width: columnWidths[0] - 16 });
      doc.text(invoiceNumber, startX + columnWidths[0] + 8, y + 8, {
        width: columnWidths[1] - 16
      });
      doc.text(formatConsumption(consumption, consommationUnit), startX + columnWidths[0] + columnWidths[1] + 8, y + 8, {
        width: columnWidths[2] - 16,
        align: 'right'
      });
      const formattedAmount = typeof amount === 'number' ? formatMontantFR(amount) : amount;
      doc.text(formattedAmount, startX + columnWidths[0] + columnWidths[1] + columnWidths[2] + 8, y + 8, {
        width: columnWidths[3] - 16,
        align: 'right'
      });
      y += rowHeight;
    };

    drawRow('Mois', 'N° Facture', `Consommation (${consommationUnit})`, 'Montant (Ar)', true);
    data.lignes.forEach((ligne) => {
      drawRow(ligne.nomMois, ligne.numeroFacture, ligne.consommationKwh, ligne.montant);
    });
    drawRow('TOTAL ANNÉE', '', '', data.totalAnnuel, true);
    doc.end();
  } catch (err) {
    console.error('Erreur export PDF évolution par compteur:', err);
    res.status(500).json({
      message: 'Erreur lors de l’export PDF par compteur',
      detail: err.message
    });
  }
});

module.exports = router;
