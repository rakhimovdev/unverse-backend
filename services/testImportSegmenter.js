const Ajv = require("ajv");
const { unwrapHardWrappedText } = require("./testImportSplit");
const {
    SEGMENTER_SYSTEM_PROMPT,
    TEST_IMPORT_SEGMENTATION_SCHEMA
} = require("./testImportSegmenterPrompts");

const ajv = new Ajv({ allErrors: true });
const validateSchema = ajv.compile(TEST_IMPORT_SEGMENTATION_SCHEMA);
const QUESTION_HEADING =
    /^\s*Questions?\s+(\d+)(?:\s*(?:[\u2013\u2014-]|to)\s*(\d+)|\s+and\s+(\d+))?\b/i;
const IGNORE_PREFIX = "Warning:";

const numberLines = (text) => {
    const sourceLines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const lines = [];
    let blankBefore = 0;
    sourceLines.forEach((line, index) => {
        if (!line.trim()) {
            blankBefore += 1;
            return;
        }
        lines.push({
            no: lines.length + 1,
            text: line,
            blankBefore,
            sourceLine: index + 1
        });
        blankBefore = 0;
    });
    return {
        lines,
        numberedText: lines
            .map(({ no, text: line }) => `L${String(no).padStart(4, "0")}| ${line}`)
            .join("\n")
    };
};

const segmentWithAi = async ({ lines, module, adapter, model, correction }) => {
    const numberedText = lines
        .map(({ no, text }) => `L${String(no).padStart(4, "0")}| ${text}`)
        .join("\n");
    const prompt = [
        `TEST KIND: ${module}`,
        "NUMBERED SOURCE:",
        numberedText,
        correction || ""
    ].filter(Boolean).join("\n\n");
    const output = await adapter({
        text: prompt,
        model,
        temperature: 0,
        systemPrompt: SEGMENTER_SYSTEM_PROMPT,
        responseSchema: TEST_IMPORT_SEGMENTATION_SCHEMA,
        schemaName: "ielts_test_segmentation"
    });
    const content = output && typeof output === "object" ? output.content : output;
    try {
        const parsed = typeof content === "string" ? JSON.parse(content) : content;
        return { segmentation: parsed, usage: output?.usage || null };
    } catch (error) {
        if (error instanceof SyntaxError) error.usage = output?.usage || null;
        throw error;
    }
};

const getLine = (lines, no) => lines.find((line) => line.no === no);

const parseHeadingRange = (line) => {
    const match = String(line || "").match(QUESTION_HEADING);
    if (!match) return null;
    return {
        from: Number(match[1]),
        to: Number(match[2] || match[3] || match[1])
    };
};

const countWords = (text) => (String(text || "").match(/\S+/g) || []).length;
const getTitleText = (line) =>
    String(line || "")
        .replace(
            /^\s*(?:READING\s+)?(?:PASSAGE|SECTION|TEXT)\s*(?:[1-4]|ONE|TWO|THREE|FOUR)\b(?:\s*[:.\u2013\u2014-]\s*)?/i,
            ""
        )
        .trim();
const isStructuralLine = (text) =>
    /^\s*(?:You should spend\b|You will hear\b|Read the passage\b|Answer the questions\b|Complete the following\b|Choose\b|Label\b|Instructions?\b|(?:READING\s+)?(?:PASSAGE|SECTION|PART|TEXT)\s*(?:[1-4]|ONE|TWO|THREE|FOUR)\b|(?:TRANSCRIPT|AUDIO SCRIPT|SCRIPT)\b|END OF TEST\b)/i.test(
        String(text || "")
    );

const validateSegmentation = (lines, segmentation, module) => {
    const problems = [];
    const add = (message) => problems.push(message);
    if (!validateSchema(segmentation)) {
        add(`Invalid segmentation schema: ${ajv.errorsText(validateSchema.errors)}.`);
        return problems;
    }
    if (segmentation.kind !== module) add(`Segmentation kind must be ${module}.`);
    const allRanges = [];
    const pushRange = (label, startLine, endLine) => {
        if (!getLine(lines, startLine) || !getLine(lines, endLine)) {
            add(`${label} references a line number outside the source.`);
            return;
        }
        if (startLine > endLine) {
            add(`${label} starts after it ends.`);
            return;
        }
        allRanges.push({ label, startLine, endLine });
    };

    segmentation.passages.forEach((passage, index) => {
        if (passage.number !== index + 1) {
            add("Passage/part numbers must be sequential starting at 1.");
        }
        if (!passage.questionBlocks.length) {
            add(`Passage/part ${passage.number} has no question blocks.`);
        }
        if (passage.titleLine !== null) {
            if (!getLine(lines, passage.titleLine)) {
                add(`Passage ${passage.number} title references a line number outside the source.`);
            }
        }
        if (module === "reading") {
            if (
                passage.transcriptStartLine !== null ||
                passage.transcriptEndLine !== null
            ) {
                add(`Reading passage ${passage.number} must not define a transcript range.`);
            }
            if (passage.bodyStartLine === null || passage.bodyEndLine === null) {
                add(`Passage ${passage.number} has no body range.`);
            } else {
                pushRange(`Passage ${passage.number} body`, passage.bodyStartLine, passage.bodyEndLine);
                const bodyText = getRangeText(lines, passage.bodyStartLine, passage.bodyEndLine, segmentation.ignoredRanges);
                const bodyWords = countWords(bodyText);
                if (bodyWords < 150) {
                    add(`Passage ${passage.number} body has only ${bodyWords} words; at least 150 are required.`);
                } else if (bodyWords > 3500) {
                    add(`${IGNORE_PREFIX} Passage ${passage.number} has more than 3500 words.`);
                }
            }
        } else {
            if (passage.titleLine !== null) {
                add(`Listening part ${passage.number} must not define a title line.`);
            }
            if (passage.bodyStartLine !== null || passage.bodyEndLine !== null) {
                add(`Listening part ${passage.number} must not define a body range.`);
            }
            if (
                (passage.transcriptStartLine === null) !==
                (passage.transcriptEndLine === null)
            ) {
                add(`Part ${passage.number} transcript range must have both boundaries or be null.`);
            } else if (passage.transcriptStartLine !== null) {
                pushRange(
                    `Part ${passage.number} transcript`,
                    passage.transcriptStartLine,
                    passage.transcriptEndLine
                );
            }
        }
        passage.questionBlocks.forEach((block, blockIndex) => {
            const label = `Passage/part ${passage.number} question block ${blockIndex + 1}`;
            pushRange(label, block.startLine, block.endLine);
            if (block.startLine <= block.endLine) {
                const anchor = getLine(lines, block.startLine);
                const actual = parseHeadingRange(anchor?.text);
                if (!actual) {
                    add(`${label} start line does not match a Questions heading.`);
                } else if (
                    actual.from !== block.fromQuestion ||
                    actual.to !== block.toQuestion
                ) {
                    add(`${label} question numbers do not match its heading.`);
                }
            }
            if (block.fromQuestion > block.toQuestion) {
                add(`${label} starts after its final question.`);
            }
        });
    });

    segmentation.ignoredRanges.forEach((range, index) => {
        pushRange(`Ignored range ${index + 1}`, range.startLine, range.endLine);
    });
    if (segmentation.answerKey) {
        pushRange(
            "Answer key",
            segmentation.answerKey.startLine,
            segmentation.answerKey.endLine
        );
    }
    const contentRanges = allRanges.filter(({ label }) => !label.startsWith("Ignored"));
    contentRanges.sort((left, right) => left.startLine - right.startLine);
    for (let index = 1; index < contentRanges.length; index += 1) {
        if (contentRanges[index].startLine <= contentRanges[index - 1].endLine) {
            add(`${contentRanges[index].label} overlaps ${contentRanges[index - 1].label}.`);
        }
    }
    const questionBlocks = segmentation.passages.flatMap((passage) =>
        passage.questionBlocks.map((block) => ({ ...block, passage: passage.number }))
    ).sort((left, right) => left.startLine - right.startLine);
    let expectedQuestion = 1;
    questionBlocks.forEach((block) => {
        if (block.fromQuestion !== expectedQuestion) {
            add(`Question numbering must continue at ${expectedQuestion}, not ${block.fromQuestion}.`);
        }
        expectedQuestion = block.toQuestion + 1;
    });
    if (questionBlocks.length && expectedQuestion !== 41) {
        add(`${IGNORE_PREFIX} Question numbering ends at ${expectedQuestion - 1}, not 40.`);
    }
    if (module === "reading" && segmentation.passages.length !== 3) {
        add(`Reading segmentation must contain exactly 3 passages; found ${segmentation.passages.length}.`);
    }
    if (module === "listening" && segmentation.passages.length < 4) {
        add(`${IGNORE_PREFIX} Listening segmentation found ${segmentation.passages.length} of 4 parts.`);
    } else if (module === "listening" && segmentation.passages.length > 4) {
        add("Listening segmentation must contain no more than 4 parts.");
    }
    if (module === "reading") {
        segmentation.passages.forEach((passage) => {
            const firstBlock = passage.questionBlocks[0];
            if (
                firstBlock &&
                passage.bodyEndLine !== null &&
                passage.bodyEndLine >= firstBlock.startLine
            ) {
                add(`Passage ${passage.number} body must end before its first question block.`);
            }
        });
    }
    if (segmentation.answerKey && questionBlocks.length) {
        const lastBlock = questionBlocks[questionBlocks.length - 1];
        if (segmentation.answerKey.startLine <= lastBlock.endLine) {
            add("The answer key must start after the last question block.");
        }
    }
    const accountedLines = new Set();
    const accountRange = (startLine, endLine) => {
        if (Number.isInteger(startLine) && Number.isInteger(endLine) && startLine <= endLine) {
            lines.forEach(({ no }) => {
                if (no >= startLine && no <= endLine) accountedLines.add(no);
            });
        }
    };
    segmentation.passages.forEach((passage) => {
        if (passage.titleLine !== null) accountedLines.add(passage.titleLine);
        accountRange(passage.bodyStartLine, passage.bodyEndLine);
        accountRange(passage.transcriptStartLine, passage.transcriptEndLine);
        passage.questionBlocks.forEach((block) =>
            accountRange(block.startLine, block.endLine)
        );
    });
    segmentation.ignoredRanges.forEach((range) =>
        accountRange(range.startLine, range.endLine)
    );
    if (segmentation.answerKey) {
        accountRange(segmentation.answerKey.startLine, segmentation.answerKey.endLine);
    }
    lines.forEach((line) => {
        if (!accountedLines.has(line.no) && !isStructuralLine(line.text)) {
            add(`Source line ${line.no} is not assigned to a section or ignored range.`);
        }
    });
    return problems;
};

const isIgnored = (lineNo, ignoredRanges) =>
    ignoredRanges.some(
        ({ startLine, endLine }) => lineNo >= startLine && lineNo <= endLine
    );

const getRangeText = (lines, startLine, endLine, ignoredRanges = []) => {
    const selected = lines.filter(
        ({ no }) =>
            no >= startLine &&
            no <= endLine &&
            !isIgnored(no, ignoredRanges)
    );
    if (!selected.length) return "";
    let output = "";
    let previous;
    selected.forEach((line) => {
        if (previous) {
            const skippedLine = line.no > previous.no + 1;
            const blanks = Math.min(line.blankBefore, 2);
            output += (skippedLine ? "\n\n" : "\n".repeat(blanks + 1));
        }
        output += line.text;
        previous = line;
    });
    return unwrapHardWrappedText(output);
};

const applySegmentation = (lines, segmentation) => {
    const ignoredRanges = segmentation.ignoredRanges || [];
    const answerKeyText = segmentation.answerKey
        ? getRangeText(
            lines,
            segmentation.answerKey.startLine,
            segmentation.answerKey.endLine,
            []
        )
        : "";
    if (segmentation.kind === "listening") {
        return {
            parts: segmentation.passages.map((passage) => ({
                number: passage.number,
                title: `PART ${passage.number}`,
                text: passage.questionBlocks.length
                    ? getRangeText(
                        lines,
                        passage.questionBlocks[0].startLine,
                        passage.questionBlocks[passage.questionBlocks.length - 1].endLine,
                        ignoredRanges
                    )
                    : "",
                blocks: passage.questionBlocks.map((block) => ({
                    range: { from: block.fromQuestion, to: block.toQuestion },
                    text: getRangeText(lines, block.startLine, block.endLine, ignoredRanges)
                })),
                transcript:
                    passage.transcriptStartLine === null
                        ? null
                        : getRangeText(
                            lines,
                            passage.transcriptStartLine,
                            passage.transcriptEndLine,
                            ignoredRanges
                        )
            })),
            answerKeyText,
            warnings: [],
            headingsFound: [],
            mergedSections: []
        };
    }
    return {
        passages: segmentation.passages.map((passage) => ({
            number: passage.number,
            title: passage.titleLine
                ? getTitleText(getLine(lines, passage.titleLine)?.text)
                : "",
            bodyText:
                passage.bodyStartLine === null
                    ? ""
                    : getRangeText(
                        lines,
                        passage.bodyStartLine,
                        passage.bodyEndLine,
                        ignoredRanges
                    ),
            blocks: passage.questionBlocks.map((block) => {
                const text = getRangeText(lines, block.startLine, block.endLine, ignoredRanges);
                return {
                    range: { from: block.fromQuestion, to: block.toQuestion },
                    text
                };
            })
        })),
        answerKeyText,
        warnings: [],
        headingsFound: [],
        mergedSections: []
    };
};

module.exports = {
    applySegmentation,
    countWords,
    numberLines,
    segmentWithAi,
    validateSegmentation
};
