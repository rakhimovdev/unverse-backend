const express = require("express");
const auth = require("../middleware/auth");
const requireRoles = require("../middleware/requireRoles");
const { uploadTestFile } = require("../middleware/testImportUpload");
const {
    prepareTestFile,
    TestImportError
} = require("../services/testImportService");

const ALLOWED_TEXT_EXTENSIONS = new Set(["docx", "pdf", "txt"]);

const createTestImportTextRouter = ({
    authenticate = auth,
    roleMiddleware = requireRoles,
    upload = uploadTestFile,
    prepareFile = prepareTestFile
} = {}) => {
    const router = express.Router();

    router.post(
        "/",
        authenticate,
        roleMiddleware("teacher", "admin"),
        upload,
        async (req, res) => {
            const extension = String(req.file?.originalname || "")
                .split(".")
                .pop()
                .toLowerCase();
            if (!ALLOWED_TEXT_EXTENSIONS.has(extension)) {
                return res.status(400).json({
                    message: "Only .docx, .pdf, and .txt files can be used for text extraction."
                });
            }
            try {
                const extracted = await prepareFile(req.file);
                return res.json({
                    text: extracted.text,
                    warnings: Array.isArray(extracted.warnings) ? extracted.warnings : []
                });
            } catch (error) {
                const status = error instanceof TestImportError ? error.statusCode : 422;
                const message = error instanceof TestImportError
                    ? error.message
                    : "The document text could not be extracted.";
                return res.status(status).json({ message });
            }
        }
    );

    return router;
};

module.exports = createTestImportTextRouter;
