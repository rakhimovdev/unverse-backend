const test = require("node:test");
const assert = require("node:assert/strict");
const {
    countReadingPassageHeadings,
    splitListeningText,
    splitReadingText
} = require("../services/testImportSplit");

test("splitReadingText separates three passages, instructions, questions, and answer key", () => {
    const source = `Reading Passage 1
You should spend about 20 minutes on Questions 1-13 which are based on Reading Passage 1 below.
The First Title
First paragraph.

Questions 1-13
Question one text.

PASSAGE 2: The Second Title
Second paragraph.

Question 14
Question fourteen text.

Reading Passage Three
The Third Title
Third paragraph.

Questions 27-40
Question twenty-seven text.

ANSWER KEY
1 C, 14 A, 27 B`;

    const split = splitReadingText(source);

    assert.equal(split.passages.length, 3);
    assert.deepEqual(
        split.passages.map(({ number, title }) => ({ number, title })),
        [
            { number: 1, title: "The First Title" },
            { number: 2, title: "The Second Title" },
            { number: 3, title: "The Third Title" }
        ]
    );
    assert.equal(split.passages[0].bodyText, "First paragraph.");
    assert.doesNotMatch(split.passages[0].bodyText, /spend about 20 minutes/);
    assert.match(split.passages[0].questionsText, /Questions 1-13/);
    assert.match(split.passages[1].questionsText, /Question 14/);
    assert.match(split.answerKeyText, /^ANSWER KEY/);
    assert.equal(countReadingPassageHeadings(source), 3);
});

test("splitReadingText returns null when fewer than two passage headings exist", () => {
    assert.equal(
        splitReadingText("READING PASSAGE 1\nA title\nQuestions 1-5\nQuestion text"),
        null
    );
});

test("splitListeningText separates PART and SECTION headings in order", () => {
    const split = splitListeningText(
        "PART 1\nQuestions 1-5\nFirst part\nTRANSCRIPT\nSpeaker text\nSECTION 2\nQuestions 6-10\nSecond part"
    );

    assert.deepEqual(
        split.parts.map(({ number, text }) => ({ number, text })),
        [
            { number: 1, text: "Questions 1-5\nFirst part" },
            { number: 2, text: "Questions 6-10\nSecond part" }
        ]
    );
    assert.equal(split.parts[0].transcript, "Speaker text");
});
