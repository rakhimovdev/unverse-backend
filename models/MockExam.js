const mongoose = require("mongoose");

const SectionSchema = new mongoose.Schema(
    {
        status: {
            type: String,
            enum: ["not_started", "in_progress", "completed"],
            default: "not_started"
        },
        startedAt: { type: Date, default: null },
        expiresAt: { type: Date, default: null },
        completedAt: { type: Date, default: null },
        answers: { type: mongoose.Schema.Types.Mixed, default: () => [] },
        rawScore: { type: Number, default: null },
        rawTotal: { type: Number, default: null },
        academicBand: { type: Number, default: null },
        generalBand: { type: Number, default: null },
        task1Essay: { type: String, default: "" },
        task2Essay: { type: String, default: "" },
        task1WordCount: { type: Number, default: 0 },
        task2WordCount: { type: Number, default: 0 },
        task1Assessment: { type: mongoose.Schema.Types.Mixed, default: null },
        task2Assessment: { type: mongoose.Schema.Types.Mixed, default: null },
        writingBand: { type: Number, default: null },
        aiStatus: {
            type: String,
            enum: ["pending", "done", "failed"],
            default: "pending"
        },
        aiModel: { type: String, default: "" },
        aiError: { type: String, default: "" },
        aiStartedAt: { type: Date, default: null },
        aiCompletedAt: { type: Date, default: null }
    },
    { _id: false }
);

const MockExamSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            unique: true,
            index: true
        },
        stage: {
            type: String,
            enum: [
                "audio_check",
                "ready_listening",
                "listening",
                "ready_reading",
                "reading",
                "ready_writing",
                "writing",
                "completed"
            ],
            default: "audio_check",
            index: true
        },
        audioConfirmedAt: { type: Date, default: null },
        listeningTest: { type: mongoose.Schema.Types.ObjectId, ref: "Listening", required: true },
        readingTest: { type: mongoose.Schema.Types.ObjectId, ref: "Test", required: true },
        writingTest: { type: mongoose.Schema.Types.ObjectId, ref: "Writing", required: true },
        listening: { type: SectionSchema, default: () => ({}) },
        reading: { type: SectionSchema, default: () => ({}) },
        writing: { type: SectionSchema, default: () => ({}) },
        speakingBand: { type: Number, default: null },
        speakingAddedAt: { type: Date, default: null },
        completedAt: { type: Date, default: null }
    },
    { timestamps: true }
);

module.exports = mongoose.models.MockExam || mongoose.model("MockExam", MockExamSchema);
