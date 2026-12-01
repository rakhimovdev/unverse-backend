const TYPE_PATTERNS = [
    ["tfng", /agree with the information given|true\s*[,/]\s*false\s*[,/]\s*not given/i],
    ["ynng", /agree with the (?:views?|claims?) of the writer|yes\s*[,/]\s*no\s*[,/]\s*not given/i],
    ["matching_information", /which paragraph contains the following information|has\/have paragraphs?\s+[A-Z]\s*-/i],
    ["matching_headings", /choose the correct heading for paragraph|list of headings/i],
    ["matching_features", /look at the following (?:statements|people|places)[\s\S]*?match each[\s\S]*?with the correct|list of (?:people|researchers|countries)/i],
    ["matching_sentence_endings", /complete each sentence with the correct ending/i],
    ["mcq_multi", /choose\s+(?:two|three)\s+letters|which\s+(?:two|three)\b/i],
    ["mcq", /choose the correct letter\s*,?\s*a\s*,?\s*b\s*,?\s*c\s*(?:or|,)\s*d|choose the correct letter\s*,?\s*a\s*,?\s*b\s*(?:or|,)\s*c/i],
    ["sentence_completion", /complete the sentences below/i],
    ["summary_completion_list", /complete the summary[\s\S]*?choose[\s\S]*?from the (?:box|list)/i],
    ["summary_completion", /complete the summary/i],
    ["note_completion", /complete the notes/i],
    ["table_completion", /complete the table/i],
    ["flowchart_completion", /complete the flow[\s-]?chart/i],
    ["form_completion", /complete the form/i],
    ["diagram_label", /label the diagram/i],
    ["diagram_label", /label the (?:plan|map)/i],
    ["short_answer", /answer the questions below/i]
];

const getQuestionTypeHint = (instruction, module = "reading") => {
    const text = String(instruction || "");
    for (const [kind, pattern] of TYPE_PATTERNS) {
        if (!pattern.test(text)) continue;
        const listeningMap = kind === "diagram_label" && module === "listening";
        return {
            kind: listeningMap ? "plan_map_labelling" : kind,
            confidence: 0.96
        };
    }
    return { kind: null, confidence: 0 };
};

const extractWordLimit = (text) => {
    const source = String(text || "");
    const match = source.match(
        /\b(?:NO MORE THAN\s+(?:ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|\d+)\s+WORDS?(?:\s+AND\/OR\s+A\s+NUMBER)?|ONE WORD ONLY|ONE WORD AND\/OR A NUMBER|NO MORE THAN\s+ONE WORD AND\/OR A NUMBER)\b/i
    );
    return match ? match[0].replace(/\s+/g, " ").trim() : null;
};

module.exports = { extractWordLimit, getQuestionTypeHint };
