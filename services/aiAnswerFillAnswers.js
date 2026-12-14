const TOKEN_PATTERN = /\[\[([^\]]+)\]\]/g;
const EXAMPLE_TOKEN_NAME = "matching-example";
const ROMAN_PATTERN = /^[ivxlcdm]+$/i;
const LETTER_PATTERN = /^[a-z]$/i;
const MAX_ANSWERS = 100;

const OPTION_LETTER_TOKENS = new Set([
    "mcq",
    "matching-information",
    "matching-features",
    "matching-sentence-endings",
    "summary-with-list"
]);
const WORD_LIMIT_TOKENS = new Set([
    "note",
    "summary",
    "sentence",
    "table",
    "flow-chart"
]);

const countWords = (value) =>
    String(value || "").match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu)?.length || 0;

const countAnswerWords = (value) =>
    Math.max(
        0,
        ...String(value || "")
            .split("/")
            .map((alternative) => countWords(alternative))
    );

const normalizeWhitespace = (value) =>
    String(value || "").replace(/\s+/g, " ").trim();

const normalizeLetter = (value) =>
    normalizeWhitespace(value).replace(/[.)]$/, "").toUpperCase();

const normalizeRoman = (value) =>
    normalizeWhitespace(value).replace(/[.)]$/, "").toLowerCase();

const splitOptions = (raw) =>
    String(raw || "")
        .split("|")
        .map((option) => normalizeWhitespace(option).replace(/^([A-Z]|[ivxlcdm]+)[.)]\s+/i, ""))
        .filter(Boolean);

const parseToken = (raw) => {
    const parts = String(raw).split(":");
    const name = parts[0].trim().toLowerCase();
    const args = parts.slice(1);
    const optionsSource = args.find((part) => part.includes("|"));
    const options = optionsSource ? splitOptions(optionsSource) : null;
    const wordsMatch = String(raw).match(/\bwords\s*=\s*(\d+)/i);
    const wordLimit = wordsMatch ? Number(wordsMatch[1]) : null;
    const checkboxCount = name === "checkbox" ? Number(args[0]) : null;
    return {
        name,
        raw: String(raw),
        options,
        wordLimit: Number.isInteger(wordLimit) && wordLimit > 0 ? wordLimit : null,
        checkboxCount: Number.isInteger(checkboxCount) && checkboxCount > 0
            ? checkboxCount
            : null,
        once: args.some((part) => part.trim().toLowerCase() === "once")
    };
};

/**
 * Lists the answerable tokens of the questions text in their printed order.
 * Each entry gets the sequential number that the answer key must use.
 */
const getQuestionTokens = (questionsText) => {
    const entries = [];
    for (const match of String(questionsText || "").matchAll(TOKEN_PATTERN)) {
        const token = parseToken(match[1]);
        if (token.name === EXAMPLE_TOKEN_NAME) continue;
        entries.push({ index: entries.length + 1, ...token });
    }
    return entries;
};

const getExpectedNumbers = (questionsText) =>
    getQuestionTokens(questionsText).map((token) => token.index);

const hasNumberedQuestions = (questionsText) =>
    /^\s*\(?\d{1,3}\)?[.)]?\s+\S/m.test(String(questionsText || "")) ||
    /\bquestions?\s*\d{1,3}\s*(?:-|–|—|to)\s*\d{1,3}\b/i.test(String(questionsText || ""));

const isAnswerable = (questionsText) =>
    getQuestionTokens(questionsText).length > 0 || hasNumberedQuestions(questionsText);

const parseAnswerKey = (answerKey) => {
    if (Array.isArray(answerKey)) {
        const entries = answerKey
            .filter((entry) => entry && Number.isInteger(Number(entry.number)))
            .map((entry) => ({
                number: Number(entry.number),
                answer: String(entry.answer == null ? "" : entry.answer)
            }));
        return buildKeyResult(entries);
    }

    const entries = [];
    for (const line of String(answerKey || "").split(/\r?\n/)) {
        const match = line.match(/^\s*[-*•]?\s*(\d{1,3})\s*[.):]?\s*(.*)$/);
        if (!match) continue;
        entries.push({ number: Number(match[1]), answer: match[2] });
    }
    return buildKeyResult(entries);
};

const buildKeyResult = (entries) => {
    const answers = new Map();
    const duplicates = [];
    for (const { number, answer } of entries) {
        const value = normalizeWhitespace(answer).replace(/^["“]|["”]$/g, "");
        if (!value) continue;
        if (answers.has(number)) {
            duplicates.push(number);
            continue;
        }
        answers.set(number, value);
    }
    return { answers, duplicates };
};

const describeToken = (token) => {
    if (token.options?.length) {
        return `${token.name} (one of ${token.options.length} options)`;
    }
    if (token.wordLimit) return `${token.name} (at most ${token.wordLimit} word(s))`;
    return token.name;
};

const validateTfng = (answer, allowed) => {
    const normalized = normalizeWhitespace(answer).toUpperCase();
    const compact = normalized.replace(/[.\s]+/g, " ").trim();
    if (allowed === "tfng") {
        if (["TRUE", "T"].includes(compact)) return { value: "TRUE" };
        if (["FALSE", "F"].includes(compact)) return { value: "FALSE" };
        if (["NOT GIVEN", "NG", "N/G"].includes(compact)) return { value: "NOT GIVEN" };
        return { error: "must be TRUE, FALSE or NOT GIVEN" };
    }
    if (["YES", "Y"].includes(compact)) return { value: "YES" };
    if (["NO", "N"].includes(compact)) return { value: "NO" };
    if (["NOT GIVEN", "NG", "N/G"].includes(compact)) return { value: "NOT GIVEN" };
    return { error: "must be YES, NO or NOT GIVEN" };
};

const validateLetters = (answer, token) => {
    const letters = normalizeWhitespace(answer)
        .replace(/\band\b/gi, ",")
        .split(/[,/&+]/)
        .map((part) => normalizeLetter(part))
        .filter(Boolean);
    const allowed = token.options
        ? token.options.map((_, position) => String.fromCharCode(65 + position))
        : "ABCDEFGH".split("");
    if (!letters.length || letters.some((letter) => !allowed.includes(letter))) {
        return { error: `must use option letters ${allowed.join(", ")}` };
    }
    if (new Set(letters).size !== letters.length) {
        return { error: "must not repeat an option letter" };
    }
    return { letters, allowed };
};

const validateAnswer = (token, rawAnswer) => {
    const answer = normalizeWhitespace(rawAnswer);
    if (!answer) return { error: "answer is empty" };
    if (/^[❗!]/.test(answer)) return { error: "answer was not found in the passage" };

    if (token.name === "tfng" || token.name === "ynng") {
        return validateTfng(answer, token.name);
    }

    if (token.name === "checkbox") {
        if (!token.checkboxCount) return { error: "checkbox token has no option count" };
        const checked = validateLetters(answer, token);
        if (checked.error) return checked;
        if (checked.letters.length !== token.checkboxCount) {
            return {
                error: `must have exactly ${token.checkboxCount} option letter(s)`
            };
        }
        return { value: checked.letters.join(", ") };
    }

    if (token.name === "mcq" || OPTION_LETTER_TOKENS.has(token.name)) {
        const checked = validateLetters(answer, token);
        if (checked.error) return checked;
        if (checked.letters.length !== 1) {
            return { error: "must be exactly one option letter" };
        }
        return { value: checked.letters[0] };
    }

    if (token.name === "matching-headings") {
        const allowed = token.options
            ? token.options.map((_, position) => toRoman(position + 1))
            : null;
        const roman = normalizeRoman(answer);
        if (!ROMAN_PATTERN.test(roman)) return { error: "must be a roman numeral" };
        if (allowed && !allowed.includes(roman)) {
            return { error: `must use roman numerals ${allowed.join(", ")}` };
        }
        return { value: roman };
    }

    if (token.name === "diagram-label" && token.options?.length) {
        const checked = validateLetters(answer, token);
        if (checked.error) return checked;
        if (checked.letters.length !== 1) {
            return { error: "must be exactly one option letter" };
        }
        return { value: checked.letters[0] };
    }

    if (WORD_LIMIT_TOKENS.has(token.name) && token.wordLimit) {
        if (countAnswerWords(answer) > token.wordLimit) {
            return { error: `must be at most ${token.wordLimit} word(s)` };
        }
        return { value: answer };
    }

    return { value: answer };
};

const toRoman = (number) => {
    const table = [
        [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]
    ];
    let remaining = number;
    let result = "";
    for (const [value, symbol] of table) {
        while (remaining >= value) {
            result += symbol;
            remaining -= value;
        }
    }
    return result;
};

/**
 * Validates the parsed key against the tokens of the questions text.
 * Returns the normalized answers, the failed numbers and human-readable reasons.
 */
const validateAnswerKey = ({ questionsText, answerKey }) => {
    const tokens = getQuestionTokens(questionsText);
    if (tokens.length > MAX_ANSWERS) {
        return { error: `The questions text has more than ${MAX_ANSWERS} answer tokens.` };
    }
    if (!tokens.length) {
        return { error: "The questions text has no answer tokens." };
    }

    const { answers, duplicates } = parseAnswerKey(answerKey);
    const reasons = [];
    const failedNumbers = [];
    const validated = {};

    if (duplicates.length) {
        const unique = [...new Set(duplicates)].sort((left, right) => left - right);
        return { failedNumbers: unique, reasons: [`answer key repeats question ${unique.join(", ")}`] };
    }
    for (const number of answers.keys()) {
        if (number < 1 || number > tokens.length) failedNumbers.push(number);
    }

    for (const token of tokens) {
        const raw = answers.get(token.index);
        if (raw === undefined) {
            failedNumbers.push(token.index);
            reasons.push(`${token.index}: no answer for ${describeToken(token)}`);
            continue;
        }
        const checked = validateAnswer(token, raw);
        if (checked.error) {
            failedNumbers.push(token.index);
            reasons.push(`${token.index}: ${checked.error} (got "${raw}")`);
            continue;
        }
        validated[token.index] = checked.value;
    }

    if (tokenNeedsUniqueOption(tokens)) {
        validateOnceOptions(tokens, validated, failedNumbers, reasons);
    }

    const unique = [...new Set(failedNumbers)].sort((left, right) => left - right);
    return unique.length
        ? { failedNumbers: unique, reasons, answers: validated }
        : { answers: validated };
};

const tokenNeedsUniqueOption = (tokens) =>
    tokens.some((token) => token.once && token.options?.length);

const validateOnceOptions = (tokens, validated, failedNumbers, reasons) => {
    const groups = new Map();
    tokens
        .filter((token) => token.once && token.options?.length)
        .forEach((token) => {
            const key = token.options.join("|");
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(token);
        });

    for (const group of groups.values()) {
        const seen = new Map();
        group.forEach((token) => {
            const value = validated[token.index];
            if (!value) return;
            if (seen.has(value)) {
                [seen.get(value), token.index].forEach((number) => {
                    failedNumbers.push(number);
                });
                reasons.push(
                    `${token.index}: option "${value}" is already used by question ${seen.get(value)} in a "once" matching task`
                );
                return;
            }
            seen.set(value, token.index);
        });
    }
};

module.exports = {
    countAnswerWords,
    countWords,
    getExpectedNumbers,
    getQuestionTokens,
    hasNumberedQuestions,
    isAnswerable,
    normalizeWhitespace,
    parseAnswerKey,
    parseToken,
    toRoman,
    validateAnswer,
    validateAnswerKey
};
