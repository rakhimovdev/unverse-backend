const express = require("express");
const auth = require("../middleware/auth");
const requireRoles = require("../middleware/requireRoles");
const { rateLimitTestImport } = require("../middleware/testImportUpload");
const { TestImportError } = require("../services/testImportError");
const { createAiAnswerFillService } = require("../services/aiAnswerFillService");

const createAiAnswerFillRouter = ({
    authenticate = auth,
    roleMiddleware = requireRoles,
    rateLimiter = rateLimitTestImport,
    fillAnswers = createAiAnswerFillService(),
    logger = console
} = {}) => {
    const router = express.Router();

    router.post(
        "/",
        authenticate,
        roleMiddleware("teacher", "admin"),
        rateLimiter,
        async (req, res) => {
            const logEntry = {
                userId: req.user?.id,
                role: req.user?.role,
                provider: process.env.AI_PROVIDER || "unconfigured"
            };
            try {
                const result = await fillAnswers(req.body);
                logger.info("AI answer fill", {
                    ...logEntry,
                    status: "completed",
                    answerCount: Object.keys(result.answers || {}).length,
                    warningCount: (result.warnings || []).length
                });
                return res.json(result);
            } catch (error) {
                logger.info("AI answer fill", {
                    ...logEntry,
                    status: "failed",
                    errorType: error?.name || "Error",
                    errorCode: error?.code || null
                });
                const status = error instanceof TestImportError
                    ? error.statusCode
                    : 502;
                const message = error instanceof TestImportError
                    ? error.message
                    : "AI javoblarini tayyorlab bo'lmadi. Qayta urinib ko'ring.";
                return res.status(status).json({ message });
            }
        }
    );

    return router;
};

module.exports = createAiAnswerFillRouter;
