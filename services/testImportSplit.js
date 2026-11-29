const PASSAGE_HEADING =
    /^\s*(?:(?:READING\s+)?PASSAGE)\s*(1|2|3|ONE|TWO|THREE)\b(?:\s*[:\u2013\u2014-]\s*(.*)|\s+(.*))?\s*$/i;
const PASSAGE_HEADING_SEARCH =
    /^\s*(?:(?:READING\s+)?PASSAGE)\s*(?:1|2|3|ONE|TWO|THREE)\b.*$/i;
const LISTENING_HEADING = /^\s*(PART|SECTION)\s*([1-4])\b.*$/i;
const QUESTION_LINE =
    /^\s*Questions?\s+\d+\s*(?:[\u2013\u2014-]\s*\d+)?(?:\b.*)?$/i;
const ANSWER_KEY_LINE = /^\s*(?:ANSWERS?|ANSWER\s*KEY|KEY)\b/i;
const GENERIC_INSTRUCTION_LINE =
    /^\s*You should spend\b.*\bQuestions?\s+\d+/i;
const NUMBER_WORDS = { ONE: 1, TWO: 2, THREE: 3 };

const normalizeLines = (text) => String(text || "").replace(/\r\n?/g, "\n").split("\n");

const findAnswerKeyIndex = (lines) =>
    lines.findIndex((line) => ANSWER_KEY_LINE.test(line));

const getPassageHeading = (line) => {
    const match = String(line || "").match(PASSAGE_HEADING);
    if (!match) return null;

    const rawNumber = match[1].toUpperCase();
    return {
        number: Number(rawNumber) || NUMBER_WORDS[rawNumber],
        title: (match[2] || match[3] || "").trim()
    };
};

const countReadingPassageHeadings = (text) => {
    const lines = normalizeLines(text);
    const answerKeyIndex = findAnswerKeyIndex(lines);
    return lines
        .slice(0, answerKeyIndex < 0 ? lines.length : answerKeyIndex)
        .filter((line) => PASSAGE_HEADING_SEARCH.test(line)).length;
};

const splitReadingText = (text) => {
    const lines = normalizeLines(text);
    const answerKeyIndex = findAnswerKeyIndex(lines);
    const sourceEnd = answerKeyIndex < 0 ? lines.length : answerKeyIndex;
    const headings = [];

    lines.slice(0, sourceEnd).forEach((line, index) => {
        const heading = getPassageHeading(line);
        if (heading) headings.push({ ...heading, index });
    });

    if (headings.length < 2) return null;

    const passages = headings.map((heading, index) => {
        const sectionEnd =
            headings[index + 1]?.index ?? sourceEnd;
        const sectionLines = lines.slice(heading.index + 1, sectionEnd);
        const questionIndex = sectionLines.findIndex((line) =>
            QUESTION_LINE.test(line)
        );
        const passageLines = (
            questionIndex < 0
                ? sectionLines
                : sectionLines.slice(0, questionIndex)
        ).filter((line) => !GENERIC_INSTRUCTION_LINE.test(line));
        const questionsText =
            questionIndex < 0 ? "" : sectionLines.slice(questionIndex).join("\n").trim();

        let title = heading.title;
        if (!title) {
            const titleIndex = passageLines.findIndex((line) => line.trim());
            if (titleIndex >= 0) {
                title = passageLines[titleIndex].trim();
                passageLines.splice(titleIndex, 1);
            }
        }

        return {
            number: heading.number,
            title,
            bodyText: passageLines.join("\n").trim(),
            questionsText
        };
    });

    return {
        passages,
        answerKeyText:
            answerKeyIndex < 0 ? "" : lines.slice(answerKeyIndex).join("\n").trim()
    };
};

const splitListeningText = (text) => {
    const lines = normalizeLines(text);
    const answerKeyIndex = findAnswerKeyIndex(lines);
    const sourceEnd = answerKeyIndex < 0 ? lines.length : answerKeyIndex;
    const headings = [];

    lines.slice(0, sourceEnd).forEach((line, index) => {
        const match = line.match(LISTENING_HEADING);
        if (match) {
            headings.push({
                number: Number(match[2]),
                title: line.trim(),
                index
            });
        }
    });

    if (headings.length < 2) return null;

    return {
        parts: headings.map((heading, index) => {
            const partLines = lines.slice(
                heading.index + 1,
                headings[index + 1]?.index ?? sourceEnd
            );
            const transcriptIndex = partLines.findIndex((line) =>
                /^\s*(?:TRANSCRIPT|SCRIPT)\b\s*:?\s*/i.test(line)
            );
            if (transcriptIndex < 0) {
                return {
                    number: heading.number,
                    title: heading.title,
                    text: partLines.join("\n").trim(),
                    transcript: null
                };
            }

            const marker = partLines[transcriptIndex].match(
                /^\s*(?:TRANSCRIPT|SCRIPT)\b\s*:?\s*(.*)$/i
            );
            return {
                number: heading.number,
                title: heading.title,
                text: partLines.slice(0, transcriptIndex).join("\n").trim(),
                transcript: [marker?.[1], ...partLines.slice(transcriptIndex + 1)]
                    .filter(Boolean)
                    .join("\n")
                    .trim()
            };
        }),
        answerKeyText:
            answerKeyIndex < 0 ? "" : lines.slice(answerKeyIndex).join("\n").trim()
    };
};

module.exports = {
    countReadingPassageHeadings,
    splitListeningText,
    splitReadingText
};
