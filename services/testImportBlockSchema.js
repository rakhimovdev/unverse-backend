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

// Format annotations about the passage that was sent, by prepared line number.
// The model never returns the passage text here.
const passageFormatSchema = {
    type: "object",
    additionalProperties: false,
    required: [
        "titleLines",
        "headings",
        "paragraphStarts",
        "paragraphLabels",
        "boldPhrases"
    ],
    properties: {
        titleLines: { type: "array", items: { type: "integer" } },
        headings: {
            type: "array",
            items: {
                type: "object",
                additionalProperties: false,
                required: ["line", "level"],
                properties: {
                    line: { type: "integer" },
                    level: { type: "integer", enum: [1, 2, 3] }
                }
            }
        },
        paragraphStarts: { type: "array", items: { type: "integer" } },
        paragraphLabels: {
            type: "array",
            items: {
                type: "object",
                additionalProperties: false,
                required: ["line", "label"],
                properties: {
                    line: { type: "integer" },
                    label: { type: "string" }
                }
            }
        },
        boldPhrases: { type: "array", items: { type: "string" } }
    }
};

// Bold annotations for the question HTML. Phrases are exact substrings.
const questionsFormatSchema = {
    type: "object",
    additionalProperties: false,
    required: ["boldPhrases"],
    properties: {
        boldPhrases: { type: "array", items: { type: "string" } }
    }
};

const IMPORT_BLOCK_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: [
        "formattedPassage",
        "passageFormat",
        "questionsFormat",
        "questionGroups"
    ],
    properties: {
        formattedPassage: { type: "string" },
        passageFormat: passageFormatSchema,
        questionsFormat: questionsFormatSchema,
        questionGroups: {
            type: "array",
            items: questionGroupSchema
        }
    }
};

// Gap-fill types share one visual gap in the creator. The model may use any of
// these token names for the same kind, so the importer accepts and normalizes
// them to the token that matches the declared type.
const GAP_FILL_TOKEN_NAMES = new Set([
    "input",
    "short",
    "note",
    "sentence",
    "table",
    "flow-chart",
    "summary"
]);

const GAP_FILL_TYPE_TOKENS = {
    "Input": "input",
    "Short answer": "short",
    "Note completion (2 words)": "note",
    "Sentence completion": "sentence",
    "Table completion": "table",
    "Flow-chart completion": "flow-chart",
    "Summary completion": "summary",
    "Summary (2 words)": "summary"
};

const QUESTION_TYPE_TOKEN_ALIASES = Object.fromEntries(
    QUESTION_TYPES.map((type) => {
        const token = QUESTION_TYPE_TOKEN_MAP[type];
        const gapFillToken = GAP_FILL_TYPE_TOKENS[type];
        return [
            type,
            gapFillToken
                ? new Set([...GAP_FILL_TOKEN_NAMES, gapFillToken])
                : new Set([token])
        ];
    })
);

const QUESTION_TOKEN_NAMES = new Set([
    ...Object.values(QUESTION_TYPE_TOKEN_MAP),
    "summary-with-list"
]);

// One entry per allowed question type. The block importer gives this table to
// the AI, so the model writes the exact token for every numbered question.
const QUESTION_TOKEN_REFERENCE = [
    {
        type: "Input",
        token: "[[input]]",
        example: "<p>8. Visitors must leave their coats at the .......... [[input]]</p>"
    },
    {
        type: "Multiple choice",
        token: "[[mc]]",
        example: "<p>22. The writer says the journey was [[mc]]</p><p>A. tiring</p><p>B. cheap</p><p>C. short</p><p>D. safe</p>"
    },
    {
        type: "MCQ (matnli)",
        token: "[[mcq:choice A|choice B|choice C|choice D]]",
        example: "<p>21. Why did the writer visit the island? [[mcq:to study birds|to find work|to meet a friend|to take photos]]</p>"
    },
    {
        type: "Checkbox (2)",
        token: "[[checkbox:2:A|B|C|D|E]]",
        example: "<p>23. Which TWO facilities are new? [[checkbox:2:A|B|C|D|E]]</p>"
    },
    {
        type: "Checkbox (3)",
        token: "[[checkbox:3:A|B|C|D|E]]",
        example: "<p>24. Which THREE claims does the writer make? [[checkbox:3:A|B|C|D|E]]</p>"
    },
    {
        type: "Matching headings",
        token: "[[matching-headings]]",
        example: "<p>15. Paragraph A [[matching-headings]]</p>"
    },
    {
        type: "Matching example",
        token: "[[matching-example:i|ii|iii:example=i]]",
        example: "<p>Example: Paragraph A [[matching-example:i|ii|iii:example=i]]</p>"
    },
    {
        type: "Matching information",
        token: "[[matching-information:A|B|C|D|E:reusable]]",
        example: "<p>17. a description of the first settlers [[matching-information:A|B|C|D|E:reusable]]</p>"
    },
    {
        type: "Matching features",
        token: "[[matching-features:A|B|C|D:reusable]]",
        example: "<p>19. believes the plan will fail [[matching-features:A|B|C|D:reusable]]</p>"
    },
    {
        type: "Matching sentence endings",
        token: "[[matching-sentence-endings:A|B|C|D:once]]",
        example: "<p>29. The research team [[matching-sentence-endings:A|B|C|D:once]]</p>"
    },
    {
        type: "T/F/NG",
        token: "[[tfng]]",
        example: "<p>27. The archive keeps a constant temperature. [[tfng]]</p>"
    },
    {
        type: "Y/N/NG",
        token: "[[ynng]]",
        example: "<p>31. The writer accepts the new theory. [[ynng]]</p>"
    },
    {
        type: "Short answer",
        token: "[[short]]",
        example: "<p>33. What did the team measure? [[short]]</p>"
    },
    {
        type: "Note completion (2 words)",
        token: "[[note:words=2]]",
        example: "<p>4. The leaves are covered with sticky .......... [[note:words=1]]</p>"
    },
    {
        type: "Sentence completion",
        token: "[[sentence:words=2]]",
        example: "<p>26. The engine uses [[sentence:words=2]] as fuel.</p>"
    },
    {
        type: "Table completion",
        token: "[[table:words=1]]",
        example: "<p>10. Year 1900 | .......... [[table:words=1]]</p>"
    },
    {
        type: "Diagram label",
        token: "[[diagram-label]]",
        example: "<p>36. part of the pump [[diagram-label]]</p>"
    },
    {
        type: "Diagram label (select)",
        token: "[[diagram-label:A|B|C|D|E]]",
        example: "<p>36. part of the pump [[diagram-label:A|B|C|D|E]]</p>"
    },
    {
        type: "Flow-chart completion",
        token: "[[flow-chart:words=2]]",
        example: "<p>12. Water enters the tank [[flow-chart:words=2]]</p>"
    },
    {
        type: "Summary completion",
        token: "[[summary:words=2]]",
        example: "<p>38. The town grew because of .......... [[summary:words=2]]</p>"
    },
    {
        type: "Summary (2 words)",
        token: "[[summary:words=2]]",
        example: "<p>40. The plan failed because of [[summary:words=2]]</p>"
    },
    {
        type: "Summary (word list)",
        token: "[[summary-with-list:A|B|C|D]]",
        example: "<p>39. Choose from the list: [[summary-with-list:A|B|C|D]]</p>"
    }
];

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
    QUESTION_TOKEN_REFERENCE,
    GAP_FILL_TOKEN_NAMES,
    GAP_FILL_TYPE_TOKENS,
    IMPORT_BLOCK_SCHEMA,
    PASSAGE_FORMAT_SCHEMA: passageFormatSchema,
    QUESTIONS_FORMAT_SCHEMA: questionsFormatSchema,
    QUESTION_GROUP_SCHEMA: questionGroupSchema,
    QUESTION_TOKEN_NAMES,
    QUESTION_TYPE_TOKEN_ALIASES,
    QUESTION_TYPE_TOKEN_MAP,
    QUESTION_TYPES
};
