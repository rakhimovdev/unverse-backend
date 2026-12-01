const test = require("node:test");
const assert = require("node:assert/strict");
const {
    applySegmentation,
    numberLines,
    validateSegmentation
} = require("../services/testImportSegmenter");
const { extractTestFromFile } = require("../services/testImportService");

const setMode = (t, mode) => {
    const previous = process.env.AI_SEGMENTER;
    process.env.AI_SEGMENTER = mode;
    t.after(() => {
        if (previous === undefined) delete process.env.AI_SEGMENTER;
        else process.env.AI_SEGMENTER = previous;
    });
};

const sourceForReading = ({ headings = true, passages = 3, repeatedHeader = false } = {}) => {
    const sections = [];
    for (let number = 1; number <= passages; number += 1) {
        const from = number === 1 ? 1 : number === 2 ? 14 : 27;
        const to = number === passages && passages < 3 || number === 3
            ? 40
            : from + 12;
        const lines = [];
        if (headings) lines.push(`READING PASSAGE ${number}: Coastal topic ${number}`);
        lines.push(`Title ${number}: Coastal research`);
        const articleWords = Array.from({ length: 160 }, (_, index) => `article${number}word${index}`);
        if (number === 1 && repeatedHeader) {
            lines.push(articleWords.slice(0, 80).join(" "));
            lines.push("Cambridge IELTS 18 - Reading");
            lines.push(articleWords.slice(80).join(" "));
        } else {
            lines.push(articleWords.join(" "));
        }
        lines.push(`Questions ${from}-${to}`);
        lines.push(`${from} Which detail is stated in passage ${number}?`);
        sections.push(lines.join("\n"));
    }
    return sections.join("\n\n") + "\n\nAnswers\n1 A";
};

const lineNo = (lines, includes) =>
    lines.find(({ text }) => text.includes(includes))?.no;

const segmentationFor = (text, { overlapping = false, wrongAnchor = false } = {}) => {
    const { lines } = numberLines(text);
    const passages = [];
    for (let number = 1; number <= 3; number += 1) {
        const from = number === 1 ? 1 : number === 2 ? 14 : 27;
        const to = number === 3 ? 40 : from + 12;
        const titleLine = lines.find(({ text: line }) =>
            line === `Title ${number}: Coastal research`
        )?.no;
        const bodyStartLine = lines.find(
            ({ no, text: line }) => no > titleLine && line.includes(`article${number}word0`)
        )?.no;
        const bodyEndLine = lineNo(lines, `article${number}word159`);
        const blockStart = lineNo(lines, `Questions ${from}-${to}`);
        const blockEnd = lineNo(lines, `${from} Which detail`);
        passages.push({
            number,
            titleLine,
            bodyStartLine: overlapping && number === 2
                ? lineNo(lines, "article1word0")
                : bodyStartLine,
            bodyEndLine,
            transcriptStartLine: null,
            transcriptEndLine: null,
            questionBlocks: [{
                startLine: blockStart,
                endLine: blockEnd,
                fromQuestion: wrongAnchor && number === 2 ? from - 1 : from,
                toQuestion: to
            }]
        });
    }
    return {
        kind: "reading",
        passages,
        answerKey: {
            startLine: lineNo(lines, "Answers"),
            endLine: lines.length
        },
        ignoredRanges: [],
        confidence: "high",
        problems: []
    };
};

const questionResponse = (requestText) => {
    const match = requestText.match(/BLOCK RANGE: (\d+)[–-](\d+)/);
    const from = Number(match?.[1]);
    const to = Number(match?.[2]);
    return {
        groups: [{
            instruction: "Answer the questions below.",
            kind: "short_answer",
            wordLimit: null,
            options: null,
            reusable: null,
            max: null,
            example: null,
            items: Array.from({ length: to - from + 1 }, (_, index) => ({
                number: from + index,
                stem: `Question ${from + index}?`,
                options: null
            }))
        }]
    };
};

test("numberLines keeps blank-line offsets and emits numbered source text", () => {
    const numbered = numberLines(" first\r\n\r\n second\n");

    assert.deepEqual(numbered.lines.map(({ no, text, blankBefore }) => ({
        no,
        text,
        blankBefore
    })), [
        { no: 1, text: " first", blankBefore: 0 },
        { no: 2, text: " second", blankBefore: 1 }
    ]);
    assert.equal(numbered.numberedText, "L0001|  first\nL0002|  second");
});

test("clean Cambridge-style Reading uses regex without a segmenter call", async (t) => {
    setMode(t, "auto");
    const segmentationCalls = [];
    const result = await extractTestFromFile(
        { text: sourceForReading() },
        {
            model: "test-model",
            adapter: async ({ text }) => {
                if (text.startsWith("TEST KIND:")) segmentationCalls.push(text);
                return JSON.stringify(questionResponse(text));
            }
        }
    );

    assert.equal(segmentationCalls.length, 0);
    assert.equal(result.passages.length, 3);
});

test("AI segmentation handles a cover, repeated header, and missing passage headings", async (t) => {
    setMode(t, "auto");
    const previousDebug = process.env.AI_IMPORT_DEBUG;
    process.env.AI_IMPORT_DEBUG = "true";
    t.after(() => {
        if (previousDebug === undefined) delete process.env.AI_IMPORT_DEBUG;
        else process.env.AI_IMPORT_DEBUG = previousDebug;
    });
    const text = `Cover page
Contents page
${sourceForReading({ headings: false, repeatedHeader: true })}`;
    const segmentation = segmentationFor(text);
    const calls = [];
    const result = await extractTestFromFile(
        { text },
        {
            model: "test-model",
            adapter: async (request) => {
                calls.push(request);
                if (request.text.startsWith("TEST KIND:")) {
                    const numberedLines = numberLines(text).lines;
                    return JSON.stringify({
                        ...segmentation,
                        ignoredRanges: [
                            {
                                startLine: lineNo(numberedLines, "Cover page"),
                                endLine: lineNo(numberedLines, "Contents page"),
                                reason: "cover page"
                            },
                            {
                                startLine: lineNo(numberedLines, "Cambridge IELTS 18"),
                                endLine: lineNo(numberedLines, "Cambridge IELTS 18"),
                                reason: "repeated page header"
                            }
                        ]
                    });
                }
                return JSON.stringify(questionResponse(request.text));
            }
        }
    );

    assert.equal(calls.filter(({ text: prompt }) => prompt.startsWith("TEST KIND:")).length, 1);
    assert.equal(result.passages.length, 3);
    assert.doesNotMatch(result.passages[0].readingHtml, /Cambridge IELTS 18/);
    assert.equal(result.passages[0].title, "Title 1: Coastal research");
    assert.equal(result.diagnostics.segmentation.strategy, "ai");
    assert.equal(result.diagnostics.segmentation.passages[0].bodyWords, 160);
    assert.ok(result.diagnostics.segmentation.passages[0].blocks[0].startLine > 0);
});

test("overlapping AI line ranges trigger one corrective retry", async (t) => {
    setMode(t, "always");
    const text = sourceForReading({ headings: false });
    let segmentCalls = 0;
    let usage;
    const result = await extractTestFromFile(
        { text },
        {
            model: "test-model",
            adapter: async (request) => {
                if (request.text.startsWith("TEST KIND:")) {
                    segmentCalls += 1;
                    return {
                        content: JSON.stringify(
                            segmentationFor(text, { overlapping: segmentCalls === 1 })
                        ),
                        usage: { prompt_tokens: 3, completion_tokens: 1 }
                    };
                }
                return {
                    content: JSON.stringify(questionResponse(request.text)),
                    usage: { prompt_tokens: 1, completion_tokens: 1 }
                };
            },
            onUsage: (total) => {
                usage = total;
            }
        }
    );

    assert.equal(segmentCalls, 2);
    assert.equal(result.passages.length, 3);
    assert.deepEqual(usage, { prompt_tokens: 9, completion_tokens: 5 });
});

test("wrong question anchors retry, then fall back to regex with a warning", async (t) => {
    setMode(t, "always");
    const text = sourceForReading();
    let segmentCalls = 0;
    const result = await extractTestFromFile(
        { text },
        {
            model: "test-model",
            adapter: async (request) => {
                if (request.text.startsWith("TEST KIND:")) {
                    segmentCalls += 1;
                    return JSON.stringify(segmentationFor(text, { wrongAnchor: true }));
                }
                return JSON.stringify(questionResponse(request.text));
            }
        }
    );

    assert.equal(segmentCalls, 2);
    assert.equal(result.passages.length, 3);
    assert.ok(result.warnings.some((warning) => /Passage ajratish aniq emas/.test(warning)));
});

test("a configured segmenter fallback model is used after the corrective retry", async (t) => {
    setMode(t, "always");
    const previousFallback = process.env.AI_MODEL_FALLBACK;
    const previousDebug = process.env.AI_IMPORT_DEBUG;
    process.env.AI_MODEL_FALLBACK = "backup-model";
    process.env.AI_IMPORT_DEBUG = "true";
    t.after(() => {
        if (previousFallback === undefined) delete process.env.AI_MODEL_FALLBACK;
        else process.env.AI_MODEL_FALLBACK = previousFallback;
        if (previousDebug === undefined) delete process.env.AI_IMPORT_DEBUG;
        else process.env.AI_IMPORT_DEBUG = previousDebug;
    });
    const text = sourceForReading({ headings: false });
    const segmentModels = [];
    const result = await extractTestFromFile(
        { text },
        {
            model: "test-model",
            adapter: async (request) => {
                if (request.text.startsWith("TEST KIND:")) {
                    segmentModels.push(request.model);
                    return JSON.stringify(segmentationFor(text, {
                        wrongAnchor: request.model !== "backup-model"
                    }));
                }
                return JSON.stringify(questionResponse(request.text));
            }
        }
    );

    assert.deepEqual(segmentModels, ["test-model", "test-model", "backup-model"]);
    assert.equal(result.diagnostics.segmentation.strategy, "ai+fallback-model");
});

test("Listening segmentation slices PART question blocks and transcript lines", async (t) => {
    setMode(t, "always");
    const text = `PART 1
Questions 1-10
Question content
TRANSCRIPT
Spoken words from the first part.
PART 2
Questions 11-20
Question content
PART 3
Questions 21-30
Question content
PART 4
Questions 31-40
Question content`;
    const { lines } = numberLines(text);
    const get = (needle) => lineNo(lines, needle);
    const segmentation = {
        kind: "listening",
        passages: [1, 2, 3, 4].map((number) => {
            const from = (number - 1) * 10 + 1;
            const heading = get(`Questions ${from}-${from + 9}`);
            const end = get(`Question content`);
            return {
                number,
                titleLine: null,
                bodyStartLine: null,
                bodyEndLine: null,
                transcriptStartLine: number === 1 ? get("Spoken words") : null,
                transcriptEndLine: number === 1 ? get("Spoken words") : null,
                questionBlocks: [{
                    startLine: heading,
                    endLine: number === 1 ? end : heading + 1,
                    fromQuestion: from,
                    toQuestion: from + 9
                }]
            };
        }),
        answerKey: null,
        ignoredRanges: [],
        confidence: "high",
        problems: []
    };
    const problems = validateSegmentation(lines, segmentation, "listening");

    assert.deepEqual(problems, []);
    const split = applySegmentation(lines, segmentation);
    assert.equal(split.parts.length, 4);
    assert.equal(split.parts[0].transcript, "Spoken words from the first part.");
    assert.equal(split.parts[0].blocks[0].range.from, 1);
    const result = await extractTestFromFile(
        { text },
        {
            module: "listening",
            model: "test-model",
            adapter: async (request) => request.text.startsWith("TEST KIND:")
                ? JSON.stringify(segmentation)
                : JSON.stringify(questionResponse(request.text))
        }
    );
    assert.equal(result.parts.length, 4);
    assert.match(result.parts[0].transcript, /Spoken words from the first part/);
});

test("two detected passages produce a visible partial-import warning", async (t) => {
    setMode(t, "off");
    const text = sourceForReading({ passages: 2 });
    const result = await extractTestFromFile(
        { text },
        {
            model: "test-model",
            adapter: async ({ text: prompt }) => JSON.stringify(questionResponse(prompt))
        }
    );

    assert.equal(result.passages.length, 2);
    assert.ok(result.warnings.some((warning) => /Faqat 2 ta passage/.test(warning)));
});

test("out-of-range segmentation line references are rejected", () => {
    const text = sourceForReading();
    const { lines } = numberLines(text);
    const invalid = segmentationFor(text);
    invalid.passages[0].bodyEndLine = lines.length + 1;

    assert.ok(
        validateSegmentation(lines, invalid, "reading").some((problem) =>
            /outside the source/.test(problem)
        )
    );
});
