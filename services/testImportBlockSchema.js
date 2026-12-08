const QUESTION_TYPES = [
    "Input",
    "Multiple choice",
    "MCQ (matnli)",
    "Checkbox (2)",
    "Checkbox (3)",
    "Matching headings",
    "Matching example",
    "Matching information",
    "Matching features",
    "Matching sentence endings",
    "T/F/NG",
    "Y/N/NG",
    "Short answer",
    "Note completion (2 words)",
    "Sentence completion",
    "Table completion",
    "Diagram label",
    "Diagram label (select)",
    "Flow-chart completion",
    "Summary completion",
    "Summary (2 words)",
    "Summary (word list)"
];

const QUESTION_TYPE_TOKEN_MAP = {
    "Input": "input",
    "Multiple choice": "mc",
    "MCQ (matnli)": "mcq",
    "Checkbox (2)": "checkbox",
    "Checkbox (3)": "checkbox",
    "Matching headings": "matching-headings",
    "Matching example": "matching-example",
    "Matching information": "matching-information",
    "Matching features": "matching-features",
    "Matching sentence endings": "matching-sentence-endings",
    "T/F/NG": "tfng",
    "Y/N/NG": "ynng",
    "Short answer": "short",
    "Note completion (2 words)": "note",
    "Sentence completion": "sentence",
    "Table completion": "table",
    "Diagram label": "diagram-label",
    "Diagram label (select)": "diagram-label",
    "Flow-chart completion": "flow-chart",
    "Summary completion": "summary",
    "Summary (2 words)": "summary",
    "Summary (word list)": "summary-with-list"
};

const answerSchema = {
    type: "object",
    additionalProperties: false,
    required: ["number", "value"],
    properties: {
        number: { type: "integer" },
        value: { type: "string" }
    }
};

const questionGroupSchema = {
    type: "object",
    additionalProperties: false,
    required: ["type", "html", "questionNumbers", "answers"],
    properties: {
        type: { type: "string", enum: QUESTION_TYPES },
        html: { type: "string" },
        questionNumbers: {
            type: "array",
            items: { type: "integer" }
        },
        answers: {
            type: "array",
            items: answerSchema
        }
    }
};

const IMPORT_BLOCK_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["formattedPassage", "questionGroups"],
    properties: {
        formattedPassage: { type: "string" },
        questionGroups: {
            type: "array",
            items: questionGroupSchema
        }
    }
};

const QUESTION_TOKEN_NAMES = new Set([
    ...Object.values(QUESTION_TYPE_TOKEN_MAP),
    "summary-with-list"
]);

const CREATOR_TOKENS = [
    "[[input]]",
    "[[mc]]",
    "[[mcq:Variant A|Variant B|Variant C|Variant D]]",
    "[[checkbox:2]]",
    "[[checkbox:3]]",
    "[[matching-headings]]",
    "[[matching-example:i|ii|iii:example=i]]",
    "[[matching-information:A|B|C|D|E:reusable]]",
    "[[matching-features:A|B|C|D|E:reusable]]",
    "[[matching-sentence-endings:A|B|C|D:once]]",
    "[[tfng]]",
    "[[ynng]]",
    "[[short]]",
    "[[note:words=2]]",
    "[[sentence]]",
    "[[table]]",
    "[[diagram-label]]",
    "[[diagram-label:A|B|C|D|E]]",
    "[[flow-chart]]",
    "[[summary]]",
    "[[summary:words=2]]",
    "[[summary-with-list:A|B|C|D]]"
];

module.exports = {
    CREATOR_TOKENS,
    IMPORT_BLOCK_SCHEMA,
    QUESTION_GROUP_SCHEMA: questionGroupSchema,
    QUESTION_TOKEN_NAMES,
    QUESTION_TYPE_TOKEN_MAP,
    QUESTION_TYPES
};
