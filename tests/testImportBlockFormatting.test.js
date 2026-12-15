const test = require("node:test");
const assert = require("node:assert/strict");
const {
    applyQuestionFormatting,
    buildNumberedPassage,
    buildPassageHtml,
    cleanGapPlaceholders,
    cleanQuestionGroupHtml,
    cleanTfngLines,
    fallbackPassageParagraphs
} = require("../services/testImportBlockFormatting");
const {
    BLOCK_SYSTEM_PROMPT,
    buildBlockPrompt
} = require("../services/testImportBlockPrompts");
const { validateBlock } = require("../services/testImportBlockService");

const textOf = (html) => String(html || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();

test("removes printed TRUE/FALSE/NOT GIVEN lines next to a tfng token", () => {
    const html = "<p>27. The archive keeps a constant temperature. [[tfng]]</p>" +
        "<p>TRUE</p><p>False</p><p>NOT GIVEN</p>";
    const cleaned = cleanTfngLines(html);
    assert.ok(!/TRUE<\/p>/i.test(cleaned));
    assert.ok(!/FALSE<\/p>/i.test(cleaned));
    assert.ok(!/NOT GIVEN<\/p>/i.test(cleaned));
    assert.match(cleaned, /\[\[tfng\]\]/);
});

test("removes YES/NO printed lines and keeps normal sentences", () => {
    const html = "<p>31. The writer accepts the theory. [[ynng]]</p>" +
        "<p>YES</p><p>NO</p><p>NOT GIVEN</p>" +
        "<p>The answer is not yes for everyone.</p>";
    const cleaned = cleanTfngLines(html);
    assert.ok(!/<p>YES<\/p>/i.test(cleaned));
    assert.ok(!/<p>NO<\/p>/i.test(cleaned));
    assert.match(cleaned, /The answer is not yes for everyone\./);
});

test("keeps option lists of other question types untouched", () => {
    const html = "<p>39. Choose from the list. [[summary-with-list:A|B|C|D]]</p>" +
        "<p>A. TRUE</p><p>B. NO</p>";
    assert.equal(
        cleanQuestionGroupHtml("Summary (word list)", html),
        html
    );
    assert.equal(cleanTfngLines(html), html);
});

test("removes printed blanks next to gap tokens", () => {
    const cases = [
        ["<p>5 capture and eat 5 ...... [[note:words=1]]</p>", "<p>5 capture and eat 5 [[note:words=1]]</p>"],
        ["<p>1 Water enters [[input]] .........</p>", "<p>1 Water enters [[input]]</p>"],
        ["<p>2 Plants \u2026 [[summary:words=2]]</p>", "<p>2 Plants [[summary:words=2]]</p>"],
        ["<p>3 Roots ____ [[sentence]]</p>", "<p>3 Roots [[sentence]]</p>"],
        ["<p>4 Leaves ------ [[table]]</p>", "<p>4 Leaves [[table]]</p>"]
    ];
    cases.forEach(([input, expected]) => {
        assert.equal(cleanGapPlaceholders(input), expected);
    });
});

test("removes the printed number? no: the renderer does not print numbers", () => {
    // The reader shows only the printed number, so the number before the gap
    // stays. Only the blank run is removed.
    assert.equal(
        cleanGapPlaceholders("<p>5 eat 5 ...... [[input]]</p>"),
        "<p>5 eat 5 [[input]]</p>"
    );
});

test("keeps a sentence-ending period and an ellipsis inside prose", () => {
    const html = "<p>2 The leaves ......... in response. [[note:words=2]]</p>" +
        "<p>He waited\u2026 and then left.</p>";
    assert.equal(cleanGapPlaceholders(html), html);
});

test("does not clean gap blanks in a group with no gap token", () => {
    const html = "<p>1. First question? [[mc]]</p><p>A. one</p>";
    assert.equal(cleanQuestionGroupHtml("Multiple choice", html), html);
});

test("builds the passage HTML from line annotations", () => {
    const passageText = "Carnivorous plants\nHow they feed\nPlants need food.\nThey catch insects.\nPitcher plants use a trap.";
    const html = buildPassageHtml(passageText, {
        titleLines: [1],
        headings: [{ line: 2, level: 2 }],
        paragraphStarts: [1, 3, 4, 5],
        paragraphLabels: [],
        boldPhrases: ["Pitcher plants"]
    });
    assert.match(html, /<span class="highlight-large highlight-bold">Carnivorous plants<\/span>/);
    assert.match(html, /<h3>How they feed<\/h3>/);
    assert.match(html, /<strong>Pitcher plants<\/strong>/);
    assert.equal(textOf(html), textOf(passageText));
});

test("annotations can never change the passage words", () => {
    const passageText = "A first line\nA second line";
    const html = buildPassageHtml(passageText, {
        titleLines: [99],
        headings: [{ line: 98, level: 3 }],
        paragraphStarts: [97],
        paragraphLabels: [{ line: 96, label: "A" }],
        boldPhrases: ["A word that is not there"]
    });
    assert.equal(textOf(html), "A first line A second line");
    assert.ok(!html.includes("<strong>A word that is not there</strong>"));
});

test("ignores a bold phrase that does not match the text", () => {
    const html = buildPassageHtml("The town grew fast.", {
        titleLines: [],
        headings: [],
        paragraphStarts: [1],
        paragraphLabels: [],
        boldPhrases: ["missing phrase"]
    });
    assert.ok(!html.includes("<strong>"));
    assert.equal(textOf(html), "The town grew fast.");
});

test("uses a plain paragraph fallback when annotations are missing", () => {
    const passageText = "A short title\nFirst paragraph line.\n\nSecond paragraph line.";
    const html = buildPassageHtml(passageText, null);
    assert.match(html, /highlight-large/);
    assert.match(html, /First paragraph line\./);
    assert.equal(textOf(html), textOf(passageText));
});

test("fallback keeps one paragraph per line when the source has single breaks", () => {
    const { title, paragraphs } = fallbackPassageParagraphs(
        "The title\nFirst line.\nSecond line."
    );
    assert.equal(title, "The title");
    assert.deepEqual(paragraphs, ["First line.", "Second line."]);
    assert.deepEqual(
        fallbackPassageParagraphs("One sentence.\nTwo sentence.").paragraphs,
        ["One sentence.", "Two sentence."]
    );
});

test("bold phrasing in questions only wraps exact substrings", () => {
    const html = "<p>Questions 6-13</p><p>Choose the correct letter, A, B, C or D.</p>" +
        "<p>Pitcher Plants [[note:words=1]]</p>";
    const formatted = applyQuestionFormatting(html, {
        boldPhrases: ["Questions 6-13", "Pitcher Plants", "not in the text", "[[note:words=1]]"]
    });
    assert.match(formatted, /<strong>Questions 6-13<\/strong>/);
    assert.match(formatted, /<strong>Pitcher Plants<\/strong>/);
    assert.ok(!formatted.includes("<strong>not in the text</strong>"));
    assert.ok(!formatted.includes("<strong>[[note:words=1]]</strong>"));
    assert.match(formatted, /\[\[note:words=1\]\]/);
});

test("the prompt has the formatting rules and numbered passage lines", () => {
    assert.match(BLOCK_SYSTEM_PROMPT, /FORMATTING \(annotations only/);
    assert.match(BLOCK_SYSTEM_PROMPT, /passageFormat\.paragraphStarts/);
    const prompt = buildBlockPrompt({
        testType: "reading",
        partIndex: 1,
        passageText: "Line one.\nLine two.",
        questionsText: "1. Question [[input]]",
        answersText: ""
    });
    assert.match(prompt, /\[L1\] Line one\./);
    assert.match(prompt, /\[L2\] Line two\./);
});

test("the validated block keeps cleaned HTML and returns format annotations", () => {
    const result = validateBlock({
        formattedPassage: "",
        passageFormat: { titleLines: [1], headings: [], paragraphStarts: [1], paragraphLabels: [], boldPhrases: [] },
        questionsFormat: { boldPhrases: ["Questions 1-2"] },
        questionGroups: [{
            type: "T/F/NG",
            html: "<p>Questions 1-2</p><p>1. The sky is blue. [[tfng]]</p><p>TRUE</p><p>FALSE</p>" +
                "<p>2. The sea is warm. [[tfng]]</p><p>NOT GIVEN</p>",
            questionNumbers: [1, 2],
            answers: []
        }]
    }, {
        passageText: "The sky.",
        questionsText: "Questions 1-2\n1. The sky is blue.\n2. The sea is warm.",
        answersText: ""
    });
    assert.ok(!result.error);
    assert.ok(!/TRUE<\/p>/i.test(result.groups[0].html));
    assert.ok(!/NOT GIVEN<\/p>/i.test(result.groups[0].html));
    assert.deepEqual(result.passageFormat.titleLines, [1]);
    assert.deepEqual(result.questionsFormat.boldPhrases, ["Questions 1-2"]);
});

test("numbered passage keeps the original order and no empty lines", () => {
    assert.equal(
        buildNumberedPassage("First\n\nSecond"),
        "[L1] First\n[L2] Second"
    );
});
