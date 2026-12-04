const multer = require('multer');
const path = require('path');

const MAX_PDF_SIZE_BYTES = 10 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_SIZE_BYTES },
  fileFilter: (req, file, callback) => {
    if (path.extname(file.originalname).toLowerCase() !== '.pdf') {
      const error = new Error('Seuls les fichiers PDF sont autorisés');
      error.code = 'INVALID_FILE_TYPE';
      return callback(error);
    }

    callback(null, true);
  }
});

function uploadPdf(fieldName) {
  return (req, res, next) => {
    upload.single(fieldName)(req, res, (error) => {
      if (!error) return next();

      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ message: 'Le fichier PDF ne peut pas dépasser 10 Mo' });
      }

      return res.status(400).json({ message: error.message || 'Fichier PDF invalide' });
    });
  };
}

module.exports = { uploadPdf };
