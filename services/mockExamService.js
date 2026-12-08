const MockExam = require("../models/MockExam");
const Listening = require("../models/Testl");
const Reading = require("../models/Test");
const Writing = require("../models/writing");
const { scoreObjectiveTest } = require("./objectiveScoringService");
const { gradeMockWritingTask } = require("./mockWritingGradingService");
const { averageBands, roundToNearestHalfBand } = require("../utils/ieltsBands");

const SECTION_CONFIG = {
    listening: {
        stage: "listening",
        readyStage: "ready_listening",
        nextStage: "ready_reading",
        Model: Listening,
        reference: "listeningTest",
        durationSeconds: 30 * 60
    },
    reading: {
        stage: "reading",
        readyStage: "ready_reading",
        nextStage: "ready_writing",
        Model: Reading,
        reference: "readingTest",
        durationSeconds: 60 * 60
    },
    writing: {
        stage: "writing",
        readyStage: "ready_writing",
        nextStage: "completed",
        Model: Writing,
        reference: "writingTest",
        durationSeconds: 60 * 60
    }
};

class MockExamError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

const safeName = (doc) => doc?.title || doc?.name || doc?.task1Topic || doc?.topic || "IELTS Test";

const sanitizeTest = (document) => {
    const test = typeof document?.toObject === "function" ? document.toObject() : document;
    if (!test) return null;
    const stripQuestionAnswers = (question) => {
        const safeQuestion = { ...question };
        delete safeQuestion.answer;
        delete safeQuestion.answers;
        delete safeQuestion.acceptedAnswers;
        delete safeQuestion.value;
        delete safeQuestion.correctAnswer;
        delete safeQuestion.correctAnswers;
        delete safeQuestion.answerKey;
        delete safeQuestion.answerKeys;
        delete safeQuestion.solution;
        delete safeQuestion.explanation;
        return safeQuestion;
    };

    const safeTest = {
        ...test,
        questions: (test.questions || []).map(stripQuestionAnswers),
        parts: (test.parts || []).map((part) => ({
            ...part,
            questions: (part.questions || []).map(stripQuestionAnswers)
        })),
        passages: (test.passages || []).map((passage) => ({
            ...passage,
            questions: (passage.questions || []).map(stripQuestionAnswers)
        }))
    };
    if (safeTest.transcript) safeTest.transcript = "";
    safeTest.parts = safeTest.parts.map((part) => ({ ...part, transcript: "" }));
    return safeTest;
};

const hasFinalMockResults = (exam) =>
    Boolean(
        exam?.stage === "completed" &&
        exam.speakingBand != null &&
        exam.writing?.aiStatus === "done" &&
        [
            exam.listening?.academicBand,
            exam.reading?.academicBand,
            exam.reading?.generalBand,
            exam.writing?.writingBand,
            exam.speakingBand
        ].every((band) => Number.isFinite(band))
    );

const getExamForUser = async (userId) => {
    let exam = await MockExam.findOne({ user: userId });
    if (exam) return exam;

    // Keep mock users from receiving the same test whenever other options exist.
    const usedTestIds = new Set();
    const existingExams = await MockExam.find({})
        .select("listeningTest readingTest writingTest")
        .lean();
    for (const existing of existingExams) {
        for (const reference of [existing.listeningTest, existing.readingTest, existing.writingTest]) {
            if (reference) usedTestIds.add(String(reference));
        }
    }

    const randomItem = (items) => items[Math.floor(Math.random() * items.length)];
    const pickRandom = (tests, isUsable = () => true) => {
        const usable = tests.filter(isUsable);
        if (!usable.length) return null;
        const unused = usable.filter((test) => !usedTestIds.has(String(test._id)));
        return randomItem(unused.length ? unused : usable);
    };

    const findCompleteObjectiveTest = async (Model, moduleType, filter = {}) => {
        const tests = await Model.find({
            audience: { $ne: "mooc" },
            ...filter
        }).limit(500);
        return pickRandom(tests, (candidate) => {
            const graded = scoreObjectiveTest({
                test: candidate,
                answers: [],
                moduleType
            });
            const keyedItems = [...graded.correctAnswers, ...graded.wrongAnswers];
            return (
                graded.totalQuestions === 40 &&
                keyedItems.length > 0 &&
                keyedItems.every((item) => item.correctAnswer.trim())
            );
        });
    };

    const [listeningTest, readingTest, writingTest] = await Promise.all([
        findCompleteObjectiveTest(Listening, "Listening"),
        findCompleteObjectiveTest(Reading, "Reading", {
            $or: [{ mode: "full" }, { mode: { $exists: false } }]
        }),
        Writing.find({ audience: { $ne: "mooc" } })
            .select("_id")
            .then((tests) => pickRandom(tests))
    ]);
    if (!listeningTest || !readingTest || !writingTest) {
        throw new MockExamError("The mock IELTS exam is not configured with all three sections.", 503);
    }

    try {
        exam = await MockExam.create({
            user: userId,
            listeningTest: listeningTest._id,
            readingTest: readingTest._id,
            writingTest: writingTest._id
        });
        return exam;
    } catch (error) {
        if (error?.code !== 11000) throw error;
        return MockExam.findOne({ user: userId });
    }
};

const publicProgress = (exam) => ({
    stage: exam.stage,
    audioConfirmed: Boolean(exam.audioConfirmedAt),
    sections: {
        listening: exam.listening.status,
        reading: exam.reading.status,
        writing: exam.writing.status
    },
    completedAt: exam.completedAt,
    resultsStatus: hasFinalMockResults(exam) ? "ready" : "pending"
});

const requireActiveSection = async (exam, sectionName, { allowExpired = false } = {}) => {
    const config = SECTION_CONFIG[sectionName];
    if (!config || exam.stage !== config.stage || exam[sectionName].status !== "in_progress") {
        throw new MockExamError("This exam section is not currently available.", 403);
    }
    if (
        !allowExpired &&
        exam[sectionName].expiresAt &&
        exam[sectionName].expiresAt <= new Date()
    ) {
        await expireSection(exam, sectionName);
        throw new MockExamError("The section time has ended. Your saved answers were submitted.", 409);
    }
    return config;
};

const startSection = async (userId, sectionName) => {
    const exam = await getExamForUser(userId);
    const config = SECTION_CONFIG[sectionName];
    if (!config) throw new MockExamError("Unknown exam section.", 404);
    const section = exam[sectionName];

    if (exam.stage === config.stage && section.status === "in_progress") {
        await requireActiveSection(exam, sectionName);
        const test = await config.Model.findById(exam[config.reference]);
        return {
            ...publicProgress(exam),
            test: sanitizeTest(test),
            answers: section.answers,
            startedAt: section.startedAt,
            expiresAt: section.expiresAt,
            remainingSeconds: Math.max(0, Math.ceil((section.expiresAt - Date.now()) / 1000))
        };
    }
    if (exam.stage !== config.readyStage || section.status !== "not_started") {
        throw new MockExamError("Sections must be taken once and in the required order.", 403);
    }

    const now = new Date();
    section.status = "in_progress";
    section.startedAt = now;
    section.expiresAt = new Date(now.getTime() + config.durationSeconds * 1000);
    exam.stage = config.stage;
    await exam.save();

    const test = await config.Model.findById(exam[config.reference]);
    return {
        ...publicProgress(exam),
        test: sanitizeTest(test),
        answers: section.answers,
        startedAt: section.startedAt,
        expiresAt: section.expiresAt,
        remainingSeconds: config.durationSeconds
    };
};

const getActiveSection = async (userId, sectionName) => {
    const exam = await getExamForUser(userId);
    const config = await requireActiveSection(exam, sectionName);
    const test = await config.Model.findById(exam[config.reference]);
    return {
        ...publicProgress(exam),
        test: sanitizeTest(test),
        answers: exam[sectionName].answers,
        startedAt: exam[sectionName].startedAt,
        expiresAt: exam[sectionName].expiresAt,
        remainingSeconds: Math.max(0, Math.ceil((exam[sectionName].expiresAt - Date.now()) / 1000))
    };
};

const sanitizeAnswers = (answers) => {
    if (!Array.isArray(answers) || answers.length > 10) {
        throw new MockExamError("Answers must be an array of section answers.");
    }
    return answers.map((group) => {
        if (!Array.isArray(group) || group.length > 100) {
            throw new MockExamError("Each answer group must be a valid array.");
        }
        return group.map((answer) => {
            if (Array.isArray(answer)) {
                if (answer.length > 20) throw new MockExamError("Too many answer choices.");
                return answer.map((value) => String(value ?? "").slice(0, 500));
            }
            if (answer != null && typeof answer === "object") {
                throw new MockExamError("Each answer must be text or a list of choices.");
            }
            return String(answer ?? "").slice(0, 500);
        });
    });
};

const saveSectionAnswers = async (userId, sectionName, answers) => {
    const exam = await getExamForUser(userId);
    await requireActiveSection(exam, sectionName);
    exam[sectionName].answers = sanitizeAnswers(answers);
    await exam.save();
    return publicProgress(exam);
};

const saveWritingDraft = async (userId, payload = {}) => {
    const exam = await getExamForUser(userId);
    await requireActiveSection(exam, "writing");
    if (typeof payload.task1Essay !== "string" || typeof payload.task2Essay !== "string") {
        throw new MockExamError("Task 1 and Task 2 answers must be text.");
    }
    if (payload.task1Essay.length > 50000 || payload.task2Essay.length > 50000) {
        throw new MockExamError("Writing answers exceed the allowed length.");
    }
    exam.writing.task1Essay = payload.task1Essay;
    exam.writing.task2Essay = payload.task2Essay;
    exam.writing.task1WordCount = require("./writingAssessmentService").countWords(payload.task1Essay);
    exam.writing.task2WordCount = require("./writingAssessmentService").countWords(payload.task2Essay);
    exam.writing.answers = [[payload.task1Essay, payload.task2Essay]];
    await exam.save();
    return publicProgress(exam);
};

const transitionToNext = (exam, sectionName, completedAt) => {
    exam[sectionName].status = "completed";
    exam[sectionName].completedAt = completedAt;
    exam.stage = SECTION_CONFIG[sectionName].nextStage;
    if (sectionName === "writing") exam.completedAt = completedAt;
};

const submitObjectiveSection = async (exam, sectionName, answers, { allowExpired = false } = {}) => {
    const config = await requireActiveSection(exam, sectionName, { allowExpired });
    if (answers !== undefined) exam[sectionName].answers = sanitizeAnswers(answers);
    const test = await config.Model.findById(exam[config.reference]);
    const graded = scoreObjectiveTest({
        test,
        answers: exam[sectionName].answers,
        moduleType: sectionName === "listening" ? "Listening" : "Reading"
    });
    const section = exam[sectionName];
    section.rawScore = graded.totalCorrect;
    section.rawTotal = graded.totalQuestions;
    section.academicBand = graded.academicBand;
    section.generalBand = graded.generalBand;
    transitionToNext(exam, sectionName, new Date());
    await exam.save();
    return publicProgress(exam);
};

const submitObjective = async (userId, sectionName, answers) => {
    const exam = await getExamForUser(userId);
    return submitObjectiveSection(exam, sectionName, answers);
};

const gradeMockExamWriting = async (examId) => {
    const exam = await MockExam.findById(examId);
    if (!exam || exam.writing.aiStatus !== "pending" || exam.writing.status !== "completed") return;
    exam.writing.aiStartedAt = new Date();
    exam.writing.aiError = "";
    await exam.save();

    try {
        const writingTest = await Writing.findById(exam.writingTest).lean();
        if (!writingTest) throw new Error("The Writing prompt could not be found.");
        const task1Question = writingTest.task1Text || writingTest.task1Topic || writingTest.topic || "";
        const task2Question = writingTest.task2Text || writingTest.task2Topic || writingTest.task1Topic || writingTest.topic || "";
        const [task1Assessment, task2Assessment] = await Promise.all([
            gradeMockWritingTask({
                essay: exam.writing.task1Essay,
                taskType: "task1",
                question: task1Question,
                task1Type: writingTest.task1Type || "academic"
            }),
            gradeMockWritingTask({
                essay: exam.writing.task2Essay,
                taskType: "task2",
                question: task2Question
            })
        ]);
        exam.writing.task1Assessment = task1Assessment;
        exam.writing.task2Assessment = task2Assessment;
        exam.writing.writingBand = roundToNearestHalfBand(
            (task1Assessment.taskBand + 2 * task2Assessment.taskBand) / 3
        );
        exam.writing.aiStatus = "done";
        exam.writing.aiModel = task1Assessment.model;
        exam.writing.aiCompletedAt = new Date();
        await exam.save();
    } catch (error) {
        console.error("Mock exam AI Writing grading failed:", error);
        exam.writing.aiStatus = "failed";
        exam.writing.aiError = "AI Writing grading failed. Retry the assessment from the admin panel.";
        exam.writing.aiCompletedAt = new Date();
        await exam.save();
    }
};

const submitWriting = async (userId, payload = {}, { allowExpired = false } = {}) => {
    const exam = await getExamForUser(userId);
    await requireActiveSection(exam, "writing", { allowExpired });
    const task1Essay = payload.task1Essay;
    const task2Essay = payload.task2Essay;
    if (typeof task1Essay !== "string" || typeof task2Essay !== "string") {
        throw new MockExamError("Task 1 and Task 2 answers must be text.");
    }
    if (task1Essay.length > 50000 || task2Essay.length > 50000) {
        throw new MockExamError("Writing answers exceed the allowed length.");
    }

    exam.writing.task1Essay = task1Essay;
    exam.writing.task2Essay = task2Essay;
    exam.writing.task1WordCount = require("./writingAssessmentService").countWords(task1Essay);
    exam.writing.task2WordCount = require("./writingAssessmentService").countWords(task2Essay);
    exam.writing.answers = [[task1Essay, task2Essay]];
    exam.writing.aiStatus = "pending";
    exam.writing.aiModel = process.env.AI_WRITING_MODEL || process.env.OPENAI_MODEL || "gpt-4.1";
    exam.writing.aiError = "";
    transitionToNext(exam, "writing", new Date());
    await exam.save();

    setImmediate(() => {
        gradeMockExamWriting(exam._id).catch((error) =>
            console.error("Mock exam Writing grading task failed:", error)
        );
    });
    return publicProgress(exam);
};

const confirmAudio = async (userId) => {
    const exam = await getExamForUser(userId);
    if (exam.stage !== "audio_check" || exam.audioConfirmedAt) {
        throw new MockExamError("Audio confirmation is only available before Listening begins.", 403);
    }
    exam.audioConfirmedAt = new Date();
    exam.stage = "ready_listening";
    await exam.save();
    return publicProgress(exam);
};

const getProgress = async (userId) => publicProgress(await getExamForUser(userId));

const getMockResults = async (userId) => {
    const exam = await MockExam.findOne({ user: userId });
    if (!exam) throw new MockExamError("Mock exam has not started.", 404);
    if (!hasFinalMockResults(exam)) throw new MockExamError("Your results are being prepared.", 403);
    const listeningBand = exam.listening.academicBand;
    const readingAcademicBand = exam.reading.academicBand;
    const readingGeneralBand = exam.reading.generalBand;
    const writingBand = exam.writing.writingBand;
    const speakingBand = exam.speakingBand;
    return {
        listening: listeningBand,
        reading: readingAcademicBand,
        writing: writingBand,
        speaking: speakingBand,
        academicOverall: averageBands([
            listeningBand,
            readingAcademicBand,
            writingBand,
            speakingBand
        ]),
        generalTrainingOverall: averageBands([
            listeningBand,
            readingGeneralBand,
            writingBand,
            speakingBand
        ])
    };
};

const buildAdminExamDetails = async (exam) => {
    const [listeningTest, readingTest, writingTest] = await Promise.all([
        Listening.findById(exam.listeningTest).select("title"),
        Reading.findById(exam.readingTest).select("name"),
        Writing.findById(exam.writingTest).select("task1Topic task1Text task1Type task2Topic task2Text topic")
    ]);
    return {
        id: String(exam._id),
        stage: exam.stage,
        completedAt: exam.completedAt,
        user: exam.user,
        listening: {
            ...exam.listening.toObject(),
            testName: safeName(listeningTest)
        },
        reading: {
            ...exam.reading.toObject(),
            testName: safeName(readingTest)
        },
        writing: {
            ...exam.writing.toObject(),
            testName: safeName(writingTest),
            task1Question: writingTest?.task1Text || writingTest?.task1Topic || writingTest?.topic || "",
            task2Question: writingTest?.task2Text || writingTest?.task2Topic || writingTest?.task1Topic || writingTest?.topic || "",
            task1Type: writingTest?.task1Type || "academic"
        },
        speakingBand: exam.speakingBand,
        speakingAddedAt: exam.speakingAddedAt
    };
};

const expireSection = async (exam, sectionName) => {
    if (exam.stage !== sectionName || exam[sectionName].status !== "in_progress") return;
    if (sectionName === "writing") {
        await submitWriting(String(exam.user), {
            task1Essay: exam.writing.task1Essay,
            task2Essay: exam.writing.task2Essay
        }, { allowExpired: true });
        return;
    }
    await submitObjectiveSection(exam, sectionName, undefined, { allowExpired: true });
};

let expiryMonitorRunning = false;
const processExpiredExams = async () => {
    if (expiryMonitorRunning) return;
    expiryMonitorRunning = true;
    const now = new Date();
    try {
        for (const sectionName of Object.keys(SECTION_CONFIG)) {
            const expired = await MockExam.find({
                stage: sectionName,
                [`${sectionName}.status`]: "in_progress",
                [`${sectionName}.expiresAt`]: { $lte: now }
            });
            for (const exam of expired) {
                try {
                    await expireSection(exam, sectionName);
                } catch (error) {
                    if (!(error instanceof MockExamError && error.status === 409)) {
                        console.error(`Mock exam ${sectionName} auto-submit failed:`, error);
                    }
                }
            }
        }
    } finally {
        expiryMonitorRunning = false;
    }
};

const startExpiryMonitor = () => {
    const timer = setInterval(() => {
        processExpiredExams().catch((error) =>
            console.error("Mock exam expiry monitor failed:", error)
        );
    }, 5000);
    timer.unref?.();
    processExpiredExams().catch((error) =>
        console.error("Mock exam expiry startup scan failed:", error)
    );
    return timer;
};

const validateSpeakingBand = (value) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 9 &&
    Number.isInteger(value * 2);

const setSpeakingBand = async (exam, band) => {
    if (!validateSpeakingBand(band)) {
        throw new MockExamError("Speaking band must be from 0 to 9 in 0.5 increments.");
    }
    exam.speakingBand = band;
    exam.speakingAddedAt = new Date();
    await exam.save();
    return exam;
};

module.exports = {
    MockExamError,
    SECTION_CONFIG,
    buildAdminExamDetails,
    confirmAudio,
    getActiveSection,
    hasFinalMockResults,
    getExamForUser,
    getMockResults,
    getProgress,
    gradeMockExamWriting,
    processExpiredExams,
    publicProgress,
    saveSectionAnswers,
    saveWritingDraft,
    setSpeakingBand,
    startExpiryMonitor,
    startSection,
    sanitizeTest,
    submitObjective,
    submitWriting,
    validateSpeakingBand
};
