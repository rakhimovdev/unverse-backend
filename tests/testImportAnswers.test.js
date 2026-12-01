const test = require("node:test");
const assert = require("node:assert/strict");
const { extractAnswerKey, parseAnswerRows } = require("../services/testImportAnswers");

test("parses numbered rows, ranges, paired questions, and alternatives", () => {
    assert.deepEqual(
        parseAnswerRows([
            "1 A",
            "2. B",
            "3) C",
            "Q4: D",
            "5-7 A, C, B",
            "20&21 A, D (in any order)",
            "14 parks / park"
        ]),
        {
            1: "A",
            2: "B",
            3: "C",
            4: "D",
            5: "A",
            6: "C",
            7: "B",
            20: "A",
            21: "D",
            14: "parks / park"
        }
    );
});

test("extracts and removes answer-key sections while retaining source text", () => {
    const extracted = extractAnswerKey(`READING PASSAGE 1: Title
Question source.

Answers:
1 A
2 parks / park

PART 2
Answers: 11 True`);

    assert.equal(extracted.found, true);
    assert.deepEqual(extracted.answerMap, {
        1: "A",
        2: "parks / park",
        11: "True"
    });
    assert.match(extracted.text, /Question source/);
    assert.doesNotMatch(extracted.text, /Answers|parks \/ park/);
});

test("reports when no answer key is present", () => {
    const extracted = extractAnswerKey("Question source without a key.");

    assert.equal(extracted.found, false);
    assert.deepEqual(extracted.answerMap, {});
    assert.match(extracted.text, /Question source/);
});

test("parses compact and table-style answer key grids", () => {
    assert.deepEqual(
        parseAnswerRows([
            "1 | C",
            "2 | 20",
            "3 | True",
            "4 | Costa Rica",
            "5-7 | A | C | B"
        ]),
        {
            1: "C",
            2: "20",
            3: "True",
            4: "Costa Rica",
            5: "A",
            6: "C",
            7: "B"
        }
    );
});
