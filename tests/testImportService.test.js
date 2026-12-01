const test = require("node:test");
const assert = require("node:assert/strict");
const mammoth = require("mammoth");
process.env.AI_SEGMENTER = "off";
const { numberLines } = require("../services/testImportSegmenter");
const {
    extractTestFromFile,
    prepareTestFile,
    TestImportError
} = require("../services/testImportService");

const promptRange = (text) => {
    const match = text.match(/BLOCK RANGE: (\d+)[–-](\d+)/);
    return { from: Number(match[1]), to: Number(match[2]) };
};

const promptKind = (text) =>
    text.match(/TYPE HINT: ([\w]+)/)?.[1] || "short_answer";

const blockResponse = (text, { kind = promptKind(text), missing = [] } = {}) => {
    const range = promptRange(text);
    const numbers = kind === "mcq_multi"
        ? [range.from]
        : Array.from(
            { length: range.to - range.from + 1 },
            (_, index) => range.from + index
        ).filter((number) => !missing.includes(number));
    return {
        groups: [{
            instruction: "Answer the questions below.",
            kind,
            wordLimit: null,
            options: kind === "mcq"
                ? null
                : kind === "matching_headings"
                    ? [{ label: "i", text: "A beginning" }, { label: "ii", text: "A discovery" }]
                    : null,
            reusable: kind.startsWith("matching") ? false : null,
            max: kind === "mcq_multi" ? 2 : null,
            example: null,
            items: numbers.map((number) => ({
                number,
                stem: `Question ${number}?`,
                options: kind === "mcq" ? ["North", "South", "East", "West"] : null
            }))
        }]
    };
};

const makeReadingSource = () => `READING PASSAGE 1: First title
The first passage body.

Questions 1-1
Choose the correct letter, A, B, C or D.
1 Which direction?

READING PASSAGE 2: Second title
The second passage body.

Questions 14-14
Do the following statements agree with the information given?
14 The building is old.

READING PASSAGE 3: Third title
The third passage body.

Questions 27-27
Answer the questions below.
27 Where was it built?

Answers:
1 c
14 T
27 Old Town`;

test("block extraction uses source text, parses answer keys, and aggregates usage", async () => {
    const calls = [];
    let usage;
    const result = await extractTestFromFile(
        { text: makeReadingSource() },
        {
            model: "test-model",
            adapter: async (request) => {
                calls.push(request.text);
                return {
                    content: JSON.stringify(blockResponse(request.text)),
                    usage: { prompt_tokens: 2, completion_tokens: 1 }
                };
            },
            onUsage: (total) => {
                usage = total;
            }
        }
    );

    assert.equal(result.passages.length, 3);
    assert.equal(calls.length, 3);
    assert.equal(result.passages[0].readingHtml, "<p><strong>First title</strong></p><p>The first passage body.</p>");
    assert.equal(result.passages[0].groups[0].kind, "mcq");
    assert.equal(result.passages[0].groups[0].items[0].answer, "C");
    assert.equal(result.passages[1].groups[0].items[0].answer, "True");
    assert.equal(result.passages[2].groups[0].items[0].answer, "Old Town");
    assert.deepEqual(usage, { prompt_tokens: 6, completion_tokens: 3 });
    assert.ok(!result.warnings.some((warning) => /answer key not found/i.test(warning)));
});

test("passage formatting retains nested lists and tabular rows", async () => {
    const source = `READING PASSAGE 1: First title
The first passage body.
- Item one
  - Nested item
1. Numbered item
Item\tCost
Book\tFive pounds

Questions 1-1
Answer the questions below.
1 What is listed?

READING PASSAGE 2: Second title
The second passage body.
Questions 14-14
Answer the questions below.
14 What is described?

READING PASSAGE 3: Third title
The third passage body.
Questions 27-27
Answer the questions below.
27 What is discussed?`;
    const result = await extractTestFromFile(
        { text: source },
        {
            model: "test-model",
            adapter: async ({ text }) => JSON.stringify(blockResponse(text))
        }
    );
    const readingHtml = result.passages[0].readingHtml;

    assert.match(
        readingHtml,
        /<ul><li>Item one<ul><li>Nested item<\/li><\/ul><\/li><\/ul>/
    );
    assert.match(readingHtml, /<ol><li>Numbered item<\/li><\/ol>/);
    assert.match(
        readingHtml,
        /<table><tbody><tr><td>Item<\/td><td>Cost<\/td><\/tr><tr><td>Book<\/td><td>Five pounds<\/td><\/tr><\/tbody><\/table>/
    );
});

test("a missing question retries once and reports the incomplete block", async () => {
    const source = `READING PASSAGE 1: First
First body.
Questions 1-1
Answer the questions below.
1 First question

READING PASSAGE 2: Test
Passage body.

Questions 14-16
Answer the questions below.
14 First
15 Missing
16 Last

READING PASSAGE 3: Third
Third body.
Questions 27-27
Answer the questions below.
27 Final question`;
    const calls = [];
    const result = await extractTestFromFile(
        { text: source },
        {
            model: "test-model",
            adapter: async ({ text }) => {
                calls.push(text);
                return JSON.stringify(
                    blockResponse(text, {
                        missing: text.includes("BLOCK RANGE: 14–16") ? [15] : []
                    })
                );
            }
        }
    );

    assert.equal(calls.length, 4);
    assert.equal(
        calls.filter((text) => text.includes("Missing question numbers: 15.")).length,
        1
    );
    assert.ok(
        result.warnings.some((warning) =>
            /Savol 15 topilmadi.*Passage 2, blok 14-16/.test(warning)
        )
    );
    assert.deepEqual(
        result.passages[1].groups[0].items.map(({ number }) => number),
        [14, 16]
    );
});

test("a fallback model is used after a failed question-coverage retry", async (t) => {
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
    let calls = 0;
    const result = await extractTestFromFile(
        {
            text: `READING PASSAGE 1: First
First body.
Questions 1-1
Answer the questions below.
1 First question

READING PASSAGE 2: Test
Passage body.

Questions 14-16
Answer the questions below.
14 First
15 Missing
16 Last

READING PASSAGE 3: Third
Third body.
Questions 27-27
Answer the questions below.
27 Final question`
        },
        {
            model: "test-model",
            adapter: async ({ text }) => {
                calls += 1;
                return JSON.stringify(
                    blockResponse(text, {
                        missing: text.includes("BLOCK RANGE: 14–16") ? [15] : []
                    })
                );
            }
        }
    );

    assert.equal(calls, 5);
    assert.equal(result.diagnostics.passages[1].blocks[0].retried, true);
    assert.equal(result.diagnostics.passages[1].blocks[0].escalated, true);
    assert.ok(result.warnings.some((warning) => /Savol 15 topilmadi/.test(warning)));
});

test("a split without three explicit passage identifiers is rejected before AI extraction", async () => {
    let calls = 0;
    await assert.rejects(
        extractTestFromFile(
            {
                text: `READING PASSAGE 1: First title
First passage body.
Questions 1-1
Answer the questions below.
1 Question?
Questions 14-14
14 Question?`
            },
            {
                model: "test-model",
                adapter: async () => {
                    calls += 1;
                    return JSON.stringify({ groups: [] });
                }
            }
        ),
        (error) =>
            error instanceof TestImportError &&
            error.statusCode === 422 &&
            /explicitly numbered passages 1, 2, and 3/.test(error.message)
    );
    assert.equal(calls, 0);
});

test("AI passage segmentation runs before question extraction when headings are ambiguous", async () => {
    const sectionSources = [
        { title: "Coastal", from: 1, to: 13 },
        { title: "Mountain", from: 14, to: 26 },
        { title: "Ocean", from: 27, to: 40 }
    ];
    const source = `IELTS Reading\n` + sectionSources.map(({ title, from, to }) =>
        `${title} title\n${Array(160).fill(`${title.toLowerCase()}word`).join(" ")}\nQuestions ${from}-${to}\n${from} What is described?`
    ).join("\n\n");
    const { lines } = numberLines(source);
    const findLine = (text) => lines.find(({ text: line }) => line === text)?.no;
    const segmentation = {
        kind: "reading",
        passages: sectionSources.map(({ title, from, to }, index) => {
            const titleLine = findLine(`${title} title`);
            const bodyStartLine = lines.find(({ no, text: line }) =>
                no > titleLine && line.startsWith(`${title.toLowerCase()}word`)
            ).no;
            const bodyEndLine = lines.find(({ text: line }) =>
                line.endsWith(`${title.toLowerCase()}word`)
            )?.no || bodyStartLine;
            const startLine = findLine(`Questions ${from}-${to}`);
            return {
                number: index + 1,
                titleLine,
                bodyStartLine,
                bodyEndLine,
                transcriptStartLine: null,
                transcriptEndLine: null,
                questionBlocks: [{
                    startLine,
                    endLine: startLine + 1,
                    fromQuestion: from,
                    toQuestion: to
                }]
            };
        }),
        answerKey: null,
        ignoredRanges: [{
            startLine: findLine("IELTS Reading"),
            endLine: findLine("IELTS Reading"),
            reason: "document title"
        }],
        confidence: "high",
        problems: []
    };
    const calls = [];
    const result = await extractTestFromFile(
        { text: source, forceSegmentation: true },
        {
            model: "test-model",
            adapter: async (request) => {
                calls.push(request.text);
                if (request.text.startsWith("TEST KIND:")) {
                    return JSON.stringify(segmentation);
                }
                return JSON.stringify(
                    blockResponse(request.text, { kind: "short_answer" })
                );
            }
        }
    );

    assert.equal(result.passages.length, 3);
    assert.deepEqual(
        result.passages.map((passage) => passage.number),
        [1, 2, 3]
    );
    assert.equal(calls.filter((text) => !text.includes("BLOCK RANGE:")).length, 1);
});

test("high-confidence type hints override the model kind", async () => {
    const result = await extractTestFromFile(
        {
            text: `READING PASSAGE 1: Title
Body.

Questions 1-1
Choose the correct letter, A, B, C or D.
1 Which answer?

READING PASSAGE 2: Second
Second body.
Questions 14-14
14 Answer?

READING PASSAGE 3: Third
Third body.
Questions 27-27
27 Answer?`
        },
        {
            model: "test-model",
            adapter: async ({ text }) =>
                JSON.stringify(blockResponse(text, { kind: "short_answer" }))
        }
    );

    assert.equal(result.passages[0].groups[0].kind, "mcq");
    assert.ok(result.warnings.some((warning) => /rule hint mcq was used/.test(warning)));
});

test("completion layouts are deterministic and preserve nested bullets and numbered gaps", async () => {
    const source = `READING PASSAGE 1: Archive records
Historical source material.

Questions 1-4
Complete the notes below. Use NO MORE THAN TWO WORDS.
Historical sources:
• The first archive records 1 .........
  – A later handwritten reference …… 2
• The final document [3] ________
• A final note (4) .......

READING PASSAGE 2: Field research
Second passage text.
Questions 14-14
14 Answer the question.

READING PASSAGE 3: Survey findings
Third passage text.
Questions 27-27
27 Answer the question.`;
    const result = await extractTestFromFile(
        { text: source },
        {
            model: "test-model",
            adapter: async ({ text }) =>
                JSON.stringify(
                    blockResponse(text, {
                        kind: text.includes("Complete the notes below")
                            ? "note_completion"
                            : "short_answer"
                    })
                )
        }
    );
    const layout = result.passages[0].groups[0].layout;

    assert.match(layout, /<p><strong>Historical sources:<\/strong><\/p>/);
    assert.match(layout, /<ul><li>The first archive records \[\[1\]\]/);
    assert.match(layout, /<ul><li>A later handwritten reference \[\[2\]\]/);
    assert.match(layout, /<li>The final document \[\[3\]\]<\/li>/);
    assert.match(layout, /<li>A final note \[\[4\]\]<\/li>/);
    assert.equal((layout.match(/\[\[(?:1|2|3|4)\]\]/g) || []).length, 4);
    assert.doesNotMatch(layout, /\.{3,}|_{3,}|…+/);
});

test("table-completion layouts preserve tabular source rows", async () => {
    const source = `READING PASSAGE 1: Archive
Table source text.

Questions 1-1
Complete the table below. ONE WORD ONLY
Item\tCost
Book\t(1)

READING PASSAGE 2: Field work
Second passage text.
Questions 14-14
14 Answer the question.

READING PASSAGE 3: Survey
Third passage text.
Questions 27-27
27 Answer the question.`;
    const result = await extractTestFromFile(
        { text: source },
        {
            model: "test-model",
            adapter: async ({ text }) =>
                JSON.stringify(
                    blockResponse(text, {
                        kind: text.includes("Complete the table below")
                            ? "table_completion"
                            : "short_answer"
                    })
                )
        }
    );

    assert.match(
        result.passages[0].groups[0].layout,
        /<table><tbody><tr><td>Item<\/td><td>Cost<\/td><\/tr><tr><td>Book<\/td><td>\[\[1\]\]<\/td><\/tr><\/tbody><\/table>/
    );
});

test("Listening extracts form and map blocks while retaining transcript text", async () => {
    const source = `PART 1
Questions 1-1
Complete the form below. ONE WORD ONLY
Name: (1)

Questions 2-2
Label the map below.
2 .......
TRANSCRIPT
The visitor gives a name and a location.
PART 2
Questions 11-11
Answer the questions below.
11 What is shown?`;
    const result = await extractTestFromFile(
        { text: source },
        {
            module: "listening",
            model: "test-model",
            adapter: async ({ text }) =>
                JSON.stringify(blockResponse(text))
        }
    );

    assert.equal(result.parts.length, 2);
    assert.deepEqual(
        result.parts[0].groups.map(({ kind }) => kind),
        ["form_completion", "plan_map_labelling"]
    );
    assert.equal(result.parts[0].groups[0].wordLimit, "ONE WORD ONLY");
    assert.match(result.parts[0].groups[0].layout, /Name: \[\[1\]\]/);
    assert.match(result.parts[0].transcript, /visitor gives a name/);
});

test("fallback validates the unified response and returns three Reading passages", async () => {
    let calls = 0;
    const result = await extractTestFromFile(
        { text: "Source without detectable question blocks." },
        {
            model: "test-model",
            adapter: async () => {
                calls += 1;
                return calls === 1 ? "not json" : JSON.stringify({ name: "Fallback", groups: [] });
            }
        }
    );

    assert.equal(calls, 2);
    assert.equal(result.name, "Fallback");
    assert.equal(result.passages.length, 3);
    assert.ok(result.warnings.some((warning) => /Answer key not found/.test(warning)));
});

test("invalid fallback responses fail with a readable 422", async () => {
    let calls = 0;
    await assert.rejects(
        extractTestFromFile(
            { text: "Source without question blocks." },
            {
                model: "test-model",
                adapter: async () => {
                    calls += 1;
                    return "{}";
                }
            }
        ),
        (error) =>
            error instanceof TestImportError &&
            error.statusCode === 422 &&
            error.message.includes("after retrying")
    );
    assert.equal(calls, 2);
});

test("AI_IMPORT_DEBUG adds structured diagnostics only when enabled", async (t) => {
    const previousDebug = process.env.AI_IMPORT_DEBUG;
    process.env.AI_IMPORT_DEBUG = "true";
    t.after(() => {
        if (previousDebug === undefined) delete process.env.AI_IMPORT_DEBUG;
        else process.env.AI_IMPORT_DEBUG = previousDebug;
    });
    const source = makeReadingSource();
    const result = await extractTestFromFile(
        { text: source },
        {
            model: "test-model",
            adapter: async ({ text }) => JSON.stringify(blockResponse(text))
        }
    );

    assert.equal(result.diagnostics.mode, "regex");
    assert.equal(result.diagnostics.extractedChars, source.length);
    assert.equal(result.diagnostics.headingsFound.length, 3);
    assert.equal(result.diagnostics.passages.length, 3);
    assert.equal(result.diagnostics.passages[0].blocks[0].hintKind, "mcq");
    assert.equal(result.diagnostics.passages[0].blocks[0].aiKind, "mcq");
    assert.equal(result.diagnostics.textPreview.length <= 600, true);
});

test("HTML upload extraction strips active content before import", async () => {
    const input = await prepareTestFile({
        originalname: "questions.html",
        mimetype: "text/html",
        size: 100,
        buffer: Buffer.from(
            "<html><head><script>secret-script</script></head><body><p>Questions 1-2 in the first reading block</p><p>Question content that should remain in the extracted text</p><iframe>secret-frame</iframe></body></html>"
        )
    });

    assert.match(input.text, /Questions 1-2/);
    assert.match(input.text, /Question content/);
    assert.doesNotMatch(input.text, /secret-script|secret-frame/);
});

test("upload validation keeps extension and MIME checks", async () => {
    await assert.rejects(
        prepareTestFile({
            originalname: "questions.txt",
            mimetype: "text/html",
            size: 10,
            buffer: Buffer.from("text")
        }),
        (error) => error instanceof TestImportError && error.statusCode === 400
    );
    await assert.rejects(
        prepareTestFile({
            originalname: "questions.exe",
            mimetype: "application/octet-stream",
            size: 10,
            buffer: Buffer.from("text")
        }),
        (error) => error instanceof TestImportError && error.statusCode === 400
    );
});

test("HTML conversion retains table cells as tab-separated source text", async () => {
    const input = await prepareTestFile({
        originalname: "table.html",
        mimetype: "text/html",
        size: 150,
        buffer: Buffer.from(
            "<html><body><h2>Questions 1-3</h2><table><tr><th>Heading</th><th>Value</th></tr><tr><td>Question 1</td><td>answer text long enough for import</td></tr></table><p>More source text for validation.</p></body></html>"
        )
    });

    assert.match(input.text, /Heading\tValue/);
    assert.match(input.text, /Question 1\tanswer text long enough/);
});

test("HTML import retains semantic formatting in structured source and passage HTML", async () => {
    const source = `<h1>Reading Passage 1: First title</h1>
<p>The first passage body contains enough text for a document import.</p>
<h2>Section heading</h2>
<p>A source with <strong>bold text</strong> and <em>italic text</em> keeps its formatting.</p>
<h1>Reading Passage 2: Second title</h1>
<p>The second passage body contains enough text for a document import.</p>
<h1>Reading Passage 3: Third title</h1>
<p>The third passage body contains enough text for a document import.</p>
<h2>Questions 1-1</h2><p>Answer the questions below.<br>1 First question?</p>
<h2>Questions 14-14</h2><p>Answer the questions below.<br>14 Second question?</p>
<h2>Questions 27-27</h2><p>Answer the questions below.<br>27 Third question?</p>`;
    const input = await prepareTestFile({
        originalname: "formatted.html",
        mimetype: "text/html",
        size: Buffer.byteLength(source),
        buffer: Buffer.from(source)
    });
    const result = await extractTestFromFile(input, {
        model: "test-model",
        adapter: async ({ text }) => JSON.stringify(blockResponse(text))
    });

    assert.equal(input.document.format, "html");
    assert.match(input.document.html, /<h2>Section heading<\/h2>/);
    assert.match(result.passages[0].readingHtml, /<h2>Section heading<\/h2>/);
    assert.match(result.passages[0].readingHtml, /<strong>bold text<\/strong>/);
    assert.match(result.passages[0].readingHtml, /<em>italic text<\/em>/);
});

test("PDF extraction retains page structure and invokes local OCR for scanned pages", async () => {
    const pageText =
        "A selectable-text page containing enough content to pass importer validation.";
    const parseTextPdf = async (_buffer, { pagerender }) => {
        const text = await pagerender({
            getTextContent: async () => ({
                items: [{
                    str: pageText,
                    transform: [1, 0, 0, 1, 0, 100]
                }]
            })
        });
        return { numpages: 1, text };
    };
    const selectablePdf = await prepareTestFile(
        {
            originalname: "selectable.pdf",
            mimetype: "application/pdf",
            size: 12,
            buffer: Buffer.from("mock PDF")
        },
        { parsePdf: parseTextPdf }
    );

    assert.equal(selectablePdf.document.pages[0].number, 1);
    assert.equal(selectablePdf.document.pages[0].source, "text");
    assert.match(selectablePdf.text, /selectable-text page/);

    const parseScannedPdf = async (_buffer, { pagerender }) => {
        const text = await pagerender({
            getTextContent: async () => ({ items: [] })
        });
        return { numpages: 1, text };
    };
    const scannedPdf = await prepareTestFile(
        {
            originalname: "scanned.pdf",
            mimetype: "application/pdf",
            size: 12,
            buffer: Buffer.from("mock PDF")
        },
        {
            parsePdf: parseScannedPdf,
            ocrPage: async (_buffer, pageNumber) => {
                assert.equal(pageNumber, 1);
                return pageText;
            }
        }
    );

    assert.equal(scannedPdf.document.pages[0].source, "ocr");
    assert.match(scannedPdf.warnings[0], /Local OCR was used/);
    assert.match(scannedPdf.text, /selectable-text page/);

    const pageTexts = [
        `READING PASSAGE 1: First title
The first passage body has distinct words on this source page for matching references.
Questions 1-1
Answer the questions below.
1 First question?`,
        `READING PASSAGE 2: Second title
The second passage body has distinct words on this source page for matching references.
Questions 14-14
Answer the questions below.
14 Second question?`,
        `READING PASSAGE 3: Third title
The third passage body has distinct words on this source page for matching references.
Questions 27-27
Answer the questions below.
27 Third question?`
    ];
    const parseThreePagePdf = async (_buffer, { pagerender }) => {
        const renderedPages = [];
        for (const [index, text] of pageTexts.entries()) {
            renderedPages.push(
                await pagerender({
                    getTextContent: async () => ({
                        items: [{
                            str: text,
                            transform: [1, 0, 0, 1, 0, 100 - index]
                        }]
                    })
                })
            );
        }
        return { numpages: renderedPages.length, text: renderedPages.join("\n\n") };
    };
    const multiPageInput = await prepareTestFile(
        {
            originalname: "three-pages.pdf",
            mimetype: "application/pdf",
            size: 12,
            buffer: Buffer.from("mock PDF")
        },
        { parsePdf: parseThreePagePdf }
    );
    const imported = await extractTestFromFile(multiPageInput, {
        model: "test-model",
        adapter: async ({ text }) => JSON.stringify(blockResponse(text))
    });

    assert.deepEqual(
        imported.passages.map((passage) => passage.sourcePages),
        [[1], [2], [3]]
    );
});

test("text decoding honors HTML charset and falls back to Windows-1251 for TXT", async () => {
    const latin1Html = Buffer.concat([
        Buffer.from('<meta charset="windows-1251"><p>Questions 1-2 and source text '),
        Buffer.from([0xe4, 0xeb, 0xe8, 0xed, 0xed, 0xfb, 0xe9]),
        Buffer.from(" enough for import validation.</p>")
    ]);
    const html = await prepareTestFile({
        originalname: "encoded.html",
        mimetype: "text/html",
        size: latin1Html.length,
        buffer: latin1Html
    });
    const windows1251Text = Buffer.concat([
        Buffer.from("Questions 1-2 "),
        Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
        Buffer.from(" and additional source content for import validation.")
    ]);
    const text = await prepareTestFile({
        originalname: "encoded.txt",
        mimetype: "text/plain",
        size: windows1251Text.length,
        buffer: windows1251Text
    });

    assert.match(html.text, /длинный/);
    assert.match(text.text, /Привет/);
});

test("DOCX extraction converts HTML and reports unreadable drawing content", async (t) => {
    const originalConvert = mammoth.convertToHtml;
    mammoth.convertToHtml = async () => ({
        value: "<p>Questions 1-2 and an introductory sentence that is long enough.</p><table><tr><td>Question text long enough to keep</td></tr></table>",
        messages: [{ message: "An unsupported w:drawing element was found." }]
    });
    t.after(() => {
        mammoth.convertToHtml = originalConvert;
    });

    const input = await prepareTestFile({
        originalname: "questions.docx",
        mimetype: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        size: 100,
        buffer: Buffer.from("mock document")
    });

    assert.match(input.text, /Question text long enough to keep/);
    assert.deepEqual(input.warnings, [
        "DOCX faylidagi chizma yoki matn qutisi mazmuni to'liq o'qilmasligi mumkin."
    ]);
});
