const test = require("node:test");
const assert = require("node:assert/strict");
const { EXAMPLES } = require("../services/testImportExamples");
const {
    extractWordLimit,
    getQuestionTypeHint
} = require("../services/testImportTypeHints");

const patterns = [
    ["tfng", "Do the statements agree with the information given?"],
    ["tfng", "TRUE, FALSE, NOT GIVEN"],
    ["ynng", "Do you agree with the views of the writer?"],
    ["ynng", "Do you agree with the claims of the writer?"],
    ["ynng", "YES, NO, NOT GIVEN"],
    ["matching_information", "Which paragraph contains the following information?"],
    ["matching_information", "has/have paragraphs A-"],
    ["matching_headings", "Choose the correct heading for paragraphs A-C"],
    ["matching_headings", "List of Headings"],
    ["matching_features", "Look at the following statements and match each with the correct person."],
    ["matching_features", "List of Researchers"],
    ["matching_features", "List of People"],
    ["matching_features", "List of Countries"],
    ["matching_sentence_endings", "Complete each sentence with the correct ending."],
    ["mcq", "Choose the correct letter, A, B, C or D."],
    ["mcq", "Choose the correct letter, A, B or C."],
    ["mcq_multi", "Choose TWO letters, A-E."],
    ["mcq_multi", "Which TWO statements are correct?"],
    ["sentence_completion", "Complete the sentences below."],
    ["summary_completion_list", "Complete the summary. Choose words from the box."],
    ["summary_completion", "Complete the summary below."],
    ["note_completion", "Complete the notes below."],
    ["table_completion", "Complete the table below."],
    ["flowchart_completion", "Complete the flow-chart below."],
    ["form_completion", "Complete the form below."],
    ["diagram_label", "Label the diagram below."],
    ["diagram_label", "Label the plan or map below."],
    ["short_answer", "Answer the questions below."]
];

test("type-hint unit cases cover every rule pattern and example kind", () => {
    for (const [kind, instruction] of patterns) {
        assert.deepEqual(getQuestionTypeHint(instruction).kind, kind, instruction);
    }
    for (const { kind, input } of EXAMPLES) {
        const hint = getQuestionTypeHint(
            input,
            kind === "plan_map_labelling" ? "listening" : "reading"
        );
        assert.equal(hint.kind, kind, `example kind ${kind}`);
        assert.equal(hint.confidence > 0, true);
    }
    assert.equal(
        getQuestionTypeHint("Label the map below.", "listening").kind,
        "plan_map_labelling"
    );
    assert.deepEqual(getQuestionTypeHint("An unrecognized instruction"), {
        kind: null,
        confidence: 0
    });
});

test("word-limit extraction captures official expressions exactly", () => {
    for (const [source, expected] of [
        ["no more than two words", "no more than two words"],
        ["ONE WORD ONLY", "ONE WORD ONLY"],
        ["ONE WORD AND/OR A NUMBER", "ONE WORD AND/OR A NUMBER"],
        ["NO MORE THAN THREE WORDS AND/OR A NUMBER", "NO MORE THAN THREE WORDS AND/OR A NUMBER"]
    ]) {
        assert.equal(extractWordLimit(source), expected);
    }
});
