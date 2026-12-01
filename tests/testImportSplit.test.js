const test = require("node:test");
const assert = require("node:assert/strict");
const {
    countReadingPassageHeadings,
    splitListeningText,
    splitQuestionBlocks,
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

test("splitReadingText retains an explicitly identified partial passage", () => {
    const split = splitReadingText(
        "READING PASSAGE 1\nA title\nQuestions 1-5\nQuestion text"
    );

    assert.equal(split.passages.length, 1);
    assert.equal(split.passages[0].number, 1);
    assert.deepEqual(split.warnings, ["Faqat 1 ta passage topildi"]);
});

test("splitReadingText accepts alternate headings, inline titles, and table cells", () => {
    const split = splitReadingText(
        "SECTION 1: First title\nFirst body.\n\nQuestions 1-13\n1 Question.\n" +
            "Heading\tPASSAGE 2 - Second title\nSecond body.\n\nQuestions 14-26\n14 Question.\n" +
            "Text 3. Third title\nThird body.\n\nQuestions 27-40\n27 Question."
    );

    assert.deepEqual(
        split.passages.map(({ number, title, bodyText }) => ({
            number,
            title,
            bodyText
        })),
        [
            { number: 1, title: "First title", bodyText: "First body." },
            { number: 2, title: "Second title", bodyText: "Second body." },
            { number: 3, title: "Third title", bodyText: "Third body." }
        ]
    );
});

test("splitReadingText recognizes spelled-out passage headings", () => {
    const split = splitReadingText(
        "Reading Passage One: First title\nFirst body.\n\nQuestions 1-13\n1 Question.\n" +
            "Passage Two - Second title\nSecond body.\n\nQuestions 14-26\n14 Question.\n" +
            "Reading Passage 3. Third title\nThird body.\n\nQuestions 27-40\n27 Question."
    );

    assert.deepEqual(
        split.passages.map(({ number, title }) => ({ number, title })),
        [
            { number: 1, title: "First title" },
            { number: 2, title: "Second title" },
            { number: 3, title: "Third title" }
        ]
    );
});

test("reconciles repeated page headings and a title page against question ranges", () => {
    const split = splitReadingText(`READING PASSAGE 1: Cover page
Contents page

READING PASSAGE 1: The First Title
First line of the passage.
READING PASSAGE 1
Continuation of the first passage.

Questions 1-13
1 Question one?
13 Question thirteen?

READING PASSAGE 2: The Second Title
Second passage body.

Questions 14-26
14 Question fourteen?
26 Question twenty-six?

READING PASSAGE 3: The Third Title
Third passage body.

Questions 27-40
27 Question twenty-seven?
40 Question forty?`);

    assert.equal(split.passages.length, 3);
    assert.deepEqual(split.passages.map(({ title }) => title), [
        "The First Title",
        "The Second Title",
        "The Third Title"
    ]);
    assert.match(split.passages[0].bodyText, /Continuation of the first passage/);
    assert.equal(split.passages[0].blocks[0].range.from, 1);
    assert.equal(split.passages[1].blocks[0].range.from, 14);
    assert.equal(split.passages[2].blocks[0].range.from, 27);
    assert.ok(split.mergedSections.length > 0);
    assert.ok(split.headingsFound.every(({ charPos }) => Number.isInteger(charPos)));
});

test("rejects overflow passage identifiers instead of merging them by question range", () => {
    const split = splitReadingText(`READING PASSAGE 1: First title
First body.
Questions 1-13
1 Question.

READING PASSAGE 2: Second title
Second body.
Questions 14-26
14 Question.

READING PASSAGE 3: Third title
Third body.
Questions 27-32
27 Question.

READING PASSAGE 4: Continued third passage
Continuation of the third body.
Questions 33-40
33 Question.`);

    assert.equal(split, null);
});

test("unwraps hard-wrapped passage lines and question option continuations", () => {
    const split = splitReadingText(`READING PASSAGE 1: The First Title
The plant was once described as carnivorous
plants. In 1860 researchers studied its growth.

Questions 1-13
Choose the correct letter.
1 What did the researchers conclude after
the second experiment?
A. The samples were carefully
preserved for later study.
B. They were discarded.

READING PASSAGE 2: The Second Title
Second body.
Questions 14-26
14 Question.

READING PASSAGE 3: The Third Title
Third body.
Questions 27-40
27 Question.`);

    assert.match(
        split.passages[0].bodyText,
        /carnivorous plants\. In 1860 researchers studied its growth/
    );
    assert.match(
        split.passages[0].blocks[0].rawText,
        /the second experiment\?/
    );
    assert.match(
        split.passages[0].blocks[0].rawText,
        /A\. The samples were carefully preserved for later study\./
    );
});

test("splitReadingText does not infer passage boundaries from question ranges alone", () => {
    const split = splitReadingText(`READING PASSAGE 1: The first title
First passage body.

Questions 1-13
1 Question one?
13 Question thirteen?

The second passage body starts here.
A second paragraph.

Questions 14 – 26
14 Question fourteen?
26 Question twenty-six?

The third passage body starts here.
A third paragraph.

Questions 27 to 40
27 Question twenty-seven?
40 Question forty?

ANSWER KEY
1 A`);

    assert.equal(split, null);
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

test("splits Listening parts from question ranges and unwraps transcripts without headings", () => {
    const split = splitListeningText(`Questions 1-10
1 Where is the meeting?
10 What time does it end?
TRANSCRIPT
The meeting will take place
in the main hall.

Questions 11-20
11 What is the speaker's job?
20 Which item should be brought?

Questions 21-30
21 Where should the group meet?
30 What is the final activity?

Questions 31-40
31 Which room is reserved?
40 What should listeners do next?`);

    assert.equal(split.parts.length, 4);
    assert.deepEqual(
        split.parts.map(({ blocks }) => blocks[0].range),
        [
            { from: 1, to: 10 },
            { from: 11, to: 20 },
            { from: 21, to: 30 },
            { from: 31, to: 40 }
        ]
    );
    assert.equal(
        split.parts[0].transcript,
        "The meeting will take place in the main hall."
    );
});

test("splitQuestionBlocks preserves order, ranges, and example rows", () => {
    const blocks = splitQuestionBlocks(`Questions 14 – 18
Choose the correct heading.
Example
0 Sample row
14 First question

Questions 28 and 29
Choose TWO letters.
28 Another question`);

    assert.deepEqual(blocks.map(({ range, example }) => ({ range, example })), [
        { range: { from: 14, to: 18 }, example: true },
        { range: { from: 28, to: 29 }, example: false }
    ]);
    assert.match(blocks[0].rawText, /Example\n0 Sample row/);
    assert.match(blocks[1].rawText, /Choose TWO letters/);
});

test("splitQuestionBlocks recognizes single question markers and 'to' ranges", () => {
    assert.deepEqual(
        splitQuestionBlocks("Question 14\nText\nQuestions 15 to 17\nMore text")
            .map(({ range }) => range),
        [{ from: 14, to: 14 }, { from: 15, to: 17 }]
    );
});
