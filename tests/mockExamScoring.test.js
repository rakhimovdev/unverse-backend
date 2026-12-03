const test = require("node:test");
const assert = require("node:assert/strict");
const {
    LISTENING_BAND_TABLE,
    READING_ACADEMIC_TABLE,
    READING_GENERAL_TABLE,
    getBandScore,
    averageBands,
    roundToNearestHalfBand
} = require("../utils/ieltsBands");
const { isValidBand } = require("../services/mockWritingGradingService");
const {
    hasFinalMockResults,
    sanitizeTest,
    validateSpeakingBand
} = require("../services/mockExamService");

test("IELTS band tables map Listening and both Reading modules", () => {
    assert.equal(LISTENING_BAND_TABLE.length > 0, true);
    assert.equal(getBandScore(39, LISTENING_BAND_TABLE), 9);
    assert.equal(getBandScore(30, LISTENING_BAND_TABLE), 7);
    assert.equal(getBandScore(30, READING_ACADEMIC_TABLE), 7);
    assert.equal(getBandScore(23, READING_ACADEMIC_TABLE), 6);
    assert.equal(getBandScore(34, READING_GENERAL_TABLE), 7);
    assert.equal(getBandScore(30, READING_GENERAL_TABLE), 6);
    assert.equal(getBandScore(12, READING_ACADEMIC_TABLE), 4);
    assert.equal(getBandScore(8, READING_ACADEMIC_TABLE), 3.5);
    assert.equal(getBandScore(12, READING_GENERAL_TABLE), 3.5);
    assert.equal(getBandScore(8, READING_GENERAL_TABLE), 2.5);
    assert.equal(getBandScore(6, LISTENING_BAND_TABLE), 3);
    assert.equal(getBandScore(41, LISTENING_BAND_TABLE), null);
    for (let raw = 0; raw <= 40; raw += 1) {
        assert.notEqual(getBandScore(raw, LISTENING_BAND_TABLE), null);
        assert.notEqual(getBandScore(raw, READING_ACADEMIC_TABLE), null);
        assert.notEqual(getBandScore(raw, READING_GENERAL_TABLE), null);
    }
});

test("IELTS half-band rounding follows the official quarter-band boundaries", () => {
    const cases = [
        [6.125, 6],
        [6.25, 6.5],
        [6.375, 6.5],
        [6.625, 6.5],
        [6.75, 7],
        [6.875, 7]
    ];
    for (const [input, expected] of cases) {
        assert.equal(roundToNearestHalfBand(input), expected);
        assert.equal(averageBands([input]), expected);
    }
});

test("AI criterion and Speaking bands require 0–9 in half-band steps", () => {
    for (const band of [0, 0.5, 6, 8.5, 9]) {
        assert.equal(isValidBand(band), true);
        assert.equal(validateSpeakingBand(band), true);
    }
    for (const band of [-0.5, 9.5, 6.2, "6.5"]) {
        assert.equal(isValidBand(band), false);
        assert.equal(validateSpeakingBand(band), false);
    }
});

test("mock results remain hidden until Writing and Speaking are both complete", () => {
    const exam = {
        stage: "completed",
        listening: { academicBand: 7 },
        reading: { academicBand: 6.5, generalBand: 6 },
        writing: { aiStatus: "pending", writingBand: null },
        speakingBand: 7
    };
    assert.equal(hasFinalMockResults(exam), false);
    exam.writing.aiStatus = "done";
    exam.writing.writingBand = 6.5;
    assert.equal(hasFinalMockResults(exam), true);
    exam.speakingBand = null;
    assert.equal(hasFinalMockResults(exam), false);
});

test("mock test payloads do not include answer keys or Listening transcripts", () => {
    const test = sanitizeTest({
        transcript: "private listening script",
        questions: [{
            question: "Prompt",
            value: "answer",
            answer: ["answer"],
            correctAnswer: "answer",
            explanation: "because"
        }],
        parts: [{ transcript: "private part", questions: [{ question: "Q", acceptedAnswers: ["A"] }] }]
    });
    assert.equal(test.transcript, "");
    assert.equal(test.parts[0].transcript, "");
    assert.deepEqual(test.questions[0], { question: "Prompt" });
    assert.deepEqual(test.parts[0].questions[0], { question: "Q" });
});
