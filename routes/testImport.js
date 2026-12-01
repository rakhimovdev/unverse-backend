const express = require("express");
const auth = require("../middleware/auth");
const requireRoles = require("../middleware/requireRoles");
const {
    rateLimitTestImport,
    uploadTestFile
} = require("../middleware/testImportUpload");
const {
    extractTestFromFile,
    prepareTestFile,
    TestImportError
} = require("../services/testImportService");

const getFileType = (filename) =>
    String(filename || "")
        .split(".")
        .pop()
        .toLowerCase();

const getTokenUsage = (usage) => {
    if (!usage || typeof usage !== "object") return null;
    const tokens = Object.fromEntries(
        Object.entries(usage).filter(
            ([, value]) => typeof value === "number" && Number.isFinite(value)
        )
    );
    return Object.keys(tokens).length ? tokens : null;
};

const createTestImportRouter = ({
    authenticate = auth,
    roleMiddleware = requireRoles,
    rateLimiter = rateLimitTestImport,
    upload = uploadTestFile,
    prepareFile = prepareTestFile,
    extractTest = extractTestFromFile,
    logger = console
} = {}) => {
    const router = express.Router();

    router.post(
        "/",
        authenticate,
        roleMiddleware("teacher", "admin"),
        rateLimiter,
        upload,
        async (req, res) => {
            const rawModule = req.body?.module || "reading";
            const module = String(rawModule).slice(0, 40);
            const fileType = getFileType(req.file?.originalname);
            const provider = process.env.AI_PROVIDER || "unconfigured";
            let requestStarted = false;
            let usage = null;

            const logImport = (status) => {
                const entry = {
                    userId: req.user.id,
                    role: req.user.role,
                    module,
                    fileType,
                    provider,
                    status
                };
                const tokenUsage = getTokenUsage(usage);
                if (tokenUsage) entry.tokenUsage = tokenUsage;
                logger.info("AI test file import", entry);
            };

            try {
                const input = await prepareFile(req.file);
                requestStarted = true;
                const result = await extractTest(input, {
                    module: rawModule,
                    onUsage: (providerUsage) => {
                        usage = providerUsage;
                    }
                });
                logImport("completed");
                const debugEnabled =
                    String(process.env.AI_IMPORT_DEBUG || "").toLowerCase() ===
                    "true";
                if (debugEnabled && result?.diagnostics) {
                    logger.info(
                        "AI test import diagnostics",
                        result.diagnostics
                    );
                }
                if (!debugEnabled && result?.diagnostics) {
                    const publicResult = { ...result };
                    delete publicResult.diagnostics;
                    return res.json(publicResult);
                }
                return res.json(result);
            } catch (error) {
                if (requestStarted) logImport("failed");
                const statusCode =
                    error instanceof TestImportError
                        ? error.statusCode
                        : 502;
                const message =
                    error instanceof TestImportError
                        ? error.message
                        : "The AI test import failed. Please try again.";
                const debugEnabled =
                    String(process.env.AI_IMPORT_DEBUG || "").toLowerCase() ===
                    "true";
                if (debugEnabled && error?.diagnostics) {
                    logger.info(
                        "AI test import diagnostics",
                        error.diagnostics
                    );
                    return res.status(statusCode).json({
                        message,
                        diagnostics: error.diagnostics
                    });
                }
                return res.status(statusCode).json({ message });
            }
        }
    );

    return router;
};

module.exports = createTestImportRouter;
