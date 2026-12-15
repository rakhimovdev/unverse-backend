const test = require("node:test");
const assert = require("node:assert/strict");
const {
    parseInstructionWordLimit,
    validateBlock
} = require("../services/testImportBlockService");
const { QUESTION_TOKEN_REFERENCE } = require("../services/testImportBlockSchema");
const {
    BLOCK_SYSTEM_PROMPT,
    buildBlockPrompt
} = require("../services/testImportBlockPrompts");

const input = (questionsText) => ({
    questionsText,
    answersText: "",
    passageText: "Passage text."
});

const group = (type, questionNumbers, html) => ({
    type,
    html,
    questionNumbers,
    answers: []
});

const importGroups = (groups, questionsText) =>
    validateBlock(
        { formattedPassage: "", questionGroups: groups },
        input(questionsText)
    );

test("word limits are read from the instruction text", () => {
    assert.deepEqual(
        parseInstructionWordLimit("Complete the notes. Write ONE WORD ONLY."),
        { words: 1, andNumber: false }
    );
    assert.deepEqual(
        parseInstructionWordLimit("Complete the notes. NO MORE THAN TWO WORDS."),
        { words: 2, andNumber: false }
    );
    assert.deepEqual(
        parseInstructionWordLimit("Write ONE WORD AND/OR A NUMBER."),
        { words: 1, andNumber: true }
    );
    assert.deepEqual(
        parseInstructionWordLimit("NO MORE THAN THREE WORDS AND/OR A NUMBER."),
        { words: 3, andNumber: true }
    );
    assert.equal(parseInstructionWordLimit("Choose the correct heading."), null);
});

test("a wrong word limit is corrected with a warning instead of rejected", () => {
    const result = importGroups([
        group(
            "Note completion (2 words)",
            [1, 2, 3, 4, 5],
            "<p>Complete the notes. Write ONE WORD ONLY.</p>" +
            "<p>1 Darwin fed the leaves with .......... [[note:words=2]]</p>" +
            "<p>2 The leaves ......... in response. [[note:words=2]]</p>" +
            "<p>3 Darwin called it wonderful. [[note:words=2]]</p>" +
            "<p>4 The leaves are sticky. [[note:words=2]]</p>" +
            "<p>5 The plant absorbs nutrients. [[note:words=2]]</p>"
        )
    ], "Questions 1-5");

    assert.match(result.questionsHtml, /\[\[note:words=1\]\]/);
    assert.doesNotMatch(result.questionsHtml, /words=2/);
    assert.match(
        result.warnings.join(" "),
        /word limit was corrected to ONE WORD/i
    );
    assert.deepEqual(result.questionNumbers, [1, 2, 3, 4, 5]);
});

test("a number limit adds the and-number flag to the token", () => {
    const result = importGroups([
        group(
            "Note completion (2 words)",
            [1],
            "<p>Write ONE WORD AND/OR A NUMBER.</p><p>1 The study began in [[input]].</p>"
        )
    ], "Questions 1-1");

    assert.match(result.questionsHtml, /\[\[note:words=1:and-number\]\]/);
    assert.match(
        result.warnings.join(" "),
        /word limit was corrected to ONE WORD AND\/OR A NUMBER/i
    );
});

test("an equivalent gap token is normalized to the declared type", () => {
    const result = importGroups([
        group(
            "Table completion",
            [1],
            "<p>Complete the table. NO MORE THAN TWO WORDS.</p>" +
            "<p>Item | Cost</p><p>Book | [[summary:words=3]]</p>"
        )
    ], "Questions 1-1");

    assert.match(result.questionsHtml, /\[\[table:words=2\]\]/);
    assert.doesNotMatch(result.questionsHtml, /summary/);
});

test("one invalid group keeps the other groups and explains what was skipped", () => {
    const result = importGroups([
        group(
            "Note completion (2 words)",
            [1, 2, 3, 4, 5],
            "<p>Write ONE WORD ONLY.</p><p>1 The leaves .......... [[tfng]]</p>"
        ),
        group(
            "T/F/NG",
            [6, 7, 8, 9],
            "<p>6 The plant is old. [[tfng]]</p><p>7 It grows fast. [[tfng]]</p>" +
            "<p>8 It is rare. [[tfng]]</p><p>9 It is small. [[tfng]]</p>"
        )
    ], "Questions 1-9");

    const warnings = result.warnings.join(" ");
    assert.deepEqual(result.questionNumbers, [6, 7, 8, 9]);
    assert.match(warnings, /Question group 1 \(questions 1-5\) was skipped/);
    assert.match(warnings, /expected \[\[note\]\] but found \[\[tfng\]\]/);
    assert.match(warnings, /Add it manually:/);
    assert.match(warnings, /Question numbers not returned: 1, 2, 3, 4, 5/);
});

test("a merged group with mixed types is split instead of rejected", () => {
    const result = importGroups([
        group(
            "Note completion (2 words)",
            [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
            "<p>Write ONE WORD ONLY.</p>" +
            "<p>1 A [[note:words=1]]</p><p>2 B [[note:words=1]]</p>" +
            "<p>3 C [[note:words=1]]</p><p>4 D [[note:words=1]]</p>" +
            "<p>5 E [[note:words=1]]</p>" +
            "<p>6 A [[tfng]]</p><p>7 B [[tfng]]</p><p>8 C [[tfng]]</p><p>9 D [[tfng]]</p>" +
            "<p>10 A [[matching-sentence-endings:A|B|C:once]]</p>" +
            "<p>11 B [[matching-sentence-endings:A|B|C:once]]</p>" +
            "<p>12 C [[matching-sentence-endings:A|B|C:once]]</p>" +
            "<p>13 D [[matching-sentence-endings:A|B|C:once]]</p>"
        )
    ], "Questions 1-13");

    assert.deepEqual(
        result.questionNumbers,
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
    );
    assert.match(result.questionsHtml, /\[\[note:words=1\]\]/);
    assert.match(result.questionsHtml, /\[\[tfng\]\]/);
    assert.match(result.questionsHtml, /\[\[matching-sentence-endings/);
});

test("the prompt shows every question type with its exact token", () => {
    const request = buildBlockPrompt({
        testType: "reading",
        partIndex: 1,
        passageText: "Passage text.",
        questionsText: "Questions 1-5",
        answersText: ""
    });

    QUESTION_TOKEN_REFERENCE.forEach(({ type, token }) => {
        assert.ok(
            BLOCK_SYSTEM_PROMPT.includes(type) && BLOCK_SYSTEM_PROMPT.includes(token),
            `system prompt is missing ${type} ${token}`
        );
        assert.ok(
            request.includes(token),
            `request is missing ${token}`
        );
    });
});

test("checkbox tokens with an option list are accepted", () => {
    const result = importGroups([
        group(
            "Checkbox (2)",
            [23, 24],
            "<p>23 A [[checkbox:2:A|B|C|D|E]]</p>" +
            "<p>24 B [[checkbox:2:A|B|C|D|E]]</p>"
        )
    ], "Questions 23-24");

    assert.deepEqual(result.questionNumbers, [23, 24]);
});

test("one checkbox token covers its two question numbers", () => {
    const result = importGroups([
        group(
            "Checkbox (2)",
            [9, 10],
            "<p>Choose TWO letters, A-E.</p>" +
            "<p>9/10 Which TWO rules apply? [[checkbox:2:A|B|C|D|E]]</p>"
        )
    ], "Questions 9-10");

    assert.deepEqual(result.questionNumbers, [9, 10]);
    assert.equal(
        result.warnings.some((warning) => /not returned/.test(warning)),
        false
    );
});

test("all 13 numbers are kept when their groups are valid", () => {
    const result = importGroups([
        group(
            "Note completion (2 words)",
            [1, 2, 3, 4, 5],
            "<p>Write ONE WORD ONLY.</p>" +
            "<p>1 A [[note]]</p><p>2 B [[note]]</p><p>3 C [[note]]</p>" +
            "<p>4 D [[note]]</p><p>5 E [[note]]</p>"
        ),
        group(
            "T/F/NG",
            [6, 7, 8, 9],
            "<p>6 A [[tfng]]</p><p>7 B [[tfng]]</p><p>8 C [[tfng]]</p><p>9 D [[tfng]]</p>"
        ),
        group(
            "Matching sentence endings",
            [10, 11, 12, 13],
            "<p>10 A [[matching-sentence-endings:A|B|C:once]]</p>" +
            "<p>11 B [[matching-sentence-endings:A|B|C:once]]</p>" +
            "<p>12 C [[matching-sentence-endings:A|B|C:once]]</p>" +
            "<p>13 D [[matching-sentence-endings:A|B|C:once]]</p>"
        )
    ], "Questions 1-13");

    assert.deepEqual(
        result.questionNumbers,
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
    );
    assert.equal(
        result.warnings.some((warning) => /not returned/.test(warning)),
        false
    );
});
