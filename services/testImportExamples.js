const EXAMPLE_KINDS = [
    ["mcq", "Choose the correct letter, A, B, C or D.", "1 Which is correct? A. North B. South", "A"],
    ["mcq_multi", "Choose TWO letters, A-E.", "1 Which TWO are correct? A. North B. South", "A, B"],
    ["tfng", "Do the following statements agree with the information given?", "1 The site opened in 1900. True / False / Not Given", "True"],
    ["ynng", "Do the following statements agree with the views of the writer?", "1 The writer supports the plan. Yes / No / Not Given", "Yes"],
    ["matching_information", "Which paragraph contains the following information?", "Options: A Paragraph one; B Paragraph two\n1 A description of a discovery.", "B"],
    ["matching_headings", "Choose the correct heading for paragraphs A-C from the List of Headings.", "List of Headings: i A beginning; ii A discovery\n1 Paragraph A", "i"],
    ["matching_features", "Look at the following people and match each with the correct statement.", "List of People: A Lee; B Kim\n1 Developed the method.", "A"],
    ["matching_sentence_endings", "Complete each sentence with the correct ending, A-D.", "1 The experiment showed\nA a clear result\nB a delay", "A"],
    ["sentence_completion", "Complete the sentences below. NO MORE THAN TWO WORDS.", "1 The project began in [[1]].", "spring 1998"],
    ["summary_completion", "Complete the summary. ONE WORD ONLY.", "The device uses [[1]] to operate.", "sunlight"],
    ["summary_completion_list", "Complete the summary. Choose answers from the box.", "A metal B glass\nThe frame is made of [[1]].", "A"],
    ["note_completion", "Complete the notes below. ONE WORD ONLY.", "Materials: [[1]]", "wood"],
    ["table_completion", "Complete the table below. ONE WORD ONLY.", "Item | Cost\nBook | [[1]]", "five dollars"],
    ["flowchart_completion", "Complete the flow-chart below. ONE WORD ONLY.", "First stage → [[1]] → Final stage", "cooling"],
    ["form_completion", "Complete the form below. ONE WORD ONLY.", "Name: [[1]]", "Jordan"],
    ["diagram_label", "Label the diagram below.", "A-E label positions\n1 [[1]]", "A"],
    ["plan_map_labelling", "Label the map below.", "A-E label positions\n1 [[1]]", "A"],
    ["short_answer", "Answer the questions below. NO MORE THAN TWO WORDS.", "1 Where was the meeting held?", "Town Hall"]
];

const OPTION_SETS = {
    mcq_multi: ["A", "B", "C", "D", "E"].map((label) => ({
        label,
        text: `Choice ${label}`
    })),
    matching_information: ["A", "B"].map((label) => ({
        label,
        text: `Paragraph ${label}`
    })),
    matching_headings: [
        { label: "i", text: "A beginning" },
        { label: "ii", text: "A discovery" }
    ],
    matching_features: [
        { label: "A", text: "Lee" },
        { label: "B", text: "Kim" }
    ],
    matching_sentence_endings: [
        { label: "A", text: "a clear result" },
        { label: "B", text: "a delay" }
    ],
    summary_completion_list: [
        { label: "A", text: "metal" },
        { label: "B", text: "glass" }
    ],
    diagram_label: ["A", "B"].map((label) => ({ label, text: `Label ${label}` })),
    plan_map_labelling: ["A", "B"].map((label) => ({ label, text: `Place ${label}` }))
};

const EXAMPLES = EXAMPLE_KINDS.map(([kind, instruction, source]) => {
    const completion = [
        "sentence_completion",
        "summary_completion",
        "summary_completion_list",
        "note_completion",
        "table_completion",
        "flowchart_completion",
        "form_completion"
    ].includes(kind);
    const sharedOptions = OPTION_SETS[kind] || null;
    const itemOptions = kind === "mcq"
        ? ["North", "South", "East", "West"]
        : null;
    return {
        kind,
        input: `${instruction}\n${source}`,
        output: {
            instruction,
            kind,
            wordLimit: instruction.match(/(?:NO MORE THAN[^.]+|ONE WORD ONLY)/i)?.[0] || null,
            options: sharedOptions,
            reusable: ({
                matching_information: true,
                matching_headings: false,
                matching_features: true,
                matching_sentence_endings: false
            })[kind] ?? null,
            max: kind === "mcq_multi" ? 2 : null,
            example: null,
            items: [{
                number: 1,
                stem: completion ? null : source,
                options: itemOptions,
                ...(kind === "mcq_multi" ? { stem: source, options: null } : {})
            }]
        }
    };
});

module.exports = { EXAMPLES };
