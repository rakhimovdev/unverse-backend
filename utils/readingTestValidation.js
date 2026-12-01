const hasVisibleText = (value) =>
    String(value || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
        .trim()
        .length > 0;

const getQuestionTokenCounts = (testText) => {
    const tokens = [...String(testText || "").matchAll(/\[\[([^\]]+)\]\]/g)];
    const multiTypes = new Set(["checkbox", "multi", "multi2", "choose2", "twoselect"]);
    const weightedCount = tokens.reduce((total, [, token]) => {
        const [rawType, rawOptions = ""] = token.split(/:(.*)/s);
        const type = String(rawType || "")
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "");
        if (!multiTypes.has(type)) return total + 1;
        const configuredMax = Number.parseInt(rawOptions.split(":")[0], 10);
        return total + (Number.isInteger(configuredMax) && configuredMax > 0 ? configuredMax : 2);
    }, 0);
    return { questionCount: tokens.length, weightedCount };
};

const getWordCount = (html) =>
    (String(html || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
        .match(/[A-Za-z0-9\u00C0-\u024F'’-]+/g) || []).length;

const validateFullReadingTest = ({ name, passages }) => {
    if (!String(name || "").trim()) return "Test name is required.";
    if (!Array.isArray(passages) || passages.length !== 3) {
        return "A full Reading test must contain exactly 3 passages.";
    }

    const questionTypes = new Set([
        "single",
        "multi",
        "truefalse",
        "fill",
        "matching",
        "heading",
        "text",
        "select"
    ]);

    let totalQuestionCount = 0;
    let totalWordCount = 0;
    for (const [passageIndex, passage] of passages.entries()) {
        const passageNumber = passageIndex + 1;
        if (
            passage?.passageNumber != null &&
            passage.passageNumber !== passageNumber
        ) {
            return `Passage ${passageNumber} is out of order.`;
        }
        if (!hasVisibleText(passage?.readingText)) {
            return `Passage ${passageNumber} has no reading text.`;
        }
        if (!hasVisibleText(passage?.testText)) {
            return `Passage ${passageNumber} has no question content.`;
        }
        if (!Array.isArray(passage?.questions) || !passage.questions.length) {
            return `Passage ${passageNumber} has no questions.`;
        }
        const counts = getQuestionTokenCounts(passage.testText);
        if (counts.questionCount !== passage.questions.length) {
            return `Passage ${passageNumber} has ${counts.questionCount} answer fields but ${passage.questions.length} answer keys.`;
        }
        totalQuestionCount += counts.weightedCount;
        totalWordCount += getWordCount(passage.readingText);

        for (const [questionIndex, question] of passage.questions.entries()) {
            const questionNumber = questionIndex + 1;
            if (!questionTypes.has(question?.type || "text")) {
                return `Passage ${passageNumber}, question ${questionNumber} has an invalid type.`;
            }
            if (!String(question?.value ?? "").trim()) {
                return `Passage ${passageNumber}, question ${questionNumber} is missing its answer key.`;
            }
        }
    }

    if (totalQuestionCount !== 40) {
        return `A full Reading test must contain 40 scored questions; found ${totalQuestionCount}.`;
    }
    if (totalWordCount < 2150 || totalWordCount > 2750) {
        return `A full Reading test must contain 2150–2750 passage words; found ${totalWordCount}.`;
    }

    return null;
};

module.exports = { validateFullReadingTest };
