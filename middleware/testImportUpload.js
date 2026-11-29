const multer = require("multer");

const {
    MAX_FILE_SIZE,
    TestImportError,
    getMimeType,
    normalizeMimeType
} = require("../services/testImportService");

const allowedExtensions = new Set([
    "docx",
    "pdf",
    "png",
    "jpg",
    "jpeg",
    "html",
    "htm",
    "txt",
    "md"
]);
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: 1 },
    fileFilter: (_req, file, callback) => {
        const extension = String(file.originalname || "")
            .split(".")
            .pop()
            .toLowerCase();
        if (!allowedExtensions.has(extension)) {
            return callback(
                new TestImportError(
                    "Unsupported file type. Upload a .docx, .pdf, .png, .jpg, .jpeg, .html, .htm, .txt, or .md file.",
                    400
                )
            );
        }
        const mimeType = getMimeType(extension);
        if (
            mimeType.startsWith("text/") &&
            normalizeMimeType(file.mimetype) !== mimeType
        ) {
            return callback(
                new TestImportError(
                    `MIME type does not match the .${extension} extension. Expected ${mimeType}.`,
                    400
                )
            );
        }
        return callback(null, true);
    }
});

const requestCounts = new Map();
const dailyRequestCounts = new Map();
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60 * 1000;

const getDailyLimit = () => {
    const configuredLimit = process.env.AI_IMPORT_DAILY_LIMIT_PER_USER;
    if (configuredLimit === undefined || configuredLimit.trim() === "") {
        return 30;
    }

    const limit = Number(configuredLimit);
    return Number.isInteger(limit) && limit >= 0 ? limit : 30;
};

const rateLimitTestImport = (req, res, next) => {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    for (const [userId, record] of requestCounts) {
        if (record.resetAt <= now) {
            requestCounts.delete(userId);
        }
    }
    for (const [userId, record] of dailyRequestCounts) {
        if (record.date !== today) {
            dailyRequestCounts.delete(userId);
        }
    }

    const userId = String(req.user?.id || "");
    if (!userId) {
        return res.status(401).json({ message: "Authentication required." });
    }

    let record = requestCounts.get(userId);
    if (!record || record.resetAt <= now) {
        record = { count: 0, resetAt: now + RATE_WINDOW_MS };
        requestCounts.set(userId, record);
    }

    record.count += 1;
    const remaining = Math.max(0, RATE_LIMIT - record.count);
    res.set("RateLimit-Limit", String(RATE_LIMIT));
    res.set("RateLimit-Remaining", String(remaining));
    res.set(
        "RateLimit-Reset",
        String(Math.ceil((record.resetAt - now) / 1000))
    );

    if (record.count > RATE_LIMIT) {
        res.set(
            "Retry-After",
            String(Math.ceil((record.resetAt - now) / 1000))
        );
        return res.status(429).json({
            message: "Import limit reached. Try again in about one minute."
        });
    }

    const dailyLimit = getDailyLimit();
    if (dailyLimit > 0) {
        const dailyRecord = dailyRequestCounts.get(userId);
        if (dailyRecord && dailyRecord.count >= dailyLimit) {
            return res.status(429).json({
                message: `Daily AI import quota reached (${dailyLimit} per user). Try again tomorrow.`
            });
        }
        dailyRequestCounts.set(userId, {
            date: today,
            count: (dailyRecord?.count || 0) + 1
        });
    }

    return next();
};

const uploadTestFile = (req, res, next) => {
    upload.single("file")(req, res, (error) => {
        if (!error) return next();

        if (error instanceof multer.MulterError) {
            const statusCode =
                error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
            const message =
                error.code === "LIMIT_FILE_SIZE"
                    ? "The uploaded file exceeds the 15 MB limit."
                    : "Upload exactly one file using the 'file' field.";
            return res.status(statusCode).json({ message });
        }

        if (error instanceof TestImportError) {
            return res.status(error.statusCode).json({ message: error.message });
        }

        return res.status(400).json({ message: "The uploaded file is invalid." });
    });
};

module.exports = { rateLimitTestImport, uploadTestFile };
