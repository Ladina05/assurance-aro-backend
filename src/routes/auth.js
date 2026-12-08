const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../prismaClient');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const fs = require('fs');
const tls = require('tls');
const { writeAuditLog } = require('../utils/auditLog');
const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_key';
const PASSWORD_RESET_EXPIRY = parseInt(process.env.PASSWORD_RESET_TOKEN_EXPIRY) || 3600000;
const APPROVABLE_USER_ROLES = ['ADMIN', 'INSERTEUR', 'CLIENT'];

const emailTlsOptions = process.env.EMAIL_CA_CERT_PATH
  ? {
      ca: [
        ...tls.rootCertificates,
        fs.readFileSync(process.env.EMAIL_CA_CERT_PATH),
      ],
      rejectUnauthorized: true,
    }
  : undefined;

const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: process.env.EMAIL_PORT,
  secure: false,
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
  ...(emailTlsOptions ? { tls: emailTlsOptions } : {}),
});

async function sendEmail(mailOptions, successMessage, errorMessage, throwOnError = false) {
  if (process.env.EMAIL_ENABLED === 'false') {
    console.info('ℹ️ Envoi email désactivé (EMAIL_ENABLED=false).');
    return;
  }

  try {
    await transporter.sendMail(mailOptions);
    console.log(successMessage);
  } catch (error) {
    console.error(errorMessage, error);
    if (throwOnError) throw error;
  }
}

async function approvePendingUser(userId, role, actor) {
  return prisma.$transaction(async (tx) => {
    const pendingUser = await tx.user.findFirst({
      where: { id: userId, role: 'PENDING', isActive: false },
      select: { id: true, name: true, email: true, role: true, isActive: true }
    });
    if (!pendingUser) return null;

    const result = await tx.user.updateMany({
      where: { id: userId, role: 'PENDING', isActive: false },
      data: { role, isActive: true }
    });

    if (result.count === 0) return null;

    const updatedUser = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true, role: true, createdAt: true }
    });
    await writeAuditLog(tx, { user: actor }, {
      action: 'UPDATE',
      entity: 'UTILISATEUR',
      entityId: userId,
      summary: `Approbation du compte de ${updatedUser.name}`,
      before: { nom: pendingUser.name, email: pendingUser.email, role: pendingUser.role, actif: pendingUser.isActive },
      after: { nom: updatedUser.name, email: updatedUser.email, role: updatedUser.role, actif: true }
    });
    return updatedUser;
  });
}

// ✅ Inscription avec approbation
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(400).json({ message: 'Email déjà utilisé' });

    const hashedPassword = await bcrypt.hash(password, 10);

    // Créer l'utilisateur avec statut en attente
    const newUser = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          name,
          email,
          password: hashedPassword,
          role: 'PENDING',
          isActive: false
        },
      });
      await writeAuditLog(tx, {}, {
        actor: { id: createdUser.id, name: createdUser.name, email: createdUser.email, role: 'PENDING' },
        action: 'CREATE',
        entity: 'UTILISATEUR',
        entityId: createdUser.id,
        summary: `Inscription de ${createdUser.name}`,
        after: { nom: createdUser.name, email: createdUser.email, role: createdUser.role, actif: false }
      });
      return createdUser;
    });

    // Envoyer email à l'admin pour approbation
    await sendApprovalEmailToAdmin(newUser);

    res.status(201).json({
      message: 'Inscription réussie ! Votre compte est en attente d\'approbation par l\'administrateur.',
      user: { id: newUser.id, name: newUser.name, email: newUser.email }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Connexion (seulement pour les utilisateurs actifs)
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });

    if (!user) return res.status(404).json({ message: 'Utilisateur non trouvé' });

    // Vérifier si le compte est actif
    if (!user.isActive) {
      return res.status(401).json({
        message: 'Votre compte est en attente d\'approbation par l\'administrateur.'
      });
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(401).json({ message: 'Mot de passe incorrect' });

    const token = jwt.sign({
      userId: user.id,
      role: user.role
    }, JWT_SECRET, { expiresIn: '1d' });

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        profilePicture: user.profilePicture,
        role: user.role
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Route pour l'admin pour approuver les utilisateurs
router.post('/approve-user', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: 'Non autorisé' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);

    // Vérifier si l'utilisateur est admin
    const adminUser = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, name: true, email: true, role: true, isActive: true }
    });

    if (!adminUser || !adminUser.isActive || adminUser.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Accès refusé. Admin uniquement.' });
    }

    const { userId, role } = req.body;
    const parsedUserId = Number(userId);

    if (!Number.isInteger(parsedUserId) || parsedUserId <= 0 || !APPROVABLE_USER_ROLES.includes(role)) {
      return res.status(400).json({ message: 'Rôle invalide' });
    }

    const updatedUser = await approvePendingUser(parsedUserId, role, adminUser);
    if (!updatedUser) {
      return res.status(409).json({ message: 'Utilisateur introuvable ou déjà approuvé' });
    }

    // Envoyer un email de confirmation à l'utilisateur
    await sendApprovalConfirmationEmail(updatedUser);

    res.json({
      message: `Utilisateur approuvé avec succès en tant que ${role}`,
      user: updatedUser
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Route pour récupérer les utilisateurs en attente (admin seulement)
router.get('/pending-users', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: 'Non autorisé' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);

    // Vérifier si l'utilisateur est admin
    const adminUser = await prisma.user.findUnique({
      where: { id: decoded.userId }
    });

    if (!adminUser || adminUser.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Accès refusé. Admin uniquement.' });
    }

    const pendingUsers = await prisma.user.findMany({
      where: {
        isActive: false,
        role: 'PENDING'
      },
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true
      }
    });

    res.json(pendingUsers);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Route pour approuver via un lien signé et limité dans le temps
router.get('/approve-user', async (req, res) => {
  try {
    const { token } = req.query;
    if (typeof token !== 'string') {
      return res.status(400).send('Lien d’approbation invalide ou expiré.');
    }

    let approval;
    try {
      approval = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(400).send('Lien d’approbation invalide ou expiré.');
    }

    if (
      approval.purpose !== 'account-approval' ||
      !Number.isInteger(approval.userId) ||
      approval.userId <= 0 ||
      !APPROVABLE_USER_ROLES.includes(approval.role)
    ) {
      return res.status(400).send('Lien d’approbation invalide ou expiré.');
    }

    const updatedUser = await approvePendingUser(approval.userId, approval.role, {
      name: 'Approbateur via lien email',
      email: '',
      role: 'APPROVAL_LINK'
    });
    if (!updatedUser) {
      return res.status(409).send('Ce compte est introuvable ou a déjà été approuvé.');
    }

    // Envoyer un email de confirmation à l'utilisateur
    await sendApprovalConfirmationEmail(updatedUser);

    res.send(`
      <html>
        <head>
          <title>Utilisateur Approuvé</title>
          <style>
            body { font-family: Arial, sans-serif; text-align: center; padding: 50px; }
            .success { color: #28a745; }
            .info { background: #f8f9fa; padding: 20px; border-radius: 5px; margin: 20px 0; }
          </style>
        </head>
        <body>
          <h1 class="success">✅ Utilisateur Approuvé</h1>
          <div class="info">
            <p><strong>Nom:</strong> ${updatedUser.name}</p>
            <p><strong>Email:</strong> ${updatedUser.email}</p>
            <p><strong>Rôle:</strong> ${updatedUser.role}</p>
          </div>
          <p>L'utilisateur a été notifié par email et peut maintenant se connecter.</p>
          <a href="${process.env.FRONTEND_URL || 'http://localhost:5173'}">Retour à l'application</a>
        </body>
      </html>
    `);
  } catch (err) {
    console.error(err);
    res.status(500).send('Une erreur est survenue lors de l’approbation.');
  }
});

// ✅ Profil (protégé)
router.get('/profile', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: 'Non autorisé' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        profilePicture: true,
        isActive: true,
        createdAt: true
      },
    });

    res.json(user);
  } catch (err) {
    res.status(401).json({ message: 'Token invalide' });
  }
});

// ✅ Route pour uploader/modifier la photo de profil
router.put('/profile-picture', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: 'Non autorisé' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    const { profilePicture } = req.body;

    if (!profilePicture) {
      return res.status(400).json({ message: 'Photo de profil requise' });
    }

    const updatedUser = await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({
        where: { id: decoded.userId },
        select: { id: true, name: true, email: true, role: true, profilePicture: true }
      });
      if (!before) throw new Error('Utilisateur non trouvé');
      const updated = await tx.user.update({
        where: { id: decoded.userId },
        data: { profilePicture },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          profilePicture: true,
          isActive: true,
          createdAt: true
        },
      });
      await writeAuditLog(tx, {}, {
        actor: before,
        action: before.profilePicture ? 'UPDATE' : 'CREATE',
        entity: 'PHOTO_PROFIL',
        entityId: before.id,
        summary: `Mise à jour de la photo de profil de ${before.name}`,
        before: { presente: Boolean(before.profilePicture) },
        after: { presente: true }
      });
      return updated;
    });

    res.json({
      message: 'Photo de profil mise à jour avec succès',
      user: updatedUser
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Route pour supprimer la photo de profil
router.delete('/profile-picture', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: 'Non autorisé' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);

    const updatedUser = await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({
        where: { id: decoded.userId },
        select: { id: true, name: true, email: true, role: true, profilePicture: true }
      });
      if (!before) throw new Error('Utilisateur non trouvé');
      const updated = await tx.user.update({
        where: { id: decoded.userId },
        data: { profilePicture: null },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          profilePicture: true,
          isActive: true,
          createdAt: true
        },
      });
      if (before.profilePicture) {
        await writeAuditLog(tx, {}, {
          actor: before,
          action: 'DELETE',
          entity: 'PHOTO_PROFIL',
          entityId: before.id,
          summary: `Suppression de la photo de profil de ${before.name}`,
          before: { presente: true },
          after: { presente: false }
        });
      }
      return updated;
    });

    res.json({
      message: 'Photo de profil supprimée avec succès',
      user: updatedUser
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Changer mot de passe
router.put('/change-password', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ message: 'Non autorisé' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    const { oldPassword, newPassword } = req.body;

    if (!oldPassword || !newPassword)
      return res.status(400).json({ message: 'Champs manquants' });

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, name: true, email: true, role: true, password: true }
    });
    if (!user) return res.status(404).json({ message: 'Utilisateur non trouvé' });

    const valid = await bcrypt.compare(oldPassword, user.password);
    if (!valid) return res.status(401).json({ message: 'Ancien mot de passe incorrect' });

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { password: hashedPassword },
      });
      await writeAuditLog(tx, {}, {
        actor: user,
        action: 'UPDATE',
        entity: 'UTILISATEUR',
        entityId: user.id,
        summary: `Modification du mot de passe de ${user.name}`,
        before: { motDePasseModifie: false },
        after: { motDePasseModifie: true }
      });
    });

    res.json({ message: 'Mot de passe changé avec succès' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// Fonction pour envoyer l'email d'approbation à l'admin
async function sendApprovalEmailToAdmin(user) {
  const adminEmailConfig = process.env.ADMIN_EMAIL?.trim() || process.env.EMAIL_USER?.trim();
  if (!adminEmailConfig) {
    throw new Error('Aucun destinataire configuré pour les emails d’approbation');
  }

  const adminEmails = adminEmailConfig.split(',').map(email => email.trim());
  if (adminEmails.some(email => !email)) {
    throw new Error('ADMIN_EMAIL contient une adresse vide');
  }

  const approvalUrl = `${process.env.API_URL || 'http://localhost:5000/api'}/auth/approve-user`;
  const approvalLink = (role) => {
    const token = jwt.sign(
      { userId: user.id, role, purpose: 'account-approval' },
      JWT_SECRET,
      { expiresIn: '24h' }
    );
    return `${approvalUrl}?${new URLSearchParams({ token })}`;
  };
  const adminApprovalUrl = approvalLink('ADMIN');
  const inserteurApprovalUrl = approvalLink('INSERTEUR');
  const clientApprovalUrl = approvalLink('CLIENT');

  const mailOptions = {
    from: process.env.EMAIL_USER,
    to: adminEmails,
    subject: 'Nouvelle inscription nécessitant votre approbation - ARO IMMO',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #333;">Nouvelle inscription nécessitant votre approbation</h2>
        
        <div style="background: #f5f5f5; padding: 15px; border-radius: 5px; margin: 20px 0;">
          <p><strong>Nom:</strong> ${user.name}</p>
          <p><strong>Email:</strong> ${user.email}</p>
          <p><strong>Date d'inscription:</strong> ${new Date(user.createdAt).toLocaleDateString('fr-FR')}</p>
        </div>

        <p>Veuillez choisir le rôle pour cet utilisateur en cliquant sur l'un des liens ci-dessous :</p>
        
        <div style="margin: 20px 0;">
          <a href="${adminApprovalUrl}" 
             style="background: #e64444; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; margin-right: 10px; display: inline-block;">
            ✅ Approuver comme Admin
          </a>
          <a href="${inserteurApprovalUrl}" 
             style="background: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; margin-right: 10px; display: inline-block;">
            ✅ Approuver comme Inserteur
          </a>
          
          <a href="${clientApprovalUrl}" 
             style="background: #28a745; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block;">
            👥 Approuver comme Client
          </a>
        </div>

        <p><em>Les liens approuvent immédiatement le compte et expirent après 24 heures.</em></p>
        
        <hr style="margin: 30px 0;">
        <p style="color: #666; font-size: 12px;">
          Cet email a été envoyé automatiquement depuis votre application ARO IMMO.
        </p>
      </div>
    `
  };

  await sendEmail(
    mailOptions,
    '✅ Email d\'approbation envoyé aux administrateurs',
    '❌ Erreur lors de l\'envoi de l\'email aux destinataires:'
  );
}

// Fonction pour envoyer l'email de confirmation à l'utilisateur
async function sendApprovalConfirmationEmail(user) {
  const mailOptions = {
    from: process.env.EMAIL_USER,
    to: user.email,
    subject: 'Votre compte a été approuvé - ARO IMMO',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #28a745;">Félicitations ! Votre compte a été approuvé</h2>
        
        <p>Bonjour <strong>${user.name}</strong>,</p>
        
        <p>Votre compte ARO IMMO a été approuvé par l'administrateur.</p>
        
        <div style="background: #e8f5e8; padding: 15px; border-radius: 5px; margin: 20px 0;">
          <p><strong>Rôle attribué:</strong> ${user.role}</p>
          <p><strong>Statut:</strong> Actif</p>
        </div>

        <p>Vous pouvez maintenant vous connecter à votre compte et accéder à l'application.</p>
        
        <a href="${process.env.FRONTEND_URL || 'http://localhost:5173'}/login" 
           style="background: #007bff; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; display: inline-block; margin-top: 20px;">
          🔐 Se connecter à l'application
        </a>
      </div>
    `
  };

  await sendEmail(
    mailOptions,
    '✅ Email de confirmation envoyé à l\'utilisateur',
    '❌ Erreur lors de l\'envoi de l\'email de confirmation:'
  );
}

// ✅ Demande de réinitialisation de mot de passe - CORRECTION
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ message: 'Email requis' });
    }

    // Chercher l'utilisateur
    const user = await prisma.user.findUnique({
      where: { email }
    });

    // Ne pas révéler si l'email existe ou non pour des raisons de sécurité
    if (!user) {
      return res.json({
        message: 'Si un compte avec cet email existe, un lien de réinitialisation a été envoyé.'
      });
    }

    // Vérifier si l'utilisateur est actif
    if (!user.isActive) {
      return res.status(400).json({
        message: 'Votre compte est en attente d\'approbation. Contactez l\'administrateur.'
      });
    }

    // CORRECTION : Utiliser crypto correctement
    const resetToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(resetToken).digest('hex');

    // Date d'expiration (1 heure)
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_EXPIRY);

    // Supprimer les anciens tokens de réinitialisation
    await prisma.passwordResetToken.deleteMany({
      where: { userId: user.id }
    });

    // Créer le nouveau token
    await prisma.passwordResetToken.create({
      data: {
        token: hashedToken,
        userId: user.id,
        expiresAt: expiresAt
      }
    });

    // Envoyer l'email de réinitialisation
    await sendPasswordResetEmail(user, resetToken);

    res.json({
      message: 'Si un compte avec cet email existe, un lien de réinitialisation a été envoyé.'
    });

  } catch (err) {
    console.error('Erreur demande réinitialisation mot de passe:', err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Réinitialisation du mot de passe - CORRECTION
router.post('/reset-password', async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      return res.status(400).json({ message: 'Token et nouveau mot de passe requis' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'Le mot de passe doit contenir au moins 6 caractères' });
    }

    // CORRECTION : Hasher le token pour la comparaison
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    // Chercher le token de réinitialisation
    const resetToken = await prisma.passwordResetToken.findUnique({
      where: { token: hashedToken },
      include: { user: true }
    });

    // Vérifications
    if (!resetToken) {
      return res.status(400).json({ message: 'Token invalide ou expiré' });
    }

    if (resetToken.used) {
      return res.status(400).json({ message: 'Ce token a déjà été utilisé' });
    }

    if (new Date() > resetToken.expiresAt) {
      return res.status(400).json({ message: 'Token expiré' });
    }

    if (!resetToken.user.isActive) {
      return res.status(400).json({ message: 'Compte inactif' });
    }

    // Hasher le nouveau mot de passe
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Mettre à jour le mot de passe de l'utilisateur
    await prisma.$transaction(async (tx) => {
      // Mettre à jour le mot de passe
      await tx.user.update({
        where: { id: resetToken.userId },
        data: { password: hashedPassword }
      });
      await writeAuditLog(tx, {}, {
        actor: {
          id: resetToken.user.id,
          name: resetToken.user.name,
          email: resetToken.user.email,
          role: resetToken.user.role
        },
        action: 'UPDATE',
        entity: 'UTILISATEUR',
        entityId: resetToken.userId,
        summary: `Réinitialisation du mot de passe de ${resetToken.user.name}`,
        before: { motDePasseModifie: false },
        after: { motDePasseModifie: true }
      });

      // Marquer le token comme utilisé
      await tx.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { used: true }
      });

      // Supprimer tous les autres tokens de l'utilisateur
      await tx.passwordResetToken.deleteMany({
        where: {
          userId: resetToken.userId,
          id: { not: resetToken.id }
        }
      });
    });

    // Envoyer un email de confirmation
    await sendPasswordResetConfirmationEmail(resetToken.user);

    res.json({ message: 'Mot de passe réinitialisé avec succès' });

  } catch (err) {
    console.error('Erreur réinitialisation mot de passe:', err);
    res.status(500).json({ message: 'Erreur serveur', detail: err.message });
  }
});

// ✅ Vérification de la validité d'un token - CORRECTION
router.get('/verify-reset-token/:token', async (req, res) => {
  try {
    const { token } = req.params;

    if (!token) {
      return res.status(400).json({ message: 'Token requis' });
    }

    // CORRECTION : Hasher le token pour la comparaison
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    // Chercher le token de réinitialisation
    const resetToken = await prisma.passwordResetToken.findUnique({
      where: { token: hashedToken },
      include: { user: true }
    });

    // Vérifications
    if (!resetToken) {
      return res.status(400).json({ valid: false, message: 'Token invalide' });
    }

    if (resetToken.used) {
      return res.status(400).json({ valid: false, message: 'Token déjà utilisé' });
    }

    if (new Date() > resetToken.expiresAt) {
      return res.status(400).json({ valid: false, message: 'Token expiré' });
    }

    if (!resetToken.user.isActive) {
      return res.status(400).json({ valid: false, message: 'Compte inactif' });
    }

    res.json({
      valid: true,
      message: 'Token valide',
      email: resetToken.user.email
    });

  } catch (err) {
    console.error('Erreur vérification token:', err);
    res.status(500).json({ valid: false, message: 'Erreur serveur', detail: err.message });
  }
});

// Fonction pour envoyer l'email de réinitialisation de mot de passe
async function sendPasswordResetEmail(user, resetToken) {
  const resetUrl = `${process.env.FRONTEND_URL}/reset-password?token=${resetToken}`;

  const mailOptions = {
    from: process.env.EMAIL_USER,
    to: user.email,
    subject: 'Réinitialisation de votre mot de passe - ARO IMMO',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #333;">Réinitialisation de mot de passe</h2>
        
        <p>Bonjour <strong>${user.name}</strong>,</p>
        
        <p>Vous avez demandé la réinitialisation de votre mot de passe ARO IMMO.</p>
        
        <div style="background: #fff3cd; padding: 15px; border-radius: 5px; margin: 20px 0; border: 1px solid #ffeaa7;">
          <p style="margin: 0; color: #856404;">
            <strong>⚠️ Important:</strong> Ce lien expirera dans 1 heure.
          </p>
        </div>

        <p>Cliquez sur le bouton ci-dessous pour réinitialiser votre mot de passe :</p>
        
        <div style="text-align: center; margin: 30px 0;">
          <a href="${resetUrl}" 
             style="background: #007bff; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-size: 16px; font-weight: bold; display: inline-block;">
            🔐 Réinitialiser mon mot de passe
          </a>
        </div>

        <p style="color: #666; font-size: 14px;">
          Si vous n'avez pas demandé cette réinitialisation, veuillez ignorer cet email.
        </p>

        <div style="background: #f8f9fa; padding: 15px; border-radius: 5px; margin-top: 20px;">
          <p style="margin: 0; color: #6c757d; font-size: 12px;">
            <strong>Lien de secours:</strong> Si le bouton ne fonctionne pas, copiez-collez ce lien dans votre navigateur :<br>
            ${resetUrl}
          </p>
        </div>

        <hr style="margin: 30px 0;">
        <p style="color: #666; font-size: 12px;">
          Cet email a été envoyé automatiquement depuis l'application ARO IMMO.
        </p>
      </div>
    `
  };

  await sendEmail(
    mailOptions,
    `✅ Email de réinitialisation envoyé à ${user.email}`,
    '❌ Erreur envoi email réinitialisation:',
    true
  );
}

// Fonction pour envoyer l'email de confirmation de réinitialisation
async function sendPasswordResetConfirmationEmail(user) {
  const mailOptions = {
    from: process.env.EMAIL_USER,
    to: user.email,
    subject: 'Mot de passe modifié - ARO IMMO',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #28a745;">✅ Mot de passe modifié avec succès</h2>
        
        <p>Bonjour <strong>${user.name}</strong>,</p>
        
        <p>Votre mot de passe ARO IMMO a été réinitialisé avec succès.</p>
        
        <div style="background: #d4edda; padding: 15px; border-radius: 5px; margin: 20px 0; border: 1px solid #c3e6cb;">
          <p style="margin: 0; color: #155724;">
            <strong>🔒 Sécurité:</strong> Si vous n'êtes pas à l'origine de cette modification, 
            veuillez contacter immédiatement l'administrateur.
          </p>
        </div>

        <p>Vous pouvez maintenant vous connecter avec votre nouveau mot de passe :</p>
        
        <div style="text-align: center; margin: 30px 0;">
          <a href="${process.env.FRONTEND_URL}/login" 
             style="background: #28a745; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-size: 16px; font-weight: bold; display: inline-block;">
            🚀 Se connecter
          </a>
        </div>

        <hr style="margin: 30px 0;">
        <p style="color: #666; font-size: 12px;">
          Cet email a été envoyé automatiquement depuis l'application ARO IMMO.
        </p>
      </div>
    `
  };

  await sendEmail(
    mailOptions,
    `✅ Email de confirmation envoyé à ${user.email}`,
    '❌ Erreur envoi email confirmation:'
  );
}

module.exports = router;