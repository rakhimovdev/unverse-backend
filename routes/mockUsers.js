const express = require("express");
const bcrypt = require("bcrypt");
const mongoose = require("mongoose");
const auth = require("../middleware/auth");
const User = require("../models/User");
const MockExam = require("../models/MockExam");
const {
    MockExamError,
    buildAdminExamDetails,
    gradeMockExamWriting,
    setSpeakingBand
} = require("../services/mockExamService");

const router = express.Router();

router.use(auth, (req, res, next) => {
    if (req.user?.role !== "admin") {
        return res.status(403).json({ message: "Only administrators can access mock users." });
    }
    return next();
});

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const handleError = (res, error, label) => {
    if (error instanceof MockExamError) {
        return res.status(error.status).json({ message: error.message });
    }
    console.error(`${label} error:`, error);
    return res.status(500).json({ message: "The mock user request could not be completed." });
};

router.get("/", async (req, res) => {
    try {
        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
        const search = String(req.query.search || "").trim();
        const userFilter = { role: "mock_user" };
        if (search) {
            const expression = new RegExp(escapeRegex(search), "i");
            userFilter.$or = [
                { fullname: expression },
                { name: expression },
                { lastname: expression },
                { username: expression },
                { email: expression }
            ];
        }

        const users = await User.find(userFilter)
            .select("_id fullname name lastname username email createdAt")
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean();
        const ids = users.map((user) => user._id);
        const [exams, total] = await Promise.all([
            MockExam.find({ user: { $in: ids } })
                .select("user stage completedAt writing.status writing.aiStatus speakingBand")
                .lean(),
            User.countDocuments(userFilter)
        ]);
        const examByUser = new Map(exams.map((exam) => [String(exam.user), exam]));

        res.json({
            items: users.map((user) => {
                const exam = examByUser.get(String(user._id));
                return {
                    ...user,
                    examId: exam?._id || null,
                    examStage: exam?.stage || "not_started",
                    examStatus: exam?.stage === "completed" ? "completed" : exam ? "in_progress" : "not_started",
                    completedAt: exam?.completedAt || null,
                    aiWritingStatus: exam?.writing?.status === "completed"
                        ? exam.writing.aiStatus
                        : "not_started",
                    speakingStatus: exam?.speakingBand == null ? "missing" : "added"
                };
            }),
            pagination: {
                page,
                limit,
                total,
                pages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        return handleError(res, error, "Admin mock user list");
    }
});

router.post("/", async (req, res) => {
    try {
        const fullname = String(req.body?.fullname || "").trim();
        const email = String(req.body?.email || "").trim().toLowerCase();
        const password = String(req.body?.password || "");
        const username = String(req.body?.username || email.split("@")[0]).trim();
        if (fullname.length < 3 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || username.length < 2) {
            return res.status(400).json({ message: "Provide a full name, valid email, and username." });
        }
        if (password.length < 6 || password.length > 128) {
            return res.status(400).json({ message: "Password must be between 6 and 128 characters." });
        }
        const exists = await User.findOne({ $or: [{ email }, { username }] }).select("_id");
        if (exists) return res.status(409).json({ message: "Email or username is already in use." });

        const [name, ...lastParts] = fullname.split(/\s+/);
        const user = await User.create({
            fullname,
            name,
            lastname: lastParts.join(" "),
            username,
            email,
            password: await bcrypt.hash(password, 10),
            role: "mock_user",
            isVerified: true
        });
        res.status(201).json({
            user: {
                id: String(user._id),
                fullname: user.fullname,
                username: user.username,
                email: user.email,
                role: user.role
            }
        });
    } catch (error) {
        if (error?.code === 11000) {
            return res.status(409).json({ message: "Email or username is already in use." });
        }
        return handleError(res, error, "Admin mock user creation");
    }
});

router.get("/:id", async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ message: "Mock exam not found." });
        }
        const exam = await MockExam.findById(req.params.id).populate(
            "user",
            "fullname name lastname username email"
        );
        if (!exam) return res.status(404).json({ message: "Mock exam not found." });
        res.json(await buildAdminExamDetails(exam));
    } catch (error) {
        return handleError(res, error, "Admin mock exam detail");
    }
});

router.post("/:id/speaking", async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ message: "Mock exam not found." });
        }
        const exam = await MockExam.findById(req.params.id);
        if (!exam) return res.status(404).json({ message: "Mock exam not found." });
        await setSpeakingBand(exam, req.body?.band);
        res.json({ message: "Speaking band saved.", speakingBand: exam.speakingBand });
    } catch (error) {
        return handleError(res, error, "Admin speaking score update");
    }
});

router.post("/:id/retry-ai", async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ message: "Mock exam not found." });
        }
        const exam = await MockExam.findById(req.params.id);
        if (!exam) return res.status(404).json({ message: "Mock exam not found." });
        if (exam.writing.status !== "completed" || exam.writing.aiStatus !== "failed") {
            return res.status(409).json({ message: "AI grading can only be retried after a failed Writing assessment." });
        }
        exam.writing.aiStatus = "pending";
        exam.writing.aiError = "";
        exam.writing.aiCompletedAt = null;
        await exam.save();
        setImmediate(() => {
            gradeMockExamWriting(exam._id).catch((error) =>
                console.error("Admin retry of mock exam Writing failed:", error)
            );
        });
        res.json({ message: "AI Writing grading was queued.", aiWritingStatus: "pending" });
    } catch (error) {
        return handleError(res, error, "Admin AI Writing retry");
    }
});

module.exports = router;
