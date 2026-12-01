const { EXAMPLES } = require("./testImportExamples");

const QUESTION_KINDS = [
    "mcq",
    "mcq_multi",
    "tfng",
    "ynng",
    "matching_information",
    "matching_headings",
    "matching_features",
    "matching_sentence_endings",
    "sentence_completion",
    "summary_completion",
    "summary_completion_list",
    "note_completion",
    "table_completion",
    "flowchart_completion",
    "form_completion",
    "diagram_label",
    "plan_map_labelling",
    "short_answer"
];

const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });

const optionSchema = {
    type: "object",
    additionalProperties: false,
    required: ["label", "text"],
    properties: {
        label: { type: "string" },
        text: { type: "string" }
    }
};

const aiItemSchema = {
    type: "object",
    additionalProperties: false,
    required: ["number", "stem", "options"],
    properties: {
        number: { type: "integer" },
        stem: nullable({ type: "string" }),
        options: nullable({ type: "array", items: { type: "string" } })
    }
};

const exampleSchema = {
    type: "object",
    additionalProperties: false,
    required: ["text", "answer"],
    properties: {
        text: { type: "string" },
        answer: { type: "string" }
    }
};

const AI_BLOCK_GROUP_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: [
        "instruction",
        "kind",
        "wordLimit",
        "options",
        "reusable",
        "max",
        "example",
        "items"
    ],
    properties: {
        instruction: { type: "string" },
        kind: { type: "string", enum: QUESTION_KINDS },
        wordLimit: nullable({ type: "string" }),
        options: nullable({ type: "array", items: optionSchema }),
        reusable: nullable({ type: "boolean" }),
        max: nullable({ type: "integer" }),
        example: nullable(exampleSchema),
        items: { type: "array", items: aiItemSchema }
    }
};

const QUESTION_GROUP_SCHEMA = {
    ...AI_BLOCK_GROUP_SCHEMA,
    required: [
        ...AI_BLOCK_GROUP_SCHEMA.required.slice(0, 1),
        "range",
        ...AI_BLOCK_GROUP_SCHEMA.required.slice(1)
    ],
    properties: {
        ...AI_BLOCK_GROUP_SCHEMA.properties,
        range: {
            type: "object",
            additionalProperties: false,
            required: ["from", "to"],
            properties: {
                from: { type: "integer" },
                to: { type: "integer" }
            }
        },
        layout: nullable({ type: "string" })
    }
};

const groupSchema = () => QUESTION_GROUP_SCHEMA;

const READING_SEGMENTATION_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["passages"],
    properties: {
        passages: {
            type: "array",
            minItems: 3,
            maxItems: 3,
            items: {
                type: "object",
                additionalProperties: false,
                required: [
                    "number",
                    "title",
                    "readingText",
                    "questionsText",
                    "uncertain"
                ],
                properties: {
                    number: { type: "integer", enum: [1, 2, 3] },
                    title: nullable({ type: "string" }),
                    readingText: { type: "string" },
                    questionsText: { type: "string" },
                    uncertain: { type: "array", items: { type: "string" } }
                }
            }
        }
    }
};

const READING_GROUPS_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["groups"],
    properties: {
        groups: { type: "array", items: QUESTION_GROUP_SCHEMA }
    }
};

const LISTENING_GROUPS_SCHEMA = READING_GROUPS_SCHEMA;

const sectionsSchema = (sectionName, contentName) => ({
    type: "object",
    additionalProperties: false,
    required: ["name", sectionName],
    properties: {
        name: nullable({ type: "string" }),
        [sectionName]: {
            type: "array",
            items: {
                type: "object",
                additionalProperties: false,
                required: [contentName, "groups"],
                properties: {
                    [contentName]: contentName === "transcript"
                        ? nullable({ type: "string" })
                        : { type: "string" },
                    groups: { type: "array", items: AI_BLOCK_GROUP_SCHEMA }
                }
            }
        }
    }
});

const FALLBACK_GROUPS_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["name", "groups"],
    properties: {
        name: nullable({ type: "string" }),
        groups: { type: "array", items: AI_BLOCK_GROUP_SCHEMA }
    }
};

const TEST_JSON_SCHEMA = FALLBACK_GROUPS_SCHEMA;
const LISTENING_TEST_JSON_SCHEMA = FALLBACK_GROUPS_SCHEMA;
const QUESTION_BLOCK_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["groups"],
    properties: {
        groups: { type: "array", items: AI_BLOCK_GROUP_SCHEMA }
    }
};

const QUESTION_TYPE_GUIDE = [
    "IELTS question type guide (use the best-fitting kind; the supplied hint is only a hint):",
    "- mcq: choose one letter; answer is its letter.",
    "- mcq_multi: choose TWO/THREE letters; one item for the block, answer letters joined by ', '.",
    "- tfng / ynng: statement agreement; answer True|False|Not Given or Yes|No|Not Given.",
    "- matching_information: paragraph contains information (reusable=true); matching_headings: choose a heading (reusable=false); matching_features: match people/features (reusable=true); matching_sentence_endings: complete with an ending (reusable=false). Answers are option labels.",
    "- sentence_completion, summary_completion, note_completion, table_completion, flowchart_completion, form_completion: fill the numbered gaps; answer expected word(s), alternatives separated by ' / '.",
    "- summary_completion_list: complete summary from a list; answer one option label.",
    "- diagram_label / plan_map_labelling: label a diagram or Listening plan/map; answer label or expected text.",
    "- short_answer: answer the questions below; answer expected word(s), alternatives separated by ' / '.",
    "Copy the complete instruction exactly, including its word limit. Group options are shared {label,text} choices; item options are per-question MCQ texts without letter prefixes. reusable describes matching reuse; layout is HTML using only p, ul, table, thead, tbody, tr, td, th, strong, em, br and has [[N]] for every gap. An example row has {text,answer}. Include every question in range. For mcq_multi use one item numbered range.from. Use null when a field or answer is absent. Never invent answer keys."
].join("\n");

const READING_BLOCK_PROMPT = require("./testImportPrompts").BLOCK_SYSTEM_PROMPT_READING;
const LISTENING_BLOCK_PROMPT = require("./testImportPrompts").BLOCK_SYSTEM_PROMPT_LISTENING;
const SYSTEM_PROMPT = [
    "Extract all IELTS Reading question groups from the supplied image or unstructured source. Do not write passage text or answers. Return {name,groups} matching the schema."
].join("\n\n");
const LISTENING_SYSTEM_PROMPT = [
    "Extract all IELTS Listening question groups from the supplied image or unstructured source. Do not write transcript text or answers. Return {name,groups} matching the schema."
].join("\n\n");
const READING_PASSAGE_SYSTEM_PROMPT = READING_BLOCK_PROMPT;
const LISTENING_PART_SYSTEM_PROMPT = LISTENING_BLOCK_PROMPT;

module.exports = {
    LISTENING_GROUPS_SCHEMA,
    LISTENING_PART_SYSTEM_PROMPT,
    LISTENING_SYSTEM_PROMPT,
    LISTENING_TEST_JSON_SCHEMA,
    FALLBACK_GROUPS_SCHEMA,
    AI_BLOCK_GROUP_SCHEMA,
    QUESTION_BLOCK_SCHEMA,
    QUESTION_GROUP_SCHEMA,
    QUESTION_KINDS,
    QUESTION_TYPE_GUIDE,
    READING_SEGMENTATION_SCHEMA,
    READING_GROUPS_SCHEMA,
    READING_PASSAGE_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    TEST_JSON_SCHEMA,
    groupSchema
};
