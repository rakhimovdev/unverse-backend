// Deterministic formatting helpers for the AI block import.
// Everything here works on the text that the teacher supplied, or on the model
// HTML after validation. No function logs or returns source block text.

const GAP_TOKEN_TEST =
    /\[\[(?:input|short|note|sentence|table|flow-chart|summary)(?::[^\]]*)?\]\]/i;
const GAP_TOKEN_LOOKAHEAD =
    "(?=\\[\\[(?:input|short|note|sentence|table|flow-chart|summary)(?::[^\\]]*)?\\]\\])";
const GAP_TOKEN_CAPTURE =
    "\\[\\[(?:input|short|note|sentence|table|flow-chart|summary)(?::[^\\]]*)?\\]\\]";

// Runs of characters that the source used as a printed blank.
const BLANK_RUN = "(?:\\.{2,}|\u2026+|_+|-{2,})";
const TRAILING_BLANK = new RegExp(
    `[ \\t]*(?:${BLANK_RUN}[ \\t]*)+${GAP_TOKEN_LOOKAHEAD}`,
    "gi"
);
const SPACE_AFTER_TAG_BEFORE_TOKEN = />[ \t]+(?=\[\[)/g;
const LEADING_BLANK = new RegExp(
    `(${GAP_TOKEN_CAPTURE})[ \\t]*(?:${BLANK_RUN}[ \\t]*)+`,
    "gi"
);

const TFNG_TYPES = new Set(["T/F/NG", "Y/N/NG"]);
const TFNG_WORDS = new Set([
    "TRUE",
    "FALSE",
    "NOT GIVEN",
    "YES",
    "NO"
]);

const escapeHtml = (value) => String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const BLOCK_ELEMENT_PATTERN = /<(p|div|li)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;

const textOfHtml = (html) => String(html || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

// Rule A: T/F/NG and Y/N/NG already show a select with the answer options, so a
// printed option line next to the token is redundant.
const cleanTfngLines = (html) => {
    const withoutBlocks = String(html || "").replace(
        BLOCK_ELEMENT_PATTERN,
        (full, tag, inner) => {
            const text = textOfHtml(inner).toUpperCase();
            return TFNG_WORDS.has(text) ? "" : full;
        }
    );
    return withoutBlocks.replace(
        /<br\s*\/?>\s*(?:TRUE|FALSE|NOT\s+GIVEN|YES|NO)(?:\s*<br\s*\/?>)*\s*(<\/)/gi,
        "$1"
    );
};

// Rule B: a gap token already renders the input, so printed dots, ellipses,
// underscores or dashes that sit right next to it are leftovers.
const cleanGapPlaceholders = (html) => String(html || "")
    .replace(TRAILING_BLANK, " ")
    .replace(LEADING_BLANK, "$1")
    .replace(SPACE_AFTER_TAG_BEFORE_TOKEN, ">")
    .replace(/[ \t]{2,}/g, " ");

const cleanQuestionGroupHtml = (type, html) => {
    const source = String(html || "");
    const cleaned = TFNG_TYPES.has(type) ? cleanTfngLines(source) : source;
    if (!GAP_TOKEN_TEST.test(cleaned)) return cleaned;
    return cleanGapPlaceholders(cleaned);
};

const splitPassageLines = (text) => String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const buildNumberedPassage = (text) =>
    splitPassageLines(text)
        .map((line, index) => `[L${index + 1}] ${line}`)
        .join("\n");

const normalizeText = (value) => String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

// Fallback: blank lines separate paragraphs. A source with only single line
// breaks keeps one paragraph per line. A short first line without a final
// period becomes the title.
const fallbackPassageParagraphs = (text) => {
    const raw = String(text || "").replace(/\r\n?/g, "\n");
    const lines = splitPassageLines(raw);
    if (!lines.length) return { title: "", paragraphs: [] };

    const firstLine = lines[0];
    const title = lines.length > 1 &&
        firstLine.length <= 90 &&
        !/[.!?]$/.test(firstLine)
        ? firstLine
        : "";
    const bodyRaw = title
        ? raw.slice(raw.indexOf(firstLine) + firstLine.length)
        : raw;

    const blocks = bodyRaw
        .split(/\n\s*\n/)
        .map((block) => block.split("\n").map((line) => line.trim()).filter(Boolean))
        .filter((item) => item.length);
    if (!blocks.length) {
        return { title, paragraphs: title ? [] : [] };
    }

    const bodyLines = blocks.flat();
    const paragraphs = blocks.length === 1 && bodyLines.length > 1
        ? bodyLines
        : blocks.map((item) => item.join(" "));
    return { title, paragraphs };
};

const boldText = (text, phrases) => {
    let result = escapeHtml(text);
    (phrases || []).forEach((phrase) => {
        const needle = escapeHtml(phrase);
        const index = result.indexOf(needle);
        if (index < 0) return;
        result = `${result.slice(0, index)}<strong>${needle}</strong>` +
            result.slice(index + needle.length);
    });
    return result;
};

const isLineNumber = (value, max) =>
    Number.isInteger(value) && value >= 1 && value <= max;

const readAnnotations = (format) => {
    if (!format || typeof format !== "object") return null;
    const numbers = (value, max) => (Array.isArray(value) ? value : [])
        .filter((item) => isLineNumber(item, max));
    const headings = (Array.isArray(format.headings) ? format.headings : [])
        .filter((item) => item && isLineNumber(item.line, Number.MAX_SAFE_INTEGER))
        .map((item) => ({
            line: item.line,
            level: [1, 2, 3].includes(item.level) ? item.level : 2
        }));
    const labels = (Array.isArray(format.paragraphLabels)
        ? format.paragraphLabels
        : [])
        .filter((item) => item &&
            isLineNumber(item.line, Number.MAX_SAFE_INTEGER) &&
            /^[A-Za-z]$/.test(String(item.label || "")))
        .map((item) => ({ line: item.line, label: String(item.label).toUpperCase() }));
    const boldPhrases = (Array.isArray(format.boldPhrases)
        ? format.boldPhrases
        : [])
        .filter((item) => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 1 && item.length <= 120)
        .slice(0, 40);
    return {
        titleLines: numbers(format.titleLines, Number.MAX_SAFE_INTEGER),
        headings,
        paragraphStarts: numbers(format.paragraphStarts, Number.MAX_SAFE_INTEGER),
        paragraphLabels: labels,
        boldPhrases
    };
};

// Build the passage HTML from the original text plus annotations. The original
// text is the only source of words, so a wrong annotation can never change them.
const buildPassageFromAnnotations = (passageText, annotations) => {
    const lines = splitPassageLines(passageText);
    if (!lines.length) return null;
    const max = lines.length;
    const titleLines = new Set(annotations.titleLines.filter((n) => n <= max));
    const headingByLine = new Map(
        annotations.headings
            .filter((item) => item.line <= max)
            .map((item) => [item.line, item.level])
    );
    const labelByLine = new Map(
        annotations.paragraphLabels
            .filter((item) => item.line <= max)
            .map((item) => [item.line, item.label])
    );
    const starts = new Set(
        annotations.paragraphStarts.filter((n) => n <= max)
    );
    starts.add(1);
    titleLines.forEach((line) => starts.add(line));
    headingByLine.forEach((_level, line) => starts.add(line));
    if (!starts.size) return null;

    const paragraphStartList = [...starts].sort((a, b) => a - b);
    if (paragraphStartList[0] !== 1) paragraphStartList.unshift(1);

    const paragraphs = [];
    paragraphStartList.forEach((start, index) => {
        const end = paragraphStartList[index + 1] ?? max + 1;
        const paragraphLines = lines.slice(start - 1, end - 1);
        if (paragraphLines.length) {
            paragraphs.push({ start, text: paragraphLines.join(" ") });
        }
    });

    const sourceText = normalizeText(lines.join(" "));
    const assembledText = normalizeText(paragraphs.map((item) => item.text).join(" "));
    if (!sourceText || sourceText !== assembledText) return null;

    const html = paragraphs.map(({ start, text }) => {
        const label = labelByLine.get(start);
        const prefix = label ? `<strong>${label}</strong> ` : "";
        if (titleLines.has(start)) {
            return `<p>${prefix}<span class="highlight-large highlight-bold">${boldText(text, annotations.boldPhrases)}</span></p>`;
        }
        const level = headingByLine.get(start);
        if (level === 1) {
            return `<p>${prefix}<span class="highlight-large highlight-bold">${boldText(text, annotations.boldPhrases)}</span></p>`;
        }
        if (level === 2) {
            return `<h3>${prefix}${boldText(text, annotations.boldPhrases)}</h3>`;
        }
        if (level === 3) {
            return `<p>${prefix}<strong>${boldText(text, annotations.boldPhrases)}</strong></p>`;
        }
        return `<p>${prefix}${boldText(text, annotations.boldPhrases)}</p>`;
    }).join("");

    return html;
};

const buildFallbackPassage = (passageText) => {
    const { title, paragraphs } = fallbackPassageParagraphs(passageText);
    const body = paragraphs
        .map((text) => `<p>${escapeHtml(text)}</p>`)
        .join("");
    if (!title) return body;
    return `<p><span class="highlight-large highlight-bold">${escapeHtml(title)}</span></p>` +
        body;
};

const buildPassageHtml = (passageText, passageFormat) => {
    const original = String(passageText || "");
    if (!original.trim()) return "";
    const annotations = readAnnotations(passageFormat);
    if (annotations) {
        const html = buildPassageFromAnnotations(original, annotations);
        if (html) return html;
    }
    return buildFallbackPassage(original);
};

// Bold exact substrings in the question HTML. Phrases that do not match are
// ignored. Text inside tags and creator tokens is never touched.
const applyQuestionFormatting = (html, questionsFormat) => {
    const source = String(html || "");
    const phrases = (Array.isArray(questionsFormat?.boldPhrases)
        ? questionsFormat.boldPhrases
        : [])
        .filter((item) => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 1 && item.length <= 120 && !/[<>]/.test(item))
        .sort((left, right) => right.length - left.length)
        .slice(0, 40);
    if (!phrases.length) return source;

    const used = [];
    const segments = source.split(/(\[\[[^\]]*\]\]|<[^>]*>)/g);
    return segments.map((segment) => {
        if (!segment || segment.startsWith("<") || segment.startsWith("[[")) {
            return segment;
        }
        let text = segment;
        phrases.forEach((phrase) => {
            if (used.some((item) => item.includes(phrase))) return;
            const index = text.indexOf(phrase);
            if (index < 0) return;
            text = `${text.slice(0, index)}<strong>${phrase}</strong>` +
                text.slice(index + phrase.length);
            used.push(phrase);
        });
        return text;
    }).join("");
};

module.exports = {
    applyQuestionFormatting,
    buildNumberedPassage,
    buildPassageHtml,
    cleanGapPlaceholders,
    cleanQuestionGroupHtml,
    cleanTfngLines,
    fallbackPassageParagraphs,
    splitPassageLines
};
