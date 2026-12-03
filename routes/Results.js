const express = require("express");

const auth = require("../middleware/auth");
const {
    getResults,
    getResultById,
    getResultComparison,
    createSpeakingResult
} = require("../controllers/resultController");

const router = express.Router();

const denyMockResults = (req, res, next) => {
    if (req.user?.role === "mock_user") {
        return res.status(403).json({ message: "Mock exam results are available after Speaking and Writing grading are complete." });
    }
    return next();
};

router.get("/", auth, denyMockResults, getResults);
router.get("/compare/:id", auth, denyMockResults, getResultComparison);
router.get("/:id", auth, denyMockResults, getResultById);
router.post("/speaking", auth, denyMockResults, createSpeakingResult);

module.exports = router;
