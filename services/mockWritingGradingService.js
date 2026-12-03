const { client, model } = require("./writingAiProvider");
const {
    countWords,
    requestWritingAssessment
} = require("./writingAssessmentService");
const { roundToNearestHalfBand } = require("../utils/ieltsBands");

const CRITERIA = {
    task1: ["taskAchievement", "coherence", "lexical", "grammar"],
    task2: ["taskResponse", "coherence", "lexical", "grammar"]
};

const isValidBand = (value) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 9 &&
    Number.isInteger(value * 2);

const assertAssessment = (assessment, taskType) => {
    const criteria = CRITERIA[taskType];
    if (!assessment || typeof assessment !== "object" || Array.isArray(assessment)) {
        throw new Error("AI assessment must be a JSON object.");
    }

    for (const criterion of criteria) {
        if (!isValidBand(assessment.scores?.[criterion])) {
            throw new Error(`AI returned an invalid ${criterion} band.`);
        }
        if (!isValidBand(assessment.criterionFeedback?.[criterion]?.band)) {
            throw new Error(`AI returned invalid ${criterion} criterion feedback.`);
        }
        if (
            assessment.criterionFeedback[criterion].band !== assessment.scores[criterion] ||
            typeof assessment.criterionFeedback[criterion].analysis !== "string" ||
            assessment.criterionFeedback[criterion].analysis.length > 1000 ||
            !Array.isArray(assessment.criterionFeedback[criterion].evidence) ||
            assessment.criterionFeedback[criterion].evidence.some((item) => typeof item !== "string")
        ) {
            throw new Error(`AI returned invalid ${criterion} feedback.`);
        }
    }
    for (const field of ["strengths", "weaknesses"]) {
        if (!Array.isArray(assessment[field]) || assessment[field].some((item) => typeof item !== "string")) {
            throw new Error(`AI returned invalid ${field}.`);
        }
    }

    return assessment;
};

const gradeMockWritingTask = async ({ essay, taskType, question, task1Type = "academic" }) => {
    if (!client) {
        throw new Error("OPENAI_API_KEY is not configured for IELTS Writing assessment.");
    }
    const cleanEssay = String(essay || "");
    const isGeneralTask1 = taskType === "task1" && task1Type === "general";
    const taskDescription = taskType === "task1"
        ? isGeneralTask1
            ? "General Training Task 1: write a letter to the specified recipient for the stated purpose."
            : "Academic Task 1: describe and compare the visual data in the prompt."
        : "IELTS Writing Task 2: respond to the essay question.";
    const questionWithType = `${taskDescription}\n\nActual task question:\n${String(question || "").trim()}`;
    let previousResponse = "";
    let lastError;

    for (let attempt = 0; attempt < 3; attempt += 1) {
        const retry = attempt > 0;
        const response = await requestWritingAssessment({
            client,
            model,
            essay: cleanEssay,
            taskType,
            question: questionWithType,
            language: "en",
            retry,
            previousResponse,
            task1Type
        });
        previousResponse = response.rawText;
        try {
            const assessment = assertAssessment(response.parsed, taskType);
            const criteria = CRITERIA[taskType];
            const taskBand = roundToNearestHalfBand(
                criteria.reduce((sum, criterion) => sum + assessment.scores[criterion], 0) /
                    criteria.length
            );
            return {
                taskType,
                essay: cleanEssay,
                wordCount: countWords(cleanEssay),
                criteria: Object.fromEntries(
                    criteria.map((criterion) => [
                        criterion,
                        {
                            band: assessment.scores[criterion],
                            feedback: assessment.criterionFeedback[criterion].analysis,
                            evidence: assessment.criterionFeedback[criterion].evidence || []
                        }
                    ])
                ),
                taskBand,
                strengths: assessment.strengths,
                weaknesses: assessment.weaknesses,
                model,
                rawAssessment: assessment
            };
        } catch (error) {
            lastError = error;
            if (!retry) {
                previousResponse = response.rawText || JSON.stringify(response.parsed || {});
            }
        }
    }

    throw lastError || new Error("AI returned invalid Writing assessment JSON.");
};

module.exports = {
    CRITERIA,
    isValidBand,
    gradeMockWritingTask
};
