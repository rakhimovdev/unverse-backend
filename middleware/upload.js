const path = require("path");
const fs = require("fs");
const os = require("os");
const multer = require("multer");

// Local development stages files on disk until they are uploaded to
// Cloudinary. The directory lives outside the repository so media can never be
// committed or served from the project folder.
const uploadDir =
    process.env.UPLOAD_TMP_DIR || path.join(os.tmpdir(), "bandup-uploads");

const isProduction = () => process.env.NODE_ENV === "production";

const storage = isProduction()
    ? multer.memoryStorage()
    : (fs.mkdirSync(uploadDir, { recursive: true }),
      multer.diskStorage({
          destination: function (_req, _file, cb) {
              cb(null, uploadDir);
          },
          filename: function (_req, file, cb) {
              cb(null, `${Date.now()}-${file.originalname}`);
          },
      }));

const upload = multer({
    storage,
    limits: { fileSize: 50 * 1024 * 1024 },
});

module.exports = { upload, uploadDir };
