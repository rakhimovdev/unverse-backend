const test = require("node:test");
const assert = require("node:assert/strict");
process.env.AI_SEGMENTER = "off";
const { extractTestFromFile } = require("../services/testImportService");
const { EXAMPLES } = require("../services/testImportExamples");
const { extractWordLimit } = require("../services/testImportTypeHints");

const promptRange = (text) => {
    const match = text.match(/BLOCK RANGE: (\d+)[–-](\d+)/);
    return { from: Number(match[1]), to: Number(match[2]) };
};

const makeGroup = (text, { missing = [] } = {}) => {
    const range = promptRange(text);
    const kind = text.match(/TYPE HINT: ([\w]+)/)?.[1] || "short_answer";
    const example = EXAMPLES.find((entry) => entry.kind === kind);
    const itemNumbers = Array.from(
        { length: range.to - range.from + 1 },
        (_, index) => range.from + index
    ).filter((number) => !missing.includes(number));
    const multi = kind === "mcq_multi";
    return {
        instruction: example?.output.instruction || "Answer the questions below.",
        kind,
        wordLimit: extractWordLimit(example?.input) || null,
        options: example?.output.options || null,
        reusable: example?.output.reusable ?? null,
        max: example?.output.max ?? null,
        example: null,
        items: (multi ? [range.from] : itemNumbers).map((number) => ({
            number,
            stem: example?.output.items[0].stem ?? `Question ${number}`,
            options: example?.output.items[0].options ?? null,
        }))
    };
};

test("three Reading passages extract every official kind as ordered blocks", async () => {
    const ranges = [[1, 6], [14, 19], [27, 32]];
    let exampleIndex = 0;
    const sections = ranges.map(([from, to], passageIndex) => {
        const content = EXAMPLES.slice(passageIndex * 6, passageIndex * 6 + 6)
            .map(({ input }, offset) => {
                const questionNumber = from + offset;
                return `Questions ${questionNumber}-${questionNumber}\n${input}`;
            })
            .join("\n\n");
        exampleIndex += 6;
        return `READING PASSAGE ${passageIndex + 1}: Section title ${passageIndex + 1}\nPassage body ${passageIndex + 1}.\n\n${content}`;
    });
    assert.equal(exampleIndex, EXAMPLES.length);
    const requests = [];
    const result = await extractTestFromFile(
        { text: sections.join("\n\n") },
        {
            model: "test-model",
            adapter: async ({ text }) => {
                requests.push(text);
                return JSON.stringify({ groups: [makeGroup(text)] });
            }
        }
    );

    assert.equal(result.passages.length, 3);
    const groups = result.passages.flatMap((passage) => passage.groups);
    assert.deepEqual(
        groups.map(({ kind }) => kind),
        EXAMPLES.map(({ kind }) =>
            kind === "plan_map_labelling" ? "diagram_label" : kind
        )
    );
    assert.equal(requests.length, 18);
    assert.equal(new Set(groups.map(({ range }) => `${range.from}-${range.to}`)).size, 18);
    assert.match(result.passages[0].readingHtml, /Passage body 1/);
});

test("incomplete block retries once and preserves a missing-question warning", async () => {
    let calls = 0;
    const result = await extractTestFromFile(
        {
            text: `READING PASSAGE 2: Test
Passage body.

Questions 14-16
Answer the questions below.
14 First
15 Missing
16 Last`
        },
        {
            model: "test-model",
            adapter: async ({ text }) => {
                calls += 1;
                assert.equal(text.includes("Missing question numbers: 15."), calls === 2);
                return JSON.stringify({
                    groups: [makeGroup(text, { missing: [15] })]
                });
            }
        }
    );

    assert.equal(calls, 2);
    assert.ok(
        result.warnings.includes(
            "Savol 15 topilmadi (Passage 2, blok 14-16)."
        )
    );
    assert.deepEqual(
        result.passages[0].groups[0].items.map(({ number }) => number),
        [14, 16]
    );
    assert.equal(result.passages[0].number, 2);
});

test("a high-confidence rule hint overrides the model kind with a warning", async () => {
    const result = await extractTestFromFile(
        {
            text: `READING PASSAGE 1: Title
Body.

Questions 1-1
Choose the correct letter, A, B, C or D.
1 Which answer is correct?`
        },
        {
            model: "test-model",
            adapter: async ({ text }) => {
                const group = makeGroup(text);
                group.kind = "short_answer";
                return JSON.stringify({ groups: [group] });
            }
        }
    );

    assert.equal(result.passages[0].groups[0].kind, "mcq");
    assert.match(result.warnings.join(" "), /rule hint mcq was used/);
});

test("Listening form completion and map labels extract in one part", async () => {
    const source = `PART 1
Questions 1-1
Complete the form below. ONE WORD ONLY
Name: [[1]]

Questions 2-2
Label the map below.
2 [[2]]
TRANSCRIPT
The visitor gives a name and a location.
PART 2
Questions 3-3
Answer the questions below.
3 What is shown?`;
    const result = await extractTestFromFile(
        { text: source },
        {
            module: "listening",
            model: "test-model",
            adapter: async ({ text }) =>
                JSON.stringify({ groups: [makeGroup(text)] })
        }
    );

    assert.equal(result.parts.length, 2);
    assert.deepEqual(
        result.parts[0].groups.map(({ kind }) => kind),
        ["form_completion", "plan_map_labelling"]
    );
    assert.equal(result.parts[0].groups[0].wordLimit, "ONE WORD ONLY");
    assert.equal(
        result.parts[0].groups[0].layout.includes("<p>Name: [[1]]</p>"),
        true
    );
    assert.match(result.parts[0].transcript, /visitor gives a name/);
});
