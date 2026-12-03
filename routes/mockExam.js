const express = require("express");
const auth = require("../middleware/auth");
const requireRoles = require("../middleware/requireRoles");
const {
    MockExamError,
    confirmAudio,
    getActiveSection,
    getMockResults,
    getProgress,
    saveSectionAnswers,
    saveWritingDraft,
    startSection,
    submitObjective,
    submitWriting
} = require("../services/mockExamService");

const router = express.Router();
router.use(auth, requireRoles("mock_user"));

const respondWithError = (res, error, routeName) => {
    if (error instanceof MockExamError) {
        return res.status(error.status).json({
            message: error.message,
            ...(error.status === 403 ? { status: "pending" } : {})
        });
    }
    console.error(`${routeName} error:`, error);
    return res.status(500).json({ message: "The mock exam request could not be completed." });
};

router.get("/session", async (req, res) => {
    try {
        res.json(await getProgress(req.user.id));
    } catch (error) {
        return respondWithError(res, error, "Mock exam session");
    }
});

router.post("/audio-check/confirm", async (req, res) => {
    try {
        res.json(await confirmAudio(req.user.id));
    } catch (error) {
        return respondWithError(res, error, "Mock exam audio confirmation");
    }
});

router.post("/section/:section/start", async (req, res) => {
    try {
        res.json(await startSection(req.user.id, req.params.section));
    } catch (error) {
        return respondWithError(res, error, "Mock exam section start");
    }
});

router.get("/section/:section", async (req, res) => {
    try {
        res.json(await getActiveSection(req.user.id, req.params.section));
    } catch (error) {
        return respondWithError(res, error, "Mock exam section fetch");
    }
});

router.put("/section/:section/progress", async (req, res) => {
    try {
        res.json(
            req.params.section === "writing"
                ? await saveWritingDraft(req.user.id, req.body || {})
                : await saveSectionAnswers(req.user.id, req.params.section, req.body?.answers)
        );
    } catch (error) {
        return respondWithError(res, error, "Mock exam progress save");
    }
});

router.post("/section/writing/submit", async (req, res) => {
    try {
        res.json(await submitWriting(req.user.id, req.body || {}));
    } catch (error) {
        return respondWithError(res, error, "Mock exam Writing submission");
    }
});

router.post("/section/:section/submit", async (req, res) => {
    try {
        if (req.params.section === "writing") {
            return res.status(403).json({ message: "Use the Writing submission endpoint." });
        }
        res.json(await submitObjective(req.user.id, req.params.section, req.body?.answers));
    } catch (error) {
        return respondWithError(res, error, "Mock exam objective submission");
    }
});

router.get("/results", async (req, res) => {
    try {
        res.json(await getMockResults(req.user.id));
    } catch (error) {
        return respondWithError(res, error, "Mock exam results");
    }
});

module.exports = router;
