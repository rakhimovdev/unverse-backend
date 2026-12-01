const {
    normalizeSourceText
} = require("./testImportSplit");

const ANSWER_HEADING =
    /^\s*(?:answer\s+key|answers?|key)\b(.*)$/i;
const SECTION_HEADING =
    /^\s*(?:(?:READING\s+)?PASSAGE|SECTION|TEXT|PART)\s*(?:\d+|ONE|TWO|THREE|FOUR)\b/i;
const ANSWER_ROW =
    /^\s*((?:(?:Q|QUESTION)\s*)?\d{1,2}(?:(?:\s*[-–]\s*\d{1,2})|(?:\s*(?:&|AND)\s*(?:Q|QUESTION)?\s*\d{1,2}))*)\s*[:.)]?\s+(.+?)\s*$/i;

const expandNumbers = (source) => {
    const numbers = [];
    String(source || "").match(/\d{1,2}(?:\s*[-–]\s*\d{1,2})?/g)?.forEach(
        (token) => {
            const range = token.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})$/);
            if (range) {
                for (
                    let number = Number(range[1]);
                    number <= Number(range[2]);
                    number += 1
                ) {
                    numbers.push(number);
                }
            } else {
                numbers.push(Number(token));
            }
        });
    return numbers;
};

const splitAnswers = (answers) =>
    String(answers || "")
        .replace(/\s*\((?:in any order|any order)\)\s*$/i, "")
        .trim();

const normalizeAnswerToken = (value) =>
        String(value || "")
            .replace(/^\s*["'“]|["'”]\s*$/g, "")
            .replace(/\s+/g, " ")
            .trim();

const parseAnswerRows = (lines) => {
    const answers = {};
    for (const line of lines) {
        const row = line.match(ANSWER_ROW);
        if (!row) continue;
        const numbers = expandNumbers(row[1]);
        const answerText = normalizeAnswerToken(splitAnswers(row[2]));
        if (!numbers.length || !answerText) continue;
        const candidates = answerText
            .split(/\s*(?:,|\|)\s*/)
            .map(normalizeAnswerToken)
            .filter(Boolean);
        if (numbers.length > 1 && candidates.length === numbers.length) {
            numbers.forEach((number, index) => {
                answers[number] = candidates[index].trim();
            });
        } else {
            numbers.forEach((number) => {
                answers[number] = answerText;
            });
        }
    }
    const compactLines = String(lines.join("\n")).replace(/\r/g, "");
    compactLines.replace(
        /(?:^|\n|[|;\t])\s*(?:Q(?:UESTION)?\s*)?(\d{1,2})\s*(?:[:.)]|\t|\|)\s*([^|\n;]+)/gi,
        (_match, rawNumber, rawAnswer) => {
            const number = Number(rawNumber);
            const answer = normalizeAnswerToken(splitAnswers(rawAnswer));
            if (number >= 1 && number <= 40 && answer) {
                answers[number] = answer;
            }
            return "";
        }
    );
    const keyList = compactLines.matchAll(
        /\b(\d{1,2})\b\s*[-–—:=)\]]\s*([A-N]|TRUE|FALSE|NOT\s+GIVEN|YES|NO|NOT\s+GIVEN|[A-Za-z][^,;|\n]{0,80})/gi
    );
    for (const match of keyList) {
        const number = Number(match[1]);
        const answer = normalizeAnswerToken(splitAnswers(match[2]));
        if (number >= 1 && number <= 40 && answer) {
            answers[number] = answer;
        }
    }
    return answers;
};

const extractAnswerKey = (text) => {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const cleanLines = [];
    const answerLines = [];
    let collecting = false;
    let found = false;

    lines.forEach((line) => {
        const heading = line.match(ANSWER_HEADING);
        const suffix = heading?.[1]?.trim() || "";
        const inlineAnswers = suffix.replace(/^[:\-–]\s*/, "");
        const isHeader = heading && (
            !suffix ||
            /^\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s*:?\s+/.test(inlineAnswers) ||
            /^[:\-–]\s*$/.test(suffix)
        );
        if (isHeader) {
            collecting = true;
            found = true;
            if (inlineAnswers && /\d/.test(inlineAnswers)) {
                const inline = inlineAnswers.match(
                    /^(\d{1,2}(?:\s*[-–]\s*\d{1,2})?)\s*:?\s*(.*)$/
                );
                if (inline?.[2]) answerLines.push(`${inline[1]} ${inline[2]}`);
            }
            return;
        }
        if (collecting && SECTION_HEADING.test(line)) collecting = false;
        if (collecting) answerLines.push(line);
        else cleanLines.push(line);
    });

    const normalized = normalizeSourceText(cleanLines.join("\n"));
    return {
        text: normalized,
        answerMap: parseAnswerRows(answerLines),
        found
    };
};

module.exports = {
    extractAnswerKey,
    parseAnswerRows
};
