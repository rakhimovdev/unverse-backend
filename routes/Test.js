const router = require("express").Router();
const fs = require("fs");
const Test = require("../models/Test");
const cloudinary = require("../config/cloudinary");
const { upload } = require("../middleware/upload");
const auth = require("../middleware/auth");
const requireRoles = require("../middleware/requireRoles");
const { getOptionalAuthPayload } = require("../utils/jwt");
const { sanitizeTestHtml } = require("../utils/sanitizeTestHtml");
const { validateFullReadingTest } = require("../utils/readingTestValidation");
const { sanitizeTest } = require("../services/mockExamService");

const isValidMode = m => ["full", "part"].includes(m);

const getRoleFromReq = (req) => getOptionalAuthPayload(req)?.role || null;

const protectMockAnswerKey = (test, role) =>
    role === "mock_user" ? sanitizeTest(test) : test;

const normalizeAudience = (value) => (value === "mooc" ? "mooc" : "regular");

const getAudienceFilter = (role) => {
    if (role === "admin" || role === "teacher") return {};
    if (role === "mooc") return { audience: "mooc" };
    return { audience: { $ne: "mooc" } };
};

const canAccessAudience = (role, audience) => {
    if (role === "admin" || role === "teacher") return true;
    const normalized = normalizeAudience(audience);
    if (role === "mooc") return normalized === "mooc";
    return normalized !== "mooc";
};

const PASSAGE_IMAGE_FIELDS = Array.from({ length: 3 }, (_, index) => ({
    name: `imagePassage${index}`,
    maxCount: 1
}));

const canUseCloudinary = () =>
    Boolean(
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
    );

const uploadImageToCloudinary = async (file) => {
    if (!file?.path || !canUseCloudinary()) return null;
    const result = await cloudinary.uploader.upload(file.path, {
        folder: process.env.CLOUDINARY_IMAGE_FOLDER || "ielts/reading/images"
    });
    await fs.promises.unlink(file.path).catch((error) => {
        console.warn("Reading image temp file delete failed:", error.message);
    });
    return { url: result.secure_url, publicId: result.public_id };
};

const resolveBaseUrl = (req) => {
    if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/+$/, "");
    const host = req.get("host");
    if (!host) return "";
    const forwardedProto = req.headers["x-forwarded-proto"];
    const proto = (forwardedProto || req.protocol || "http").split(",")[0].trim();
    return `${proto}://${host}`;
};

const withPassageImageUrls = (test, req) => {
    const data = typeof test?.toObject === "function" ? test.toObject() : test;
    const baseUrl = resolveBaseUrl(req);
    return {
        ...protectMockAnswerKey(data, getRoleFromReq(req)),
        passages: (data.passages || []).map((passage) => ({
            ...passage,
            imageUrl:
                passage.imageUrl ||
                (passage.imagePath ? `${baseUrl}${passage.imagePath}` : null)
        }))
    };
};

/* =====================
   POST /test/upload
===================== */
router.post(
    "/upload",
    auth,
    requireRoles("teacher", "admin"),
    upload.fields(PASSAGE_IMAGE_FIELDS),
    async (req, res) => {
        try {
            const { name, mode, audience } = req.body;
            let passages = req.body.passages;
            if (typeof passages === "string") {
                try {
                    passages = JSON.parse(passages);
                } catch (_error) {
                    return res.status(400).json({
                        error: "Passage ma'lumotlari noto'g'ri."
                    });
                }
            }
            const normalizedAudience = normalizeAudience(audience);
            const normalizedMode = isValidMode(mode) ? mode : "full";

            if (!name || !Array.isArray(passages) || passages.length !== 3) {
                return res.status(400).json({
                    error: "Test nomi va aynan 3 ta passage majburiy"
                });
            }
            if (normalizedMode === "full") {
                const validationError = validateFullReadingTest({
                    name,
                    passages: passages.map((passage) => ({
                        ...passage,
                        readingText: sanitizeTestHtml(passage?.readingText || ""),
                        testText: sanitizeTestHtml(passage?.testText || "")
                    }))
                });
                if (validationError) {
                    return res.status(422).json({ error: validationError });
                }
            }
            const hasUnsupportedDiagram = passages.some((_, index) => {
                const file = req.files?.[`imagePassage${index}`]?.[0];
                return file && !["image/png", "image/jpeg", "image/webp"].includes(file.mimetype);
            });
            if (hasUnsupportedDiagram) {
                return res.status(400).json({
                    error: "Passage diagrammasi PNG, JPEG yoki WebP bo'lishi kerak."
                });
            }

            const formattedPassages = await Promise.all(
                passages.map(async (p, i) => {
                    const imageFile = req.files?.[`imagePassage${i}`]?.[0];
                    const imageUpload = imageFile
                        ? await uploadImageToCloudinary(imageFile)
                        : null;
                    const cleanHTML = sanitizeTestHtml(p.readingText || "");

                    return {
                        passageNumber: i + 1,
                        sourcePages: Array.isArray(p.sourcePages)
                            ? p.sourcePages.filter(Number.isInteger)
                            : [],
                        readingText:
                            mode === "part" && i !== 0 ? "" : cleanHTML,
                        imagePath:
                            imageUpload || !imageFile
                                ? null
                                : `/uploads/${imageFile.filename}`,
                        imageUrl: imageUpload?.url || null,
                        imagePublicId: imageUpload?.publicId || null,
                        testText: sanitizeTestHtml(p.testText || ""),
                        questions: Array.isArray(p.questions)
                            ? p.questions.map((q) => ({
                                question: q.question || "",
                                value:
                                    q.value == null ? "" : String(q.value).trim(),
                                answer: Array.isArray(q.answer) ? q.answer : [],
                                acceptedAnswers: Array.isArray(q.acceptedAnswers)
                                    ? q.acceptedAnswers
                                    : [],
                                options: Array.isArray(q.options) ? q.options : [],
                                type: q.type || "text"
                            }))
                            : []
                    };
                })
            );

            const test = new Test({
                name: name.trim(),
                mode: normalizedMode,
                passages: formattedPassages,
                audience: normalizedAudience
            });

            await test.save();
            return res.status(201).json(withPassageImageUrls(test, req));
        } catch (err) {
            console.error("UPLOAD TEST ERROR:", err);
            return res
                .status(err.name === "ValidationError" ? 422 : 500)
                .json({ error: err.message });
        }
    }
);

/* =====================
   GET /test/last
===================== */
router.get("/last", async (req, res) => {
    try {
        const { mode } = req.query;
        const role = getRoleFromReq(req);
        const filter = { ...getAudienceFilter(role) };
        if (isValidMode(mode)) filter.mode = mode;

        const test = await Test.findOne(filter).sort({ createdAt: -1 });
        if (!test) {
            return res.status(404).json({ message: "Test topilmadi" });
        }
        return res.json(withPassageImageUrls(test, req));
    } catch (err) {
        console.error("GET /test/last error:", err);
        return res.status(500).json({ error: err.message });
    }
});

/* =====================
   GET /test/all
===================== */
router.get("/all", async (req, res) => {
    try {
        const { mode, summary, page, limit } = req.query;
        const role = getRoleFromReq(req);
        const filter = { ...getAudienceFilter(role) };
        if (isValidMode(mode)) filter.mode = mode;

        let query = Test.find(filter).sort({ createdAt: -1 });

        const wantSummary =
            summary === "1" || summary === "true" || summary === true;

        if (wantSummary) {
            query = query.select("name createdAt mode");
        }

        const limitNum = Number(limit || 0);
        const pageNum = Math.max(Number(page || 1), 1);
        if (Number.isFinite(limitNum) && limitNum > 0) {
            const skip = (pageNum - 1) * limitNum;
            query = query.skip(skip).limit(limitNum);
        }

        const tests = await query.lean();
        return res.json(tests.map((test) => protectMockAnswerKey(test, role)));
    } catch (err) {
        console.error("GET /test/all error:", err);
        return res.status(500).json({ error: err.message });
    }
});

/* =====================
   GET /test/:id
===================== */
router.get("/:id", async (req, res) => {
    try {
        const test = await Test.findById(req.params.id);
        if (!test) {
            return res.status(404).json({ message: "Test topilmadi" });
        }
        const role = getRoleFromReq(req);
        if (!canAccessAudience(role, test.audience)) {
            return res.status(403).json({ message: "Ruxsat yo'q" });
        }
        return res.json(withPassageImageUrls(test, req));
    } catch (err) {
        console.error("GET /test/:id error:", err);
        return res.status(500).json({ error: err.message });
    }
});

/* =====================
   DELETE /test/:id
===================== */
router.delete("/:id", auth, requireRoles("teacher", "admin"), async (req, res) => {
    try {
        const deleted = await Test.findByIdAndDelete(req.params.id);
        if (!deleted) {
            return res.status(404).json({ message: "Test topilmadi" });
        }
        return res.json({ message: "Test o‘chirildi" });
    } catch (err) {
        console.error("DELETE /test/:id error:", err);
        return res.status(500).json({ error: err.message });
    }
});



module.exports = router;
