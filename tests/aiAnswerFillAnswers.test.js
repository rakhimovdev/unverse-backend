const test = require("node:test");
const assert = require("node:assert/strict");
const {
    getQuestionTokens,
    parseAnswerKey,
    validateAnswerKey
} = require("../services/aiAnswerFillAnswers");

const questions = [
    "<p>1. The rain falls in April. [[input]]</p>",
    "<p>2. The container is called a [[summary:words=1]].</p>",
    "<p>3. The archive is open every day. [[tfng]]</p>",
    "<p>4. Example heading [[matching-example:i|ii]]</p>",
    "<p>5. Choose two features. [[checkbox:2:A| B| C| D]]</p>",
    "<p>6. Section one heading [[matching-headings:i| ii| iii:once]]</p>",
    "<p>7. Section two heading [[matching-headings:i| ii| iii:once]]</p>",
    "<p>8. Which option is correct? [[mcq:A| B| C| D]]</p>"
].join("\n");

test("question tokens are numbered in order and skip matching-example", () => {
    const tokens = getQuestionTokens(questions);
    assert.deepEqual(tokens.map((token) => token.index), [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(tokens[1].wordLimit, 1);
    assert.equal(tokens[3].checkboxCount, 2);
    assert.equal(tokens[5].once, true);
});

test("parseAnswerKey accepts an array and a numbered text key", () => {
    const fromArray = parseAnswerKey([
        { number: 1, answer: "rain" },
        { number: 2, answer: "" }
    ]);
    assert.equal(fromArray.answers.get(1), "rain");
    assert.equal(fromArray.answers.has(2), false);

    const fromText = parseAnswerKey("1. rain/rains\n2) stomach\n6. TRUE\n21. A, C");
    assert.equal(fromText.answers.get(1), "rain/rains");
    assert.equal(fromText.answers.get(2), "stomach");
    assert.equal(fromText.answers.get(6), "TRUE");
    assert.equal(fromText.answers.get(21), "A, C");
});

test("valid answers are normalized", () => {
    const result = validateAnswerKey({
        questionsText: questions,
        answerKey: [
            { number: 1, answer: "rain/rains" },
            { number: 2, answer: "stomach" },
            { number: 3, answer: "not given" },
            { number: 4, answer: "A, C" },
            { number: 5, answer: "ii" },
            { number: 6, answer: "i" },
            { number: 7, answer: "b" }
        ]
    });

    assert.equal(result.failedNumbers, undefined);
    assert.deepEqual(result.answers, {
        1: "rain/rains",
        2: "stomach",
        3: "NOT GIVEN",
        4: "A, C",
        5: "ii",
        6: "i",
        7: "B"
    });
});

test("missing and duplicate numbers are reported", () => {
    const missing = validateAnswerKey({
        questionsText: questions,
        answerKey: [
            { number: 1, answer: "rain" },
            { number: 3, answer: "TRUE" }
        ]
    });
    assert.deepEqual(missing.failedNumbers, [2, 4, 5, 6, 7]);

    const duplicate = validateAnswerKey({
        questionsText: questions,
        answerKey: [
            { number: 1, answer: "rain" },
            { number: 1, answer: "rains" }
        ]
    });
    assert.deepEqual(duplicate.failedNumbers, [1]);
    assert.match(duplicate.reasons.join(" "), /repeats question 1/);
});

test("word limits, TFNG values and option letters are validated", () => {
    const tooLong = validateAnswerKey({
        questionsText: "<p>1. Gap [[summary:words=1]]</p>",
        answerKey: [{ number: 1, answer: "two words" }]
    });
    assert.deepEqual(tooLong.failedNumbers, [1]);
    assert.match(tooLong.reasons.join(" "), /at most 1 word/);

    const badTfng = validateAnswerKey({
        questionsText: "<p>1. Statement [[tfng]]</p>",
        answerKey: [{ number: 1, answer: "MAYBE" }]
    });
    assert.deepEqual(badTfng.failedNumbers, [1]);

    const badLetter = validateAnswerKey({
        questionsText: "<p>1. Pick [[mcq:A| B| C| D]]</p>",
        answerKey: [{ number: 1, answer: "E" }]
    });
    assert.deepEqual(badLetter.failedNumbers, [1]);

    const badCheckboxCount = validateAnswerKey({
        questionsText: "<p>1. Pick two [[checkbox:2:A| B| C| D]]</p>",
        answerKey: [{ number: 1, answer: "A" }]
    });
    assert.deepEqual(badCheckboxCount.failedNumbers, [1]);
    assert.match(badCheckboxCount.reasons.join(" "), /exactly 2 option letter/);
});

test("once matching options must be a permutation", () => {
    const result = validateAnswerKey({
        questionsText: [
            "<p>1. First [[matching-sentence-endings:A| B| C:once]]</p>",
            "<p>2. Second [[matching-sentence-endings:A| B| C:once]]</p>"
        ].join("\n"),
        answerKey: [
            { number: 1, answer: "B" },
            { number: 2, answer: "B" }
        ]
    });
    assert.deepEqual(result.failedNumbers, [1, 2]);
    assert.match(result.reasons.join(" "), /already used/);
});

test("matching headings accepts roman numerals only from the token", () => {
    const result = validateAnswerKey({
        questionsText: "<p>1. Heading [[matching-headings:i| ii:once]]</p>",
        answerKey: [{ number: 1, answer: "iii" }]
    });
    assert.deepEqual(result.failedNumbers, [1]);
});

test("an explicit not-found marker fails validation", () => {
    const result = validateAnswerKey({
        questionsText: "<p>1. Gap [[short]]</p>",
        answerKey: [{ number: 1, answer: "❗topilmadi" }]
    });
    assert.deepEqual(result.failedNumbers, [1]);
    assert.match(result.reasons.join(" "), /not found/);
});

test("out-of-range numbers are rejected", () => {
    const result = validateAnswerKey({
        questionsText: "<p>1. Gap [[short]]</p>",
        answerKey: [
            { number: 1, answer: "rain" },
            { number: 9, answer: "extra" }
        ]
    });
    assert.deepEqual(result.failedNumbers, [9]);
});
