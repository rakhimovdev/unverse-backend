const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeTestHtml } = require("../utils/sanitizeTestHtml");
const { validateFullReadingTest } = require("../utils/readingTestValidation");

const validPassages = () => [1, 2, 3].map((passageNumber) => {
    const questionCount = passageNumber === 3 ? 14 : 13;
    return {
        passageNumber,
        readingText: `<h2>Passage ${passageNumber}</h2><p>${Array(720).fill("word").join(" ")}</p>`,
        testText: Array(questionCount).fill("<p>[[input]]</p>").join(""),
        questions: Array.from({ length: questionCount }, () => ({
            value: "answer",
            type: "text"
        }))
    };
});

test("full Reading tests require three ordered passages with content and answer keys", () => {
    assert.equal(
        validateFullReadingTest({ name: "Practice", passages: validPassages() }),
        null
    );
    assert.match(
        validateFullReadingTest({
            name: "Practice",
            passages: validPassages().slice(0, 2)
        }),
        /exactly 3 passages/
    );

    const emptyPassage = validPassages();
    emptyPassage[1].readingText = "<p> </p>";
    assert.match(
        validateFullReadingTest({ name: "Practice", passages: emptyPassage }),
        /Passage 2 has no reading text/
    );

    const missingAnswer = validPassages();
    missingAnswer[2].questions[0].value = "";
    assert.match(
        validateFullReadingTest({ name: "Practice", passages: missingAnswer }),
        /Passage 3, question 1 is missing its answer key/
    );
});

test("full Reading tests require matching answer fields and 40 weighted questions", () => {
    const missingAnswerField = validPassages();
    missingAnswerField[0].questions.pop();
    assert.match(
        validateFullReadingTest({
            name: "Practice",
            passages: missingAnswerField
        }),
        /13 answer fields but 12 answer keys/
    );

    const incompleteTest = validPassages();
    incompleteTest[2].testText = incompleteTest[2].testText.replace(
        /<p>\[\[input\]\]<\/p>$/,
        ""
    );
    incompleteTest[2].questions.pop();
    assert.match(
        validateFullReadingTest({
            name: "Practice",
            passages: incompleteTest
        }),
        /must contain 40 scored questions; found 39/
    );
});

test("Reading HTML sanitization preserves semantic formatting and removes scripts", () => {
    const sanitized = sanitizeTestHtml(
        "<h1>Title</h1><ul><li>Point</li></ul><table><tr><td>Cell</td></tr></table><script>alert(1)</script>"
    );

    assert.match(sanitized, /<h1>Title<\/h1>/);
    assert.match(sanitized, /<ul><li>Point<\/li><\/ul>/);
    assert.match(sanitized, /<table><tr><td>Cell<\/td><\/tr><\/table>/);
    assert.doesNotMatch(sanitized, /script|alert/);
});
