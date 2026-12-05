const express = require("express");
const auth = require("../middleware/auth");
const requireRoles = require("../middleware/requireRoles");
const { rateLimitTestImport } = require("../middleware/testImportUpload");
const { TestImportError } = require("../services/testImportError");
const { createTestImportBlockService } = require("../services/testImportBlockService");

const createTestImportBlockRouter = ({
    authenticate = auth,
    roleMiddleware = requireRoles,
    rateLimiter = rateLimitTestImport,
    importBlock = createTestImportBlockService(),
    logger = console
} = {}) => {
    const router = express.Router();

    router.post(
        "/",
        authenticate,
        roleMiddleware("teacher", "admin"),
        rateLimiter,
        async (req, res) => {
            const testType = req.body?.testType;
            const partIndex = req.body?.partIndex;
            let usage = null;
            try {
                const result = await importBlock(req.body, {
                    onUsage: (providerUsage) => {
                        usage = providerUsage;
                    },
                    onAttempt: (attempt) => {
                        logger.info("AI test block import attempt", {
                            userId: req.user.id,
                            role: req.user.role,
                            testType,
                            partIndex,
                            provider: process.env.AI_PROVIDER || "unconfigured",
                            ...attempt
                        });
                    }
                });
                const tokenUsage = usage && typeof usage === "object"
                    ? Object.fromEntries(
                        Object.entries(usage).filter(
                            ([, value]) => typeof value === "number" && Number.isFinite(value)
                        )
                    )
                    : null;
                logger.info("AI test block import", {
                    userId: req.user.id,
                    role: req.user.role,
                    testType,
                    partIndex,
                    provider: process.env.AI_PROVIDER || "unconfigured",
                    status: "completed",
                    ...(tokenUsage && Object.keys(tokenUsage).length ? { tokenUsage } : {})
                });
                return res.json(result);
            } catch (error) {
                logger.info("AI test block import", {
                    userId: req.user.id,
                    role: req.user.role,
                    testType,
                    partIndex,
                    provider: process.env.AI_PROVIDER || "unconfigured",
                    status: "failed",
                    errorType: error?.name || "Error",
                    errorCode: error?.code || null
                });
                const status = error instanceof TestImportError ? error.statusCode : 502;
                const message = error instanceof TestImportError
                    ? error.message
                    : "The AI question-block import failed. Please try again.";
                return res.status(status).json({ message });
            }
        }
    );

    return router;
};

module.exports = createTestImportBlockRouter;
