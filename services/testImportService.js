const Ajv = require("ajv");
const Anthropic = require("@anthropic-ai/sdk");
const mammoth = require("mammoth");
const OpenAI = require("openai");
const pdfParse = require("pdf-parse");
const sanitizeHtml = require("sanitize-html");
const { decodeHTML } = require("entities");
const { execFile } = require("node:child_process");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { TextDecoder } = require("node:util");
const { promisify } = require("node:util");

const {
    LISTENING_PART_SYSTEM_PROMPT,
    LISTENING_SYSTEM_PROMPT,
    LISTENING_TEST_JSON_SCHEMA,
    QUESTION_BLOCK_SCHEMA,
    READING_PASSAGE_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    TEST_JSON_SCHEMA
} = require("./testImportSchema");
const { getFewShot } = require("./testImportPrompts");
const { extractAnswerKey } = require("./testImportAnswers");
const { extractWordLimit, getQuestionTypeHint } = require("./testImportTypeHints");
const { createAnthropicAdapter } = require("./testImportProviders/anthropic");
const { createOpenAiAdapter } = require("./testImportProviders/openai");
const { TestImportError } = require("./testImportError");
const {
    applySegmentation,
    countWords,
    numberLines,
    segmentWithAi,
    validateSegmentation
} = require("./testImportSegmenter");
const {
    SEGMENTER_SYSTEM_PROMPT,
    TEST_IMPORT_SEGMENTATION_SCHEMA
} = require("./testImportSegmenterPrompts");
const {
    getReadingHeadings,
    splitListeningText,
    splitReadingText,
    unwrapHardWrappedText
} = require("./testImportSplit");

const MAX_FILE_SIZE = 15 * 1024 * 1024;
const MAX_OCR_PAGES = 30;
const OCR_DEADLINE_MS = 100000;
const REQUEST_TIMEOUT_MS = 120000;
const runExecutable = promisify(execFile);
const IMPORT_HTML_TAGS = [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "strong",
    "em",
    "b",
    "i",
    "u",
    "ul",
    "ol",
    "li",
    "table",
    "thead",
    "tbody",
    "tr",
    "td",
    "th",
    "br",
    "div",
    "span",
    "img"
];
const IMPORT_HTML_NON_TEXT_TAGS = [
    "script",
    "style",
    "textarea",
    "option",
    "iframe",
    "object",
    "embed",
    "form"
];
const ajv = new Ajv({ allErrors: true });
const FORMAT_MARKER = "\uE000";
const FORMAT_MARKER_END = "\uE001";
const FORMAT_TOKEN_PATTERN = /\uE000\/?(?:B|I|H[1-6])\uE001/g;
const moduleConfigs = {
    reading: {
        systemPrompt: SYSTEM_PROMPT,
        responseSchema: TEST_JSON_SCHEMA,
        schemaName: "ielts_test",
        groupsSystemPrompt: READING_PASSAGE_SYSTEM_PROMPT,
        groupsSchema: QUESTION_BLOCK_SCHEMA,
        groupsSchemaName: "ielts_reading_groups"
    },
    listening: {
        systemPrompt: LISTENING_SYSTEM_PROMPT,
        responseSchema: LISTENING_TEST_JSON_SCHEMA,
        schemaName: "ielts_listening_test",
        groupsSystemPrompt: LISTENING_PART_SYSTEM_PROMPT,
        groupsSchema: QUESTION_BLOCK_SCHEMA,
        groupsSchemaName: "ielts_listening_groups"
    }
};

const validators = Object.fromEntries(
    Object.entries(moduleConfigs).map(([module, config]) => [
        module,
        ajv.compile(config.responseSchema)
    ])
);
const groupsValidators = Object.fromEntries(
    Object.entries(moduleConfigs).map(([module, config]) => [
        module,
        ajv.compile(QUESTION_BLOCK_SCHEMA)
    ])
);
const getFileExtension = (filename) =>
    String(filename || "").split(".").pop().toLowerCase();

const getMimeType = (extension) => {
    const mimeTypes = {
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        pdf: "application/pdf",
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        html: "text/html",
        htm: "text/html",
        txt: "text/plain",
        md: "text/markdown"
    };
    return mimeTypes[extension] || "";
};

const normalizeMimeType = (mimeType) =>
    String(mimeType || "")
        .split(";")[0]
        .trim()
        .toLowerCase();

const sanitizeImportHtml = (html) =>
    sanitizeHtml(String(html || ""), {
        allowedTags: IMPORT_HTML_TAGS,
        allowedAttributes: { img: ["alt"] },
        nonTextTags: IMPORT_HTML_NON_TEXT_TAGS
    });

const decodeBuffer = (buffer, preferredEncoding) => {
    const encodings = [
        preferredEncoding,
        "utf-8",
        "windows-1251",
        "latin1"
    ].filter((encoding, index, values) =>
        encoding && values.indexOf(encoding) === index
    );

    for (const encoding of encodings) {
        try {
            return new TextDecoder(encoding, { fatal: true }).decode(buffer);
        } catch (_error) {
            continue;
        }
    }

    return buffer.toString("latin1");
};

const getHtmlCharset = (buffer) => {
    const source = buffer.toString("latin1");
    const match = source.match(
        /<meta\b[^>]*\bcharset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'/>;]+))/i
    );
    return match ? (match[1] || match[2] || match[3]).trim() : null;
};

const htmlToText = (html) => {
    const markedHtml = sanitizeImportHtml(html)
        .replace(/<(strong|b)\b[^>]*>/gi, `${FORMAT_MARKER}B${FORMAT_MARKER_END}`)
        .replace(/<\/(?:strong|b)\s*>/gi, `${FORMAT_MARKER}/B${FORMAT_MARKER_END}`)
        .replace(/<(em|i)\b[^>]*>/gi, `${FORMAT_MARKER}I${FORMAT_MARKER_END}`)
        .replace(/<\/(?:em|i)\s*>/gi, `${FORMAT_MARKER}/I${FORMAT_MARKER_END}`)
        .replace(
            /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi,
            (_tag, level, content) => {
                const plainText = decodeHTML(
                    content
                        .replace(/<[^>]*>/g, "")
                        .replace(new RegExp(`${FORMAT_MARKER}[^${FORMAT_MARKER_END}]*${FORMAT_MARKER_END}`, "g"), "")
                );
                if (
                    /(?:reading\s+)?(?:passage|section|text)\s*(?:[1-4]|one|two|three|four)\b/i.test(
                        plainText.trim()
                    ) ||
                    /^\s*questions?\s+\d+\b/i.test(plainText) ||
                    /^\s*(?:answer\s*key|answers?|key)\s*(?::|$)/i.test(plainText)
                ) {
                    return `\n\n${content}\n\n`;
                }
                return `\n\n${FORMAT_MARKER}H${level}${FORMAT_MARKER_END}${content}${FORMAT_MARKER}/H${FORMAT_MARKER_END}\n\n`;
            }
        )
        .replace(/<img\b([^>]*)>/gi, (_tag, attributes) => {
            const alt = attributes.match(/\balt="([^"]*)"/i)?.[1];
            return alt ? ` [Image: ${alt}] ` : " [Image] ";
        });
    const textWithSeparators = addListMarkers(markedHtml)
        .replace(/<\/(?:td|th)\s*>/gi, "\t")
        .replace(/<br\b[^>]*>/gi, "\n")
        .replace(/<\/(?:p|h[1-6]|div)\s*>/gi, "\n\n")
        .replace(/<\/(?:tr|table)\s*>/gi, "\n")
        .replace(/<[^>]*>/g, "");

    return decodeHTML(textWithSeparators)
        .replace(/\u00a0/g, " ")
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => line.replace(/[ \t]+$/g, ""))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
};

const ensureReadableText = (text) => {
    if (text.trim().length < 50) {
        throw new TestImportError("Fayldan matn topilmadi", 422);
    }
    return text;
};

const runScannedPdfOcr = async (
    pdfBuffer,
    pageNumber,
    deadline = Date.now() + OCR_DEADLINE_MS
) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "bandup-import-"));
    const pdfPath = path.join(directory, "source.pdf");
    const imagePrefix = path.join(directory, "page");
    const imagePath = `${imagePrefix}.png`;

    try {
        await writeFile(pdfPath, pdfBuffer, { mode: 0o600 });
        await runExecutable(
            "pdftoppm",
            [
                "-f",
                String(pageNumber),
                "-l",
                String(pageNumber),
                "-r",
                "150",
                "-png",
                "-singlefile",
                pdfPath,
                imagePrefix
            ],
            {
                timeout: Math.min(30000, Math.max(1, deadline - Date.now())),
                maxBuffer: 1024 * 1024
            }
        );
        const { stdout } = await runExecutable(
            "tesseract",
            [imagePath, "stdout", "-l", "eng", "--psm", "6"],
            {
                timeout: Math.min(45000, Math.max(1, deadline - Date.now())),
                maxBuffer: 2 * 1024 * 1024
            }
        );
        return stdout.trim();
    } catch (error) {
        if (error?.code === "ENOENT") {
            throw new TestImportError(
                "Scanned PDF pages need local OCR. Install Poppler (pdftoppm) and Tesseract OCR, then retry; the PDF was not treated as empty.",
                422
            );
        }
        if (error?.killed || Date.now() >= deadline) {
            throw new TestImportError(
                "Local OCR exceeded its time limit. Split the scanned PDF into fewer pages and retry.",
                504
            );
        }
        throw new TestImportError(
            `Local OCR could not read scanned PDF page ${pageNumber}. Check the PDF and OCR installation, then retry.`,
            422
        );
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
};

const renderPdfPageText = async (pageData) => {
    const content = await pageData.getTextContent({
        normalizeWhitespace: true,
        disableCombineTextItems: false
    });
    let text = "";
    let lastY;
    for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        const y = item.transform?.[5];
        if (lastY !== undefined && Number.isFinite(y) && Math.abs(lastY - y) > 0.5) {
            text += "\n";
        }
        text += item.str;
        if (Number.isFinite(y)) lastY = y;
    }
    return text.trim();
};

const addListMarkers = (html) => {
    const listCounters = [];
    return html.replace(
        /<ol\b[^>]*>|<\/ol\s*>|<ul\b[^>]*>|<\/ul\s*>|<li\b[^>]*>|<\/li\s*>/gi,
        (tag) => {
            if (/^<ol\b/i.test(tag)) {
                listCounters.push(1);
                return "";
            }
            if (/^<ul\b/i.test(tag)) {
                listCounters.push(null);
                return "";
            }
            if (/^<\/(?:ol|ul)/i.test(tag)) {
                listCounters.pop();
                return "\n";
            }
            if (/^<\/li/i.test(tag)) {
                return "\n";
            }

            const listIndex = listCounters.length - 1;
            const indentation = "  ".repeat(Math.max(0, listIndex));
            if (listIndex < 0 || listCounters[listIndex] === null) {
                return `\n${indentation}- `;
            }
            const number = listCounters[listIndex];
            listCounters[listIndex] += 1;
            return `\n${indentation}${number}. `;
        }
    );
};

const prepareTestFile = async (
    file,
    { ocrPage = runScannedPdfOcr, parsePdf = pdfParse } = {}
) => {
    if (!file?.buffer) {
        throw new TestImportError("Upload a file to import.", 400);
    }
    if (file.size > MAX_FILE_SIZE) {
        throw new TestImportError("The uploaded file exceeds the 15 MB limit.", 413);
    }

    const extension = getFileExtension(file.originalname);
    const mimeType = getMimeType(extension);
    if (!mimeType) {
        throw new TestImportError(
            "Unsupported file type. Upload a .docx, .pdf, .png, .jpg, .jpeg, .html, .htm, .txt, or .md file.",
            400
        );
    }
    if (
        mimeType.startsWith("text/") &&
        normalizeMimeType(file.mimetype) !== mimeType
    ) {
        throw new TestImportError(
            `MIME type does not match the .${extension} extension. Expected ${mimeType}.`,
            400
        );
    }

    if (["html", "htm", "txt", "md"].includes(extension)) {
        const preferredEncoding =
            extension === "html" || extension === "htm"
                ? getHtmlCharset(file.buffer)
                : null;
        const decoded = decodeBuffer(file.buffer, preferredEncoding);
        const isHtml = extension === "html" || extension === "htm";
        const sanitizedHtml = isHtml ? sanitizeImportHtml(decoded) : null;
        const text = isHtml ? htmlToText(sanitizedHtml) : decoded;
        return {
            text: ensureReadableText(text),
            mimeType,
            document: isHtml
                ? { format: extension, html: sanitizedHtml }
                : {
                    format: extension,
                    pages: [{ number: 1, text: decoded, source: "text" }]
                }
        };
    }

    if (extension === "docx") {
        try {
            const result = await mammoth.convertToHtml({ buffer: file.buffer });
            const html = sanitizeImportHtml(result.value);
            const text = ensureReadableText(htmlToText(html));
            const warnings = (result.messages || []).some((entry) =>
                /(?:w:drawing|drawing|text.?box|textbox|txbx|shape|w:pict)/i.test(
                    entry.message || ""
                )
            )
                ? [
                    "DOCX faylidagi chizma yoki matn qutisi mazmuni to'liq o'qilmasligi mumkin."
                ]
                : [];
            return {
                text,
                mimeType,
                warnings,
                document: { format: "docx", html }
            };
        } catch (error) {
            if (error instanceof TestImportError) throw error;
            throw new TestImportError(
                "The DOCX file could not be read. Check that it is a valid .docx file.",
                422
            );
        }
    }

    if (extension === "pdf") {
        try {
            const pages = [];
            const result = await parsePdf(file.buffer, {
                pagerender: async (pageData) => {
                    const text = await renderPdfPageText(pageData);
                    pages.push({
                        number: pages.length + 1,
                        text,
                        source: "text"
                    });
                    return text;
                }
            });
            const pageCount = Number(result.numpages) || pages.length;
            while (pages.length < pageCount) {
                pages.push({
                    number: pages.length + 1,
                    text: "",
                    source: "text"
                });
            }
            const scannedPages = pages.filter(
                (page) => page.text.replace(/\s/g, "").length < 20
            );
            const warnings = [];
            const ocrDeadline = Date.now() + OCR_DEADLINE_MS;
            if (scannedPages.length > MAX_OCR_PAGES) {
                throw new TestImportError(
                    `The PDF has ${scannedPages.length} pages needing OCR; the local OCR limit is ${MAX_OCR_PAGES} pages per import.`,
                    422
                );
            }
            for (const page of scannedPages) {
                if (Date.now() >= ocrDeadline) {
                    throw new TestImportError(
                        "Local OCR exceeded its time limit. Split the scanned PDF into fewer pages and retry.",
                        504
                    );
                }
                page.text = await ocrPage(file.buffer, page.number, ocrDeadline);
                page.source = "ocr";
                if (!page.text.trim()) {
                    warnings.push(
                        `OCR found no readable text on PDF page ${page.number}; review that page for images or diagrams.`
                    );
                }
            }
            if (scannedPages.length) {
                warnings.push(
                    `Local OCR was used on PDF page(s) ${scannedPages
                        .map(({ number }) => number)
                        .join(", ")}. Verify names, numbers, and diagram labels.`
                );
            }
            const text = pages.map((page) => page.text).join("\n\n").trim();
            if (text.replace(/\s/g, "").length < 50 && scannedPages.length) {
                throw new TestImportError(
                    "The scanned PDF did not produce enough readable text after OCR. Check the scan quality or upload a clearer document.",
                    422
                );
            }
            return {
                text: ensureReadableText(text),
                mimeType,
                warnings,
                document: {
                    format: "pdf",
                    pages: pages.map(({ number, text: pageText, source }) => ({
                        number,
                        text: pageText,
                        source
                    }))
                }
            };
        } catch (error) {
            if (error instanceof TestImportError) throw error;
            throw new TestImportError(
                "The PDF file could not be read. Check that it is a valid PDF.",
                422
            );
        }
    }

    return { fileBuffer: file.buffer, mimeType };
};

const createProviderAdapter = ({
    provider,
    model,
    systemPrompt,
    responseSchema,
    schemaName,
    maxOutputTokens,
    openaiClient,
    anthropicClient
}) => {
    if (provider === "openai") {
        const client =
            openaiClient ||
            (process.env.OPENAI_API_KEY
                ? new OpenAI({
                    apiKey: process.env.OPENAI_API_KEY,
                    timeout: REQUEST_TIMEOUT_MS,
                    maxRetries: 0
                })
                : null);
        if (!client) {
            throw new TestImportError(
                "OPENAI_API_KEY is required when AI_PROVIDER=openai.",
                503
            );
        }
        return createOpenAiAdapter({
            client,
            model,
            systemPrompt,
            responseSchema,
            schemaName,
            ...(maxOutputTokens ? { maxOutputTokens } : {})
        });
    }

    if (provider === "anthropic") {
        const client =
            anthropicClient ||
            (process.env.ANTHROPIC_API_KEY
                ? new Anthropic({
                    apiKey: process.env.ANTHROPIC_API_KEY,
                    timeout: REQUEST_TIMEOUT_MS,
                    maxRetries: 0
                })
                : null);
        if (!client) {
            throw new TestImportError(
                "ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic.",
                503
            );
        }
        return createAnthropicAdapter({
            client,
            model,
            systemPrompt,
            responseSchema,
            ...(maxOutputTokens ? { maxOutputTokens } : {})
        });
    }

    throw new TestImportError(
        "AI_PROVIDER must be set to either openai or anthropic.",
        503
    );
};

const getStatusCode = (error) =>
    Number(error?.status || error?.statusCode || error?.response?.status || 0);

const isRetryable = (error) => {
    const statusCode = getStatusCode(error);
    return statusCode === 429 || (statusCode >= 500 && statusCode <= 599);
};

const retryDelay = (attempt) =>
    new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));

const requestWithRetry = async (adapter, input) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            return await adapter(input);
        } catch (error) {
            if (!isRetryable(error) || attempt === 1) {
                if (error instanceof TestImportError) throw error;
                if (getStatusCode(error) === 429) {
                    throw new TestImportError(
                        "The AI provider is rate limiting requests. Please try again shortly.",
                        503
                    );
                }
                if (isRetryable(error)) {
                    throw new TestImportError(
                        "The AI provider is temporarily unavailable. Please try again.",
                        503
                    );
                }
                if (
                    error?.name === "TimeoutError" ||
                    error?.code === "ETIMEDOUT" ||
                    error?.code === "ECONNABORTED"
                ) {
                    throw new TestImportError(
                        "The AI request timed out. Please try again.",
                        504
                    );
                }
                throw new TestImportError(
                    "The AI provider could not process this file. Check the provider configuration and try again.",
                    502
                );
            }
            await retryDelay(attempt);
        }
    }
};

const parseModelJson = (output) => {
    const withoutFences = String(output || "")
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
    return JSON.parse(withoutFences);
};

const LISTENING_HTML_TAGS = [
    "p",
    "strong",
    "h3",
    "br",
    "ul",
    "li",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td"
];
const LAYOUT_HTML_TAGS = [
    "p", "ul", "li", "table", "thead", "tbody", "tr", "td", "th", "strong", "em", "br"
];

const sanitizeGroups = (groups) =>
    groups.map((group) => ({
        ...group,
        layout:
            group.layout === null
                ? null
                : sanitizeHtml(group.layout, {
                    allowedTags: LAYOUT_HTML_TAGS,
                    allowedAttributes: {}
                })
    }));

const sanitizeListeningHtml = (testJson) => ({
    ...testJson,
    parts: testJson.parts.map((part) => ({
        ...part,
        transcript:
            part.transcript === null
                ? null
                : sanitizeHtml(unwrapTranscriptText(part.transcript), {
                    allowedTags: LISTENING_HTML_TAGS,
                    allowedAttributes: {}
                }),
        groups: sanitizeGroups(part.groups)
    }))
});

const sanitizeReadingGroups = (groups) => sanitizeGroups(groups);
const unwrapTranscriptText = (transcript) => {
    const text = String(transcript || "");
    return /<\/?[a-z][^>]*>/i.test(text)
        ? text
        : unwrapHardWrappedText(text);
};

const escapeHtml = (value) =>
    String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const renderFormattedText = (value) => {
    const text = String(value || "");
    const markers = /\uE000(\/?)(B|I)\uE001/g;
    let result = "";
    let position = 0;
    for (const match of text.matchAll(markers)) {
        result += escapeHtml(text.slice(position, match.index));
        const tag = match[2] === "B" ? "strong" : "em";
        result += match[1] ? `</${tag}>` : `<${tag}>`;
        position = match.index + match[0].length;
    }
    return result + escapeHtml(text.slice(position));
};

const buildReadingHtml = (title, bodyText) => {
    const rawParagraphs = unwrapHardWrappedText(bodyText)
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.replace(/[ \t]+$/g, ""))
        .filter((paragraph) => paragraph.trim());
    const paragraphs = [];
    let pendingLabel = "";

    const renderList = (items, type) =>
        `<${type}>${items
            .map(
                (item) =>
                    `<li>${renderFormattedText(item.text)}${
                        item.children.length
                            ? renderList(item.children, item.children[0].type)
                            : ""
                    }</li>`
            )
            .join("")}</${type}>`;

    for (let index = 0; index < rawParagraphs.length; index += 1) {
        const paragraph = rawParagraphs[index];
        if (paragraph.includes("\t")) {
            const rows = [];
            while (index < rawParagraphs.length && rawParagraphs[index].includes("\t")) {
                rows.push(rawParagraphs[index].split("\t"));
                index += 1;
            }
            index -= 1;
            paragraphs.push(
                `<table><tbody>${rows
                    .map(
                        (row) =>
                            `<tr>${row
                                .map((cell) => `<td>${renderFormattedText(cell.trim())}</td>`)
                                .join("")}</tr>`
                    )
                    .join("")}</tbody></table>`
            );
            continue;
        }

        const listMatch = paragraph.match(
            /^([ \t]*)(?:([-–•*▪])|(\d+)[.)])\s+([\s\S]*)$/
        );
        if (listMatch) {
            const items = [];
            const stack = [];
            let listIndex = index;
            while (listIndex < rawParagraphs.length) {
                const match = rawParagraphs[listIndex].match(
                    /^([ \t]*)(?:([-–•*▪])|(\d+)[.)])\s+([\s\S]*)$/
                );
                if (!match) break;
                const level = Math.floor(match[1].length / 2);
                const type = match[3] ? "ol" : "ul";
                if (level === 0 && items.length && type !== items[0].type) break;
                const item = {
                    text: match[4],
                    type,
                    children: []
                };
                const parent = level > 0 ? stack[level - 1] : null;
                if (parent) parent.children.push(item);
                else items.push(item);
                stack[level] = item;
                stack.length = level + 1;
                listIndex += 1;
            }
            paragraphs.push(renderList(items, items[0].type));
            index = listIndex - 1;
            continue;
        }

        const sourceHeading = paragraph.match(
            /^\uE000H([1-6])\uE001([\s\S]*?)\uE000\/H\uE001$/
        );
        if (sourceHeading) {
            paragraphs.push(
                `<h${sourceHeading[1]}>${renderFormattedText(sourceHeading[2])}</h${sourceHeading[1]}>`
            );
            continue;
        }

        const standaloneLabel = paragraph.match(/^([A-Z])[.]?$/);
        if (standaloneLabel) {
            pendingLabel = standaloneLabel[1];
            continue;
        }

        const inlineLabel = paragraph.match(
            /^([A-Z])[.]?(?:[ \t]+|\s*\n\s*)([\s\S]+)$/
        );
        const carriedLabel = pendingLabel;
        const label = carriedLabel || inlineLabel?.[1] || "";
        pendingLabel = "";
        const text = carriedLabel
            ? paragraph
            : inlineLabel
                ? inlineLabel[2]
                : paragraph;
        const escapedText = renderFormattedText(unwrapHardWrappedText(text)).replace(
            /\n/g,
            "<br>"
        );
        paragraphs.push(
            `<p>${label ? `<strong>${escapeHtml(label)}</strong> ` : ""}${escapedText}</p>`
        );
    }

    if (pendingLabel) {
        paragraphs.push(`<p><strong>${escapeHtml(pendingLabel)}</strong></p>`);
    }
    if (title) {
        paragraphs.unshift(`<p><strong>${renderFormattedText(title)}</strong></p>`);
    }
    return paragraphs.join("");
};

const COMPLETION_LAYOUT_KINDS = new Set([
    "summary_completion",
    "summary_completion_list",
    "note_completion",
    "table_completion",
    "flowchart_completion",
    "form_completion"
]);

const GAP_PATTERN =
    /\[\[(\d{1,2})\]\]|(?:\[(\d{1,2})\]|\((\d{1,2})\))(?:[ \t]*(?:\.{3,}|…+|_{3,}))?|(?<!\d)(\d{1,2})[ \t]*(?:\.{3,}|…+|_{3,})|(?:\.{3,}|…+|_{3,})[ \t]*(\d{1,2})?/g;

const isCompletionInstruction = (line) =>
    /^\s*(?:Questions?\s+\d+|Complete\b|Choose\b|Write\b|Answer\b|Use\b|NO MORE THAN\b|ONE WORD\b|TWO WORDS\b|THREE WORDS\b)/i.test(
        line
    );

const isLayoutHeading = (line, nextLine) =>
    line.length <= 80 &&
    (/:$/.test(line) ||
        (!/[.!?;]$/.test(line) &&
            /^[A-Z][A-Za-z0-9'’&,-]*(?:\s+[A-Za-z0-9'’&,-]+){0,8}$/.test(line) &&
            /^\s*(?:[•\-–*▪]|\d{1,2}[.)])/.test(nextLine || "")));

const replaceCompletionGaps = (text, range) => {
    const expected = new Set(
        Array.from(
            { length: Math.max(0, range.to - range.from + 1) },
            (_, index) => range.from + index
        )
    );
    const gapMatches = [...String(text || "").matchAll(GAP_PATTERN)];
    const isLocallyNumbered =
        range.from > 1 &&
        gapMatches.length === expected.size &&
        gapMatches.every((match, index) => {
            const number = Number(
                match[1] || match[2] || match[3] || match[4] || match[5]
            );
            return number === index + 1;
        });
    const seen = new Map();
    let nextNumber = range.from;
    let gapIndex = 0;
    const htmlSource = text.replace(
        GAP_PATTERN,
        (match, existing, bracket, parenthesized, before, after) => {
            let number = isLocallyNumbered
                ? range.from + gapIndex
                : Number(existing || bracket || parenthesized || before || after);
            gapIndex += 1;
            if (!number) {
                while (expected.has(nextNumber) && seen.has(nextNumber)) {
                    nextNumber += 1;
                }
                number = nextNumber;
                nextNumber += 1;
            }
            seen.set(number, (seen.get(number) || 0) + 1);
            return `[[${number}]]`;
        }
    );
    const missing = [...expected].filter((number) => seen.get(number) !== 1);
    return { htmlSource, missing };
};

const renderCompletionList = (entries) => {
    const roots = [];
    const stack = [];
    entries.forEach(({ indent, text }) => {
        const node = { text, children: [] };
        while (stack.length && stack[stack.length - 1].indent >= indent) {
            stack.pop();
        }
        if (stack.length) stack[stack.length - 1].node.children.push(node);
        else roots.push(node);
        stack.push({ indent, node });
    });
    const renderItems = (nodes) =>
        `<ul>${nodes
            .map(
                (node) =>
                    `<li>${node.text}${
                        node.children.length ? renderItems(node.children) : ""
                    }</li>`
            )
            .join("")}</ul>`;
    return renderItems(roots);
};

const buildCompletionLayout = (rawText, range) => {
    const lines = String(rawText || "")
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .filter((line) => !isCompletionInstruction(line))
        .filter((line) => !/^\s*(?:Example\b|0[.)]?\s*$)/i.test(line));
    const { htmlSource, missing } = replaceCompletionGaps(lines.join("\n"), range);
    const preparedLines = htmlSource.split("\n");
    const output = [];
    for (let index = 0; index < preparedLines.length;) {
        const line = preparedLines[index];
        if (!line.trim()) {
            index += 1;
            continue;
        }
        if (/^\s*(?:[•\-–*▪])\s*/.test(line)) {
            const list = [];
            while (
                index < preparedLines.length &&
                /^\s*(?:[•\-–*▪])\s*/.test(preparedLines[index])
            ) {
                const current = preparedLines[index];
                const match = current.match(/^(\s*)[•\-–*▪]\s*(.*)$/);
                list.push({
                    indent: Math.floor((match?.[1].length || 0) / 2),
                    text: escapeHtml(match?.[2] || "")
                });
                index += 1;
            }
            output.push(renderCompletionList(list));
            continue;
        }
        if (line.includes("\t") || /^\s*\|.*\|?\s*$/.test(line)) {
            const rows = [];
            const isTableRow = (candidate) =>
                candidate.includes("\t") || /^\s*\|.*\|?\s*$/.test(candidate);
            while (index < preparedLines.length) {
                if (isTableRow(preparedLines[index])) {
                    rows.push(preparedLines[index]);
                    index += 1;
                } else if (
                    !preparedLines[index].trim() &&
                    isTableRow(preparedLines[index + 1] || "")
                ) {
                    index += 1;
                } else {
                    break;
                }
            }
            output.push(
                `<table><tbody>${rows
                    .map((row) => {
                        const cells = row
                            .trim()
                            .replace(/^\||\|$/g, "")
                            .split(row.includes("\t") ? "\t" : "|");
                        return `<tr>${cells
                            .map((cell) => `<td>${escapeHtml(cell.trim())}</td>`)
                            .join("")}</tr>`;
                    })
                    .join("")}</tbody></table>`
            );
            continue;
        }
        const nextLine = preparedLines[index + 1] || "";
        const content = escapeHtml(line.trim());
        output.push(
            isLayoutHeading(line.trim(), nextLine)
                ? `<p><strong>${content}</strong></p>`
                : `<p>${content}</p>`
        );
        index += 1;
    }
    return { layout: output.join(""), missing };
};

const addWarning = (warnings, warning) => {
    if (!warnings.includes(warning)) warnings.push(warning);
};

const normalizeAnswer = (answer, group, item, warnings, location) => {
    if (answer === null || answer === undefined) return null;

    const trimmed = String(answer).trim();
    if (!trimmed) return null;
    const type = String(group.kind || group.type || "")
        .toLowerCase()
        .replace(/[^a-z]/g, "");
    const groupOptions = Array.isArray(group.options) ? group.options : [];
    const optionLabels = groupOptions.map((option) =>
        typeof option === "string" ? option : option?.label
    ).filter(Boolean);

    if (type === "mcq") {
        const normalized = trimmed.toUpperCase();
        const answerLabels = Array.isArray(item.options) && item.options.length
            ? item.options.map((_, index) => String.fromCharCode(65 + index))
            : optionLabels.map((label) => label.toUpperCase());
        if (!answerLabels.length || !answerLabels.includes(normalized)) {
            addWarning(
                warnings,
                `${location} has an MCQ answer that is not one of its option letters.`
            );
            return null;
        }
        return normalized;
    }

    if (type === "mcqmulti" || type === "checkbox") {
        const normalized = trimmed
            .replace(/\band\b/gi, ",")
            .split(/[,/&+]/)
            .map((option) => option.trim().toUpperCase())
            .filter(Boolean)
            .join(", ");
        const allowed = optionLabels.map((option) => option.trim().toUpperCase());
        if (
            !allowed.length ||
            normalized.split(", ").some((option) => !allowed.includes(option))
        ) {
            addWarning(
                warnings,
                `${location} has a checkbox answer that is not in its options.`
            );
            return null;
        }
        return normalized;
    }

    if (
        type.startsWith("matching") ||
        type === "summarycompletionlist" ||
        ((type === "diagramlabel" || type === "planmaplabelling") &&
            optionLabels.length)
    ) {
        const match = optionLabels.find(
            (option) => option.trim().toLowerCase() === trimmed.toLowerCase()
        );
        if (!optionLabels.length || !match) {
            addWarning(
                warnings,
                `${location} has a matching answer that is not one of its option labels.`
            );
            return null;
        }
        const normalizedLabel = match || trimmed;
        return /^[ivxlcdm]+$/i.test(normalizedLabel)
            ? normalizedLabel.toLowerCase()
            : normalizedLabel;
    }

    if (type === "tfng" || type === "ynng") {
        const normalized = trimmed.toUpperCase();
        const aliases =
            type === "tfng"
                ? {
                    TRUE: "True",
                    T: "True",
                    "T/F": "True",
                    FALSE: "False",
                    F: "False",
                    "NOT GIVEN": "Not Given",
                    NG: "Not Given",
                    "N/G": "Not Given"
                }
                : {
                    YES: "Yes",
                    Y: "Yes",
                    NO: "No",
                    N: "No",
                    "NOT GIVEN": "Not Given",
                    NG: "Not Given",
                    "N/G": "Not Given"
                };
        return aliases[normalized] || trimmed;
    }

    if (
        [
            "shortanswer",
            "sentencecompletion",
            "summarycompletion",
            "notecompletion",
            "tablecompletion",
            "flowchartcompletion",
            "formcompletion",
            "diagramlabel",
            "planmaplabelling"
        ].includes(type)
    ) {
        return trimmed
            .split("/")
            .map((alternative) => alternative.trim())
            .filter(Boolean)
            .join(" / ");
    }

    return trimmed;
};

const normalizeGroups = (groups, answerMap, warnings, location) =>
    groups.map((group) => ({
        ...group,
        items: group.items.map((item) => {
            const itemLocation = `${location}, question ${item.number}`;
            const sourceAnswer =
                group.kind === "mcq_multi"
                    ? Array.from(
                        { length: group.range.to - group.range.from + 1 },
                        (_, index) => answerMap[group.range.from + index]
                    )
                        .filter(Boolean)
                        .join(", ")
                    : answerMap[item.number];
            const answer = normalizeAnswer(
                sourceAnswer ?? null,
                group,
                item,
                warnings,
                itemLocation
            );
            if (Object.keys(answerMap).length && answer === null) {
                addWarning(
                    warnings,
                    `${itemLocation} has no matching answer-key entry.`
                );
            }
            return { ...item, answer };
        })
    }));

const normalizeStemGap = (stem) => {
    if (stem == null) return null;
    return String(stem)
        .replace(GAP_PATTERN, " ")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
};

const addQuestionNumberWarnings = (groupsBySection, warnings) => {
    const numbers = [];
    groupsBySection.forEach(({ groups, label }) => {
        if (!groups.length) {
            addWarning(warnings, `${label} has no question groups.`);
        }
        groups.forEach((group) => {
            if (group.kind === "mcq_multi" && group.range) {
                for (let number = group.range.from; number <= group.range.to; number += 1) {
                    numbers.push(number);
                }
                return;
            }
            group.items.forEach((item) => numbers.push(item.number));
        });
    });

    const seen = new Set();
    const uniqueNumbers = [];
    numbers.forEach((number) => {
        if (seen.has(number)) {
            addWarning(warnings, `Question number ${number} is duplicated.`);
            return;
        }
        seen.add(number);
        uniqueNumbers.push(number);
    });
    uniqueNumbers.sort((left, right) => left - right);

    if (uniqueNumbers.length && uniqueNumbers[0] !== 1) {
        addWarning(
            warnings,
            `Question numbering starts at ${uniqueNumbers[0]}, not 1.`
        );
    }
    for (let index = 1; index < uniqueNumbers.length; index += 1) {
        if (uniqueNumbers[index] !== uniqueNumbers[index - 1] + 1) {
            addWarning(
                warnings,
                `Question numbering has a gap between ${uniqueNumbers[index - 1]} and ${uniqueNumbers[index]}.`
            );
        }
    }
};

const createUsageTracker = (onUsage) => {
    const usage = {};
    let hasUsage = false;
    return {
        add(nextUsage) {
            if (!nextUsage || typeof nextUsage !== "object") return;
            hasUsage = true;
            Object.entries(nextUsage).forEach(([key, value]) => {
                if (typeof value === "number") {
                    usage[key] = (usage[key] || 0) + value;
                } else if (usage[key] === undefined) {
                    usage[key] = value;
                }
            });
            if (typeof onUsage === "function") {
                onUsage({ ...usage });
            }
        }
    };
};

const getOutputContent = (output) =>
    output && typeof output === "object" ? output.content : output;

const normalizeModelGroup = (group) => {
    if (!group || typeof group !== "object") return group;
    const legacyKinds = {
        checkbox: "mcq_multi",
        short: "short_answer",
        matching: "matching_information",
        summary_with_list: "summary_completion_list",
        note: "note_completion",
        table: "table_completion",
        flowchart: "flowchart_completion"
    };
    const kind = group.kind || legacyKinds[group.type] || group.type || "short_answer";
    const items = (group.items || []).map((item) => ({
        number: Number(item.number) || 0,
        stem: item.stem ?? null,
        options: item.options ?? null
    }));
    const optionTypes = [
        "matching_information",
        "matching_headings",
        "matching_features",
        "matching_sentence_endings",
        "summary_completion_list",
        "mcq_multi",
        "diagram_label",
        "plan_map_labelling"
    ];
    const options = Array.isArray(group.options) && optionTypes.includes(kind)
        ? group.options.map((option) => typeof option === "string"
            ? { label: option, text: "" }
            : option)
        : group.options ?? null;
    return {
        instruction: group.instruction || "",
        kind,
        wordLimit: group.wordLimit ?? null,
        options,
        reusable: group.reusable ?? null,
        max: group.max ?? null,
        example: group.example ?? null,
        items
    };
};

const fillGroupMetadataDefaults = (testJson) => {
    const sections = [
        ...(Array.isArray(testJson?.passages) ? testJson.passages : []),
        ...(Array.isArray(testJson?.parts) ? testJson.parts : [])
    ];
    sections.forEach((section) => {
        if (Array.isArray(section.groups)) {
            section.groups = section.groups.map(normalizeModelGroup);
        }
    });
    if (Array.isArray(testJson?.groups)) {
        testJson.groups = testJson.groups.map(normalizeModelGroup);
    }
    return testJson;
};

const extractValidatedJson = async ({
    input,
    config,
    validator,
    injectedAdapter,
    provider,
    model,
    openaiClient,
    anthropicClient,
    controller,
    usageTracker,
    location,
    trace
}) => {
    const adapter =
        injectedAdapter ||
        createProviderAdapter({
            provider,
            model,
            systemPrompt: config.systemPrompt,
            responseSchema: config.responseSchema,
            schemaName: config.schemaName,
            openaiClient,
            anthropicClient
        });

    for (let attempt = 0; attempt < 2; attempt += 1) {
        let output;
        try {
            output = await requestWithRetry(adapter, {
                ...input,
                signal: controller.signal
            });
            if (output && typeof output === "object") {
                usageTracker.add(output.usage);
                if (trace) trace.finishReason = output.finishReason || null;
            }
        } catch (error) {
            if (trace) trace.finishReason = error.finishReason || null;
            if (controller.signal.aborted) {
                throw new TestImportError(
                    "The AI request timed out after 120 seconds. Please try again.",
                    504
                );
            }
            throw error;
        }

        try {
            const parsed = fillGroupMetadataDefaults(
                parseModelJson(getOutputContent(output))
            );
            if (!validator(parsed)) {
                const validationMessage = ajv.errorsText(validator.errors, {
                    separator: "; "
                });
                if (attempt === 0) continue;
                throw new TestImportError(
                    `${location ? `${location}: ` : ""}The AI response did not match the test format after retrying: ${validationMessage}`,
                    422
                );
            }
            if (trace && Array.isArray(parsed.groups)) {
                trace.aiKind = parsed.groups[0]?.kind || null;
                trace.itemsFound = parsed.groups[0]?.items?.length || 0;
            }
            return parsed;
        } catch (error) {
            if (error instanceof TestImportError) throw error;
            if (attempt === 1) {
                throw new TestImportError(
                    `${location ? `${location}: ` : ""}The AI returned invalid JSON after retrying. Please check the file and try again.`,
                    422
                );
            }
        }
    }

    throw new TestImportError(
        `${location ? `${location}: ` : ""}The AI could not produce a valid test. Please try again.`,
        422
    );
};

const buildBlockPromptText = (block, hint, correction = "") =>
    [
        `BLOCK RANGE: ${block.range.from}–${block.range.to}`,
        `TYPE HINT: ${hint.kind || "unknown"}`,
        "BLOCK TEXT:",
        String(block.rawText || "").replace(FORMAT_TOKEN_PATTERN, ""),
        correction
    ].filter(Boolean).join("\n");

const buildImportDiagnostics = (text, split, mode) => {
    return {
        mode,
        extractedChars: String(text || "").length,
        headingsFound: split?.headingsFound || getReadingHeadings(text),
        mergedSections: split?.mergedSections || [],
        passages: (split?.passages || split?.parts || []).map((section) => ({
            number: section.number,
            bodyChars: String(
                section.bodyText || section.transcript || section.text || ""
            ).length,
            blocks: (section.blocks || []).map((block) => ({
                range: { ...block.range },
                hintKind: block.hintKind ?? null,
                aiKind: block.aiKind ?? null,
                itemsFound: block.itemsFound ?? 0,
                retried: Boolean(block.retried),
                escalated: Boolean(block.escalated),
                finishReason: block.finishReason ?? null
            }))
        })),
        textPreview: String(text || "").slice(0, 600)
    };
};

const logImportDiagnostics = (diagnostics) => {
    const { textPreview, ...summary } = diagnostics;
    console.info("AI_IMPORT_DEBUG", JSON.stringify(summary));
};

const mapWithConcurrency = async (items, concurrency, callback) => {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workers = Array.from(
        { length: Math.min(concurrency, items.length) },
        async () => {
            while (nextIndex < items.length) {
                const index = nextIndex;
                nextIndex += 1;
                results[index] = await callback(items[index], index);
            }
        }
    );
    const settled = await Promise.allSettled(workers);
    const failed = settled.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return results;
};

const getImportConcurrency = () => {
    const configured = Number.parseInt(process.env.AI_IMPORT_CONCURRENCY || "3", 10);
    return Number.isInteger(configured) && configured > 0 ? configured : 3;
};

const expectedItemNumbers = (range, kind) =>
    kind === "mcq_multi"
        ? [range.from]
        : Array.from(
            { length: Math.max(0, range.to - range.from + 1) },
            (_, index) => range.from + index
        );

const findItemNumberIssues = (group, range, effectiveKind = group?.kind) => {
    const expected = expectedItemNumbers(range, effectiveKind);
    const numbers = (group?.items || []).map((item) => item.number);
    const missing = expected.filter((number) => !numbers.includes(number));
    const seen = new Set();
    const duplicated = numbers.filter((number) => {
        if (seen.has(number)) return true;
        seen.add(number);
        return false;
    });
    const unexpected = [...new Set(
        numbers.filter((number) => !expected.includes(number))
    )];
    return { missing, duplicated, unexpected };
};

const isCompletionKind = (kind) =>
    [
        "sentence_completion",
        "summary_completion",
        "summary_completion_list",
        "note_completion",
        "table_completion",
        "flowchart_completion",
        "form_completion"
    ].includes(kind);

const extractChoiceMaximum = (text) => {
    const match = String(text || "").match(/\b(?:choose|which)\s+(two|three|2|3)\b/i);
    if (!match) return null;
    return ({ TWO: 2, THREE: 3 })[match[1].toUpperCase()] || Number(match[1]);
};

const validateLayout = (group, location, warnings) => {
    if (isCompletionKind(group.kind) && !group.layout &&
        !(group.items || []).some((item) => item.stem)) {
        addWarning(warnings, `${location} is missing a completion layout or item stems.`);
    }
    const itemNumbers = new Set((group.items || []).map((item) => item.number));
    const markers = [...String(group.layout || "").matchAll(/\[\[(\d+)\]\]/g)];
    markers.forEach(([, rawNumber]) => {
        const number = Number(rawNumber);
        if (!itemNumbers.has(number)) {
            addWarning(warnings, `${location} layout has a gap marker for missing item ${number}.`);
        }
    });
};

const normalizePageReferenceText = (text) =>
    String(text || "")
        .replace(FORMAT_TOKEN_PATTERN, " ")
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();

const getPassageSourcePages = (bodyText, sourcePages) => {
    const fragments = String(bodyText || "")
        .split(/\n+/)
        .map(normalizePageReferenceText)
        .filter((fragment) => fragment.length >= 30);
    if (!fragments.length || !Array.isArray(sourcePages)) return [];
    return sourcePages
        .filter(({ text }) => {
            const pageText = normalizePageReferenceText(text);
            return fragments.some((fragment) => pageText.includes(fragment));
        })
        .map(({ number }) => number)
        .filter(Number.isInteger);
};

const extractBlock = async ({
    block,
    module,
    options,
    controller,
    usageTracker,
    answerMap,
    location,
    warnings,
    trace
}) => {
    const hint = getQuestionTypeHint(block.rawText, module);
    trace.hintKind = hint.kind;
    block.hintKind = hint.kind;
    const effectiveKind = (group) =>
        hint.kind && hint.confidence >= 0.8 ? hint.kind : group?.kind;
    const config = {
        systemPrompt: moduleConfigs[module].groupsSystemPrompt,
        responseSchema: QUESTION_BLOCK_SCHEMA,
        schemaName: `${module}_question_block`
    };
    const call = (correction = "", model = options.model) =>
        extractValidatedJson({
            input: {
                text: buildBlockPromptText(block, hint, correction),
                fewShot: getFewShot(hint.kind || "short_answer")
            },
            config,
            validator: groupsValidators[module],
            ...options,
            model,
            controller,
            usageTracker,
            location,
            trace
        });

    let result = await call();
    let group = result.groups[0] || null;
    let issues = findItemNumberIssues(group, block.range, effectiveKind(group));
    const hasIssues = (found) =>
        found.missing.length || found.duplicated.length || found.unexpected.length;
    if (hasIssues(issues)) {
        trace.retried = true;
        const retryMessage = [
            issues.missing.length
                ? `Missing question numbers: ${issues.missing.join(", ")}.`
                : "",
            issues.duplicated.length
                ? `Duplicated question numbers: ${issues.duplicated.join(", ")}.`
                : "",
            issues.unexpected.length
                ? `Unexpected question numbers: ${issues.unexpected.join(", ")}.`
                : "",
            `Return the complete block for range ${block.range.from}-${block.range.to}; do not omit or duplicate items.`
        ].filter(Boolean).join(" ");
        result = await call(`Corrective message: ${retryMessage}`);
        group = result.groups[0] || null;
        issues = findItemNumberIssues(group, block.range, effectiveKind(group));
    }
    const fallbackModel = String(process.env.AI_MODEL_FALLBACK || "").trim();
    if (hasIssues(issues) && fallbackModel && fallbackModel !== options.model) {
        trace.escalated = true;
        const retryMessage = [
            "Fallback-model corrective extraction.",
            issues.missing.length
                ? `Missing question numbers: ${issues.missing.join(", ")}.`
                : "",
            issues.duplicated.length
                ? `Duplicated question numbers: ${issues.duplicated.join(", ")}.`
                : "",
            issues.unexpected.length
                ? `Unexpected question numbers: ${issues.unexpected.join(", ")}.`
                : "",
            `Return only numbers in ${block.range.from}-${block.range.to}.`
        ].filter(Boolean).join(" ");
        result = await call(retryMessage, fallbackModel);
        group = result.groups[0] || null;
        issues = findItemNumberIssues(group, block.range, effectiveKind(group));
    }
    if (!group) {
        group = {
            instruction: "",
            kind: hint.kind || "short_answer",
            wordLimit: extractWordLimit(block.rawText),
            options: null,
            reusable: null,
            max: null,
            example: null,
            items: []
        };
    }
    if (module === "reading" && !String(group.instruction || "").trim()) {
        throw new TestImportError(
            `${location}: the question instructions could not be extracted.`,
            422
        );
    }

    const aiKind = group?.kind || null;
    const expectedKind = hint.kind;
    if (expectedKind && hint.confidence >= 0.8 && group.kind !== expectedKind) {
        addWarning(
            warnings,
            `${location}: AI identified ${group.kind}; rule hint ${expectedKind} was used.`
        );
        group.kind = expectedKind;
    }
    group.wordLimit = extractWordLimit(block.rawText) || group.wordLimit || null;
    group.max = extractChoiceMaximum(block.rawText) || group.max || null;
    group.items = Array.isArray(group.items) ? group.items : [];
    if (issues.missing.length || issues.unexpected.length) {
        const missing = issues.missing.length ? issues.missing : issues.unexpected;
        addWarning(
            warnings,
            `Savol ${missing.join(", ")} topilmadi (${location}).`
        );
    }
    if (issues.duplicated.length) {
        addWarning(
            warnings,
            `Savol ${issues.duplicated.join(", ")} takrorlandi (${location}).`
        );
    }
    if (COMPLETION_LAYOUT_KINDS.has(group.kind)) {
        const codeLayout = buildCompletionLayout(block.rawText, block.range);
        if (codeLayout.missing.length) {
            addWarning(
                warnings,
                `Savol ${codeLayout.missing.join(", ")} uchun layout gap topilmadi (${location}).`
            );
        }
        group.layout = codeLayout.layout;
    } else {
        group.layout = null;
    }
    const finalized = {
        kind: group.kind,
        range: { ...block.range },
        instruction: group.instruction || "",
        wordLimit: extractWordLimit(block.rawText) || group.wordLimit || null,
        options: group.options ?? null,
        reusable: group.reusable ?? null,
        max: extractChoiceMaximum(block.rawText) || group.max || null,
        layout: group.layout,
        example: block.example ? group.example ?? null : null,
        items: group.items.map((item) => ({
            number: item.number,
            stem:
                COMPLETION_LAYOUT_KINDS.has(group.kind) ||
                ["note_completion", "table_completion", "flowchart_completion", "form_completion"].includes(group.kind)
                    ? null
                    : normalizeStemGap(item.stem),
            options: group.kind === "mcq" ? item.options ?? null : null,
            answer: null
        }))
    };
    validateLayout(finalized, location, warnings);
    const normalized = normalizeGroups(
        [finalized],
        answerMap,
        warnings,
        location
    )[0];
    trace.aiKind = aiKind;
    trace.itemsFound = finalized.items.length;
    Object.assign(block, trace);
    return normalized;
};

const runSplitReadingImport = async ({
    split,
    options,
    controller,
    usageTracker,
    sourceWarnings = [],
    answerMap = {},
    sourcePages = []
}) => {
    const passages = split.passages || [];
    const passageNumbers = passages.map((passage) => passage.number);
    if (
        !passages.length ||
        passageNumbers.some(
            (number, index) =>
                !Number.isInteger(number) ||
                number < 1 ||
                number > 3 ||
                (index > 0 && number <= passageNumbers[index - 1])
        )
    ) {
        throw new TestImportError(
            `Reading passages must be explicitly numbered 1, 2, and 3 and stay in source order; found ${passageNumbers.join(", ") || "none"}.`,
            422
        );
    }
    passages.forEach((passage, index) => {
        if (!String(passage.bodyText || "").trim()) {
            throw new TestImportError(
                `Passage ${index + 1} has no reading text. The incomplete test was not imported.`,
                422
            );
        }
    });

    const warnings = [...sourceWarnings, ...(split.warnings || [])];
    const jobs = [];
    split.passages.forEach((passage, passageIndex) => {
        (passage.blocks || []).forEach((block) => {
            block.rawText = block.rawText || block.text || "";
            Object.assign(block, {
            hintKind: null,
            aiKind: null,
            itemsFound: 0,
            retried: false,
            escalated: false,
            finishReason: null
            });
            jobs.push({
                block,
                passageIndex,
                location: `Passage ${passage.number}, blok ${block.range.from}-${block.range.to}`
            });
        });
    });
    const extracted = await mapWithConcurrency(
        jobs,
        getImportConcurrency(),
        ({ block, location }) =>
            extractBlock({
                block,
                module: "reading",
                options,
                controller,
                usageTracker,
                answerMap,
                location,
                warnings,
                trace: block
            })
    );
    const extractedPassages = split.passages.map((passage, passageIndex) => {
        const groups = jobs
            .map((job, index) => ({ job, group: extracted[index] }))
            .filter(({ job }) => job.passageIndex === passageIndex)
            .map(({ group }) => group);
        const pageReferences = getPassageSourcePages(
            passage.bodyText,
            sourcePages
        );
        return {
            number: passage.number,
            title: passage.title,
            bodyText: passage.bodyText,
            ...(pageReferences.length ? { sourcePages: pageReferences } : {}),
            blocks: passage.blocks,
            readingHtml: buildReadingHtml(passage.title, passage.bodyText),
            groups: sanitizeReadingGroups(groups)
        };
    });
    const importedPassages = extractedPassages;
    split.passages = importedPassages;

    addQuestionNumberWarnings(
        importedPassages.map((passage, index) => ({
            groups: passage.groups,
            label: `Passage ${index + 1}`
        })),
        warnings
    );
    const detectedQuestionNumbers = new Set();
    let weightedQuestionCount = 0;
    importedPassages.forEach((passage) => {
        passage.groups.forEach((group) => {
            if (group.kind === "mcq_multi") {
                weightedQuestionCount += Number(group.max) > 0
                    ? Number(group.max)
                    : 2;
                for (
                    let number = group.range.from;
                    number <= group.range.to;
                    number += 1
                ) {
                    detectedQuestionNumbers.add(number);
                }
            } else {
                (group.items || []).forEach((item) => {
                    detectedQuestionNumbers.add(item.number);
                    weightedQuestionCount += 1;
                });
            }
        });
    });
    if (detectedQuestionNumbers.size !== 40) {
        addWarning(
            warnings,
            `Stage 1/2 detected ${detectedQuestionNumbers.size} unique question fields; the complete Reading test should contain questions 1–40.`
        );
    }
    if (weightedQuestionCount !== 40) {
        addWarning(
            warnings,
            `Stage 2 detected ${weightedQuestionCount} weighted question fields; the complete Reading test should contain 40.`
        );
    }
    return { name: null, passages: importedPassages, warnings };
};

const runSplitListeningImport = async ({
    split,
    options,
    controller,
    usageTracker,
    sourceWarnings = [],
    answerMap = {}
}) => {
    const warnings = [...sourceWarnings];
    const jobs = [];
    split.parts.forEach((part, partIndex) => {
        (part.blocks || []).forEach((block) => {
            block.rawText = block.rawText || block.text || "";
            Object.assign(block, {
            hintKind: null,
            aiKind: null,
            itemsFound: 0,
            retried: false,
            escalated: false,
            finishReason: null
            });
            jobs.push({
                block,
                partIndex,
                location: `Part ${part.number}, blok ${block.range.from}-${block.range.to}`
            });
        });
    });
    const extracted = await mapWithConcurrency(
        jobs,
        getImportConcurrency(),
        ({ block, location }) =>
            extractBlock({
                block,
                module: "listening",
                options,
                controller,
                usageTracker,
                answerMap,
                location,
                warnings,
                trace: block
            })
    );
    const parts = split.parts.map((part, partIndex) => {
        const groups = jobs
            .map((job, index) => ({ job, group: extracted[index] }))
            .filter(({ job }) => job.partIndex === partIndex)
            .map(({ group }) => group);
        return {
            transcript:
                part.transcript === null
                    ? null
                    : sanitizeHtml(unwrapTranscriptText(part.transcript), {
                        allowedTags: LISTENING_HTML_TAGS,
                        allowedAttributes: {}
                    }),
            groups: sanitizeGroups(groups)
        };
    });

    addQuestionNumberWarnings(
        parts.map((part, index) => ({
            groups: part.groups,
            label: `Part ${split.parts[index].number}`
        })),
        warnings
    );
    return { name: null, parts, warnings };
};

const getSectionRanges = (split, module, lines) => {
    const sections = module === "reading" ? split?.passages || [] : split?.parts || [];
    return sections.map((section) => ({
        number: section.number,
        title: section.title || "",
        bodyText: section.bodyText || section.text || "",
        transcript: section.transcript || "",
        blocks: (section.blocks || []).map((block) => ({
            range: block.range,
            startLine: lines.find((line) => {
                const match = line.text.match(
                    /^\s*Questions?\s+(\d+)(?:\s*(?:[\u2013\u2014-]|to)\s*(\d+)|\s+and\s+(\d+))?\b/i
                );
                return match &&
                    Number(match[1]) === block.range.from &&
                    Number(match[2] || match[3] || match[1]) === block.range.to;
            })?.no ?? null
        }))
    }));
};

const getSegmentationDiagnostics = (split, module, lines, segmentation) => ({
    strategy: "regex",
    confidence: "medium",
    problems: [],
    passages: getSectionRanges(split, module, lines).map((section) => ({
        number: section.number,
        title: section.title,
        bodyWords: countWords(section.bodyText),
        blocks: section.blocks.map(({ range, startLine }) => ({ range, startLine }))
    })),
    ignoredRanges: segmentation?.ignoredRanges || []
});

const getSectionsIndicatedByQuestionRanges = (text, module) => {
    const sectionForQuestion = module === "reading"
        ? (number) => number <= 13 ? 1 : number <= 26 ? 2 : 3
        : (number) => Math.min(4, Math.floor((number - 1) / 10) + 1);
    const ranges = String(text || "")
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => {
            const match = line.match(
                /^\s*Questions?\s+(\d+)(?:\s*(?:[\u2013\u2014-]|to)\s*(\d+)|\s+and\s+(\d+))?\b/i
            );
            return match ? Number(match[1]) : null;
        })
        .filter(Number.isInteger);
    return new Set(ranges.map(sectionForQuestion));
};

const isRegexSplitClean = (split, module) => {
    const sections = module === "reading" ? split?.passages || [] : split?.parts || [];
    if (!sections.length || sections.length > (module === "reading" ? 3 : 4)) return false;
    if (split.warnings?.length) return false;
    if (module === "reading" && sections.length !== 3) return false;
    if (sections.some((section, index) => section.number !== index + 1)) return false;
    if (sections.some((section) => !(section.bodyText || section.text || "").trim())) return false;
    if (sections.some((section) => !section.blocks?.length)) return false;
    if (
        module === "reading" &&
        sections.some((section) => countWords(section.bodyText) < 150)
    ) return false;
    const ranges = sections.flatMap((section) => section.blocks || [])
        .map(({ range }) => range)
        .sort((left, right) => left.from - right.from);
    if (!ranges.length || ranges[0].from !== 1) return false;
    for (let index = 1; index < ranges.length; index += 1) {
        if (ranges[index].from !== ranges[index - 1].to + 1) return false;
    }
    return ranges[ranges.length - 1].to === 40;
};

const splitsDisagree = (left, right, module) => {
    const leftSections = getSectionRanges(left, module, []);
    const rightSections = getSectionRanges(right, module, []);
    if (leftSections.length !== rightSections.length) return true;
    return leftSections.some((section, index) => {
        const other = rightSections[index];
        return section.number !== other.number ||
            section.title.replace(/\s+/g, " ").trim() !==
                other.title.replace(/\s+/g, " ").trim() ||
            section.blocks.length !== other.blocks.length ||
            section.blocks.some((block, blockIndex) =>
                block.range.from !== other.blocks[blockIndex]?.range.from ||
                block.range.to !== other.blocks[blockIndex]?.range.to
            ) ||
            (module === "reading" &&
                section.bodyText.replace(/\s+/g, " ").trim() !==
                other.bodyText.replace(/\s+/g, " ").trim()) ||
            (module === "listening" &&
                section.transcript.replace(/\s+/g, " ").trim() !==
                other.transcript.replace(/\s+/g, " ").trim());
    });
};

const runAiTextSegmentation = async ({
    text,
    module,
    options,
    controller,
    usageTracker,
    modeOverride
}) => {
    const { lines } = numberLines(text);
    const configuredMode = modeOverride || process.env.AI_SEGMENTER || "auto";
    const mode = ["auto", "always", "off"].includes(
        String(configuredMode).toLowerCase()
    )
        ? String(configuredMode).toLowerCase()
        : "auto";
    const regexSplit = module === "reading"
        ? splitReadingText(text)
        : splitListeningText(text);
    const regexClean = isRegexSplitClean(regexSplit, module);
    const baseDiagnostics = getSegmentationDiagnostics(regexSplit, module, lines);
    baseDiagnostics.confidence = regexClean ? "high" : "low";
    baseDiagnostics.problems = regexClean
        ? []
        : regexSplit?.warnings?.length
            ? regexSplit.warnings
            : ["Regex segmentation did not satisfy the clean-split checks."];

    if (mode === "off" || (mode === "auto" && regexClean)) {
        return {
            split: regexSplit,
            strategy: "regex",
            diagnostics: baseDiagnostics,
            warnings: regexSplit?.warnings?.length
                ? regexSplit.warnings
                : regexSplit
                    ? []
                    : ["Passage ajratish aniq emas: the regex splitter could not identify the sections; using the single-call fallback."]
        };
    }

    const initialModel = process.env.AI_SEGMENTER_MODEL || options.model;
    const fallbackModel =
        process.env.AI_MODEL_FALLBACK ||
        (process.env.AI_SEGMENTER_MODEL &&
        process.env.AI_SEGMENTER_MODEL !== options.model
            ? process.env.AI_SEGMENTER_MODEL
            : null);
    const invoke = async (model, correction) => {
        const adapter = options.injectedAdapter || createProviderAdapter({
            provider: options.provider,
            model,
            systemPrompt: SEGMENTER_SYSTEM_PROMPT,
            responseSchema: TEST_IMPORT_SEGMENTATION_SCHEMA,
            schemaName: "ielts_test_segmentation",
            openaiClient: options.openaiClient,
            anthropicClient: options.anthropicClient
        });
        let output;
        try {
            output = await segmentWithAi({
                lines,
                module,
                adapter: (request) => requestWithRetry(adapter, {
                    ...request,
                    signal: controller.signal,
                    temperature: 0
                }),
                model,
                correction
            });
        } catch (error) {
            if (error instanceof SyntaxError) {
                usageTracker.add(error.usage);
                if (error.usage) {
                    console.info("AI_IMPORT_SEGMENTER_USAGE", JSON.stringify({
                        model,
                        usage: error.usage
                    }));
                }
                return {
                    segmentation: null,
                    usage: null,
                    problems: ["The AI returned invalid segmentation JSON."],
                    errors: ["The AI returned invalid segmentation JSON."]
                };
            }
            throw error;
        }
        usageTracker.add(output.usage);
        if (output.usage) {
            console.info("AI_IMPORT_SEGMENTER_USAGE", JSON.stringify({
                model,
                usage: output.usage
            }));
        }
        const problems = validateSegmentation(lines, output.segmentation, module);
        const errors = problems.filter((problem) => !problem.startsWith("Warning:"));
        return { ...output, problems, errors };
    };

    let strategy = "ai";
    const attemptProblems = [];
    let latest = await invoke(initialModel);
    if (latest.errors.length) {
        attemptProblems.push(...latest.errors);
        strategy = "ai+retry";
        latest = await invoke(
            initialModel,
            `CORRECTIVE REQUEST: The previous segmentation failed validation: ${latest.errors.join(" ")} Return a corrected JSON object.`
        );
    }
    if (latest.errors.length && fallbackModel && fallbackModel !== initialModel) {
        attemptProblems.push(...latest.errors);
        strategy = "ai+fallback-model";
        latest = await invoke(fallbackModel);
    }
    latest.problems = [...new Set([...attemptProblems, ...latest.problems])];

    if (latest?.errors?.length) {
        const problems = latest.problems || latest.errors;
        const warning = `Passage ajratish aniq emas: ${problems.join(" ")}`;
        if (regexSplit) {
            return {
                split: regexSplit,
                strategy: "regex-fallback",
                diagnostics: {
                    ...baseDiagnostics,
                    strategy: "regex-fallback",
                    confidence: "low",
                    problems
                },
                warnings: [...(regexSplit.warnings || []), warning]
            };
        }
        return {
            split: null,
            strategy: "regex-fallback",
            diagnostics: {
                ...baseDiagnostics,
                strategy: "regex-fallback",
                confidence: "low",
                problems
            },
            warnings: [warning]
        };
    }

    const split = applySegmentation(lines, latest.segmentation);
    const validationWarnings = latest.problems.filter((problem) =>
        problem.startsWith("Warning:")
    );
    const disagreement = regexSplit && splitsDisagree(regexSplit, split, module);
    const warnings = [
        ...(split.warnings || []),
        ...validationWarnings,
        ...(latest.segmentation.problems || []),
        ...(latest.segmentation.confidence === "low" &&
        !(latest.segmentation.problems || []).length
            ? ["AI segmentation confidence is low."]
            : []),
        ...(mode === "always" && disagreement
            ? ["AI segmentation disagrees with the regex splitter."]
            : [])
    ];
    const diagnostics = {
        strategy,
        confidence: latest.segmentation.confidence,
        problems: [...(latest.problems || []), ...(latest.segmentation.problems || [])],
        passages: getSectionRanges(split, module, lines).map((section) => ({
            number: section.number,
            title: section.title,
            bodyWords: countWords(section.bodyText),
            blocks: section.blocks
        })),
        ignoredRanges: latest.segmentation.ignoredRanges || []
    };
    return { split, strategy, diagnostics, warnings, segmentation: latest.segmentation };
};

const getFallbackSectionIndex = (number, module) => {
    if (module === "listening") {
        return number <= 10 ? 0 : number <= 20 ? 1 : number <= 30 ? 2 : 3;
    }
    return number <= 13 ? 0 : number <= 26 ? 1 : 2;
};

const finalizeFallbackGroups = ({
    groups,
    module,
    text,
    answerMap,
    warnings
}) => {
    const sectionCount = module === "reading" ? 3 : 4;
    const sectionGroups = Array.from({ length: sectionCount }, () => []);
    groups.forEach((sourceGroup) => {
        const items = Array.isArray(sourceGroup.items) ? sourceGroup.items : [];
        if (!items.length) {
            addWarning(warnings, "Fallback extraction returned a question group with no items.");
            return;
        }
        const buckets = new Map();
        items.forEach((item) => {
            const index = getFallbackSectionIndex(item.number, module);
            if (!buckets.has(index)) buckets.set(index, []);
            buckets.get(index).push(item);
        });
        buckets.forEach((sectionItems, sectionIndex) => {
            const numbers = sectionItems.map((item) => item.number).sort((a, b) => a - b);
            const range = {
                from: sourceGroup.kind === "mcq_multi" ? numbers[0] : numbers[0],
                to: numbers[numbers.length - 1]
            };
            const expected = sourceGroup.kind === "mcq_multi"
                ? [range.from]
                : Array.from(
                    { length: range.to - range.from + 1 },
                    (_, index) => range.from + index
                );
            const found = new Set(numbers);
            const missing = expected.filter((number) => !found.has(number));
            const duplicated = numbers.filter(
                (number, index) => numbers.indexOf(number) !== index
            );
            if (missing.length || duplicated.length) {
                addWarning(
                    warnings,
                    `Savol ${missing.join(", ") || duplicated.join(", ")} topilmadi (Fallback ${module === "reading" ? `Passage ${sectionIndex + 1}` : `Part ${sectionIndex + 1}`}, blok ${range.from}-${range.to}).`
                );
            }
            const group = {
                kind: sourceGroup.kind,
                range,
                instruction: sourceGroup.instruction,
                wordLimit: extractWordLimit(sourceGroup.instruction) ||
                    sourceGroup.wordLimit ||
                    null,
                options: sourceGroup.options,
                reusable: sourceGroup.reusable,
                max: sourceGroup.max,
                layout: null,
                example: sourceGroup.example,
                items: sectionItems.map((item) => ({
                    number: item.number,
                    stem: COMPLETION_LAYOUT_KINDS.has(sourceGroup.kind)
                        ? null
                        : normalizeStemGap(item.stem),
                    options: sourceGroup.kind === "mcq" ? item.options : null,
                    answer: null
                }))
            };
            if (COMPLETION_LAYOUT_KINDS.has(group.kind)) {
                const layout = buildCompletionLayout(text, range);
                group.layout = layout.layout;
                if (layout.missing.length) {
                    addWarning(
                        warnings,
                        `Savol ${layout.missing.join(", ")} uchun layout gap topilmadi (Fallback blok ${range.from}-${range.to}).`
                    );
                }
            }
            const normalized = normalizeGroups(
                [group],
                answerMap,
                warnings,
                module === "reading"
                    ? `Passage ${sectionIndex + 1}, blok ${range.from}-${range.to}`
                    : `Part ${sectionIndex + 1}, blok ${range.from}-${range.to}`
            )[0];
            sectionGroups[sectionIndex].push(normalized);
        });
    });
    return sectionGroups;
};

const runFallbackImport = async ({
    testJson,
    module,
    input,
    answerMap,
    warnings
}) => {
    const groups = finalizeFallbackGroups({
        groups: testJson.groups || [],
        module,
        text: input.text || "",
        answerMap,
        warnings
    });
    if (module === "reading") {
        const passages = groups.map((passageGroups, index) => ({
            readingHtml:
                index === 0 && input.text
                    ? buildReadingHtml("", input.text)
                    : "",
            groups: passageGroups
        }));
        passages.forEach((passage, index) => {
            if (!passage.groups.length) {
                addWarning(warnings, `Passage ${index + 1} has no question groups.`);
            }
        });
        return { name: testJson.name ?? null, passages, warnings };
    }
    const allParts = groups.map((partGroups) => ({
        transcript: null,
        groups: partGroups
    }));
    let lastNonemptyPart = allParts.reduce(
        (last, part, index) => part.groups.length ? index : last,
        -1
    );
    const parts = allParts.slice(0, Math.max(1, lastNonemptyPart + 1));
    parts.forEach((part, index) => {
        if (!part.groups.length) {
            addWarning(warnings, `Part ${index + 1} has no question groups.`);
        }
    });
    addQuestionNumberWarnings(
        parts.map((part, index) => ({
            groups: part.groups,
            label: `Part ${index + 1}`
        })),
        warnings
    );
    return { name: testJson.name ?? null, parts, warnings };
};

const extractTestFromFile = async (
    input,
    {
        module = "reading",
        provider = process.env.AI_PROVIDER,
        model = process.env.AI_MODEL,
        openaiClient,
        anthropicClient,
        adapter: injectedAdapter,
        onUsage
    } = {}
) => {
    const moduleConfig = moduleConfigs[module];
    if (!moduleConfig) {
        throw new TestImportError(
            "module must be either reading or listening.",
            400
        );
    }
    if (!model) {
        throw new TestImportError("AI_MODEL must be configured.", 503);
    }

    const controller = new AbortController();
    const usageTracker = createUsageTracker(onUsage);
    const diagnosticsEnabled =
        String(process.env.AI_IMPORT_DEBUG || "").toLowerCase() === "true";
    const sourceWarnings = Array.isArray(input?.warnings)
        ? input.warnings.filter((warning) => typeof warning === "string")
        : [];
    const extractedAnswers =
        typeof input?.text === "string"
            ? extractAnswerKey(input.text)
            : { text: "", answerMap: {}, found: false };
    const normalizedInput = typeof input?.text === "string"
        ? { ...input, text: extractedAnswers.text }
        : input;
    const answerMap = extractedAnswers.answerMap;
    if (!extractedAnswers.found) {
        addWarning(sourceWarnings, "Answer key not found; answers are null.");
    } else if (!Object.keys(answerMap).length) {
        addWarning(sourceWarnings, "Answer key found but no answer entries could be parsed.");
    }
    const options = {
        injectedAdapter,
        provider,
        model,
        openaiClient,
        anthropicClient
    };
    const timeout = setTimeout(
        () => controller.abort(),
        REQUEST_TIMEOUT_MS
    );
    let diagnosticSplit = null;
    let extractionMode = "fallback";
    let segmentationDiagnostics = null;

    try {
        if (typeof input?.text === "string") {
            const segmentation = await runAiTextSegmentation({
                text: input.text,
                module,
                options,
                controller,
                usageTracker,
                modeOverride: input?.forceSegmentation ? "always" : undefined
            });
            segmentationDiagnostics = segmentation.diagnostics;
            sourceWarnings.push(...segmentation.warnings);
            if (
                !segmentation.split &&
                !input?.forceSegmentation &&
                String(process.env.AI_SEGMENTER || "auto").toLowerCase() === "off" &&
                module === "reading"
            ) {
                const headingNumbers = [
                    ...new Set(getReadingHeadings(input.text).map(({ number }) => number))
                ];
                if (headingNumbers.length) {
                    throw new TestImportError(
                        `Reading import requires explicitly numbered passages 1, 2, and 3; found ${headingNumbers.join(", ")}.`,
                        422
                    );
                }
            }
            if (segmentation.split) {
                const actualSectionCount = module === "reading"
                    ? segmentation.split.passages?.length || 0
                    : segmentation.split.parts?.length || 0;
                const indicatedSectionCount = getSectionsIndicatedByQuestionRanges(
                    input.text,
                    module
                ).size;
                if (actualSectionCount < indicatedSectionCount) {
                    addWarning(
                        sourceWarnings,
                        `Passage ajratish aniq emas: ${actualSectionCount} section(s) were found for ${indicatedSectionCount} question-range sections.`
                    );
                }
                extractionMode = segmentation.strategy;
                diagnosticSplit = segmentation.split;
                const result = module === "reading"
                    ? await runSplitReadingImport({
                        split: segmentation.split,
                        options,
                        controller,
                        usageTracker,
                        sourceWarnings,
                        answerMap,
                        sourcePages: normalizedInput?.document?.pages || []
                    })
                    : await runSplitListeningImport({
                        split: segmentation.split,
                        options,
                        controller,
                        usageTracker,
                        sourceWarnings,
                        answerMap
                    });
                if (diagnosticsEnabled) {
                    result.diagnostics = buildImportDiagnostics(
                        input.text,
                        segmentation.split,
                        segmentation.strategy
                    );
                    result.diagnostics.segmentation = segmentationDiagnostics;
                    logImportDiagnostics(result.diagnostics);
                }
                return result;
            }
        }

        const config = {
            systemPrompt: moduleConfig.systemPrompt,
            responseSchema: moduleConfig.responseSchema,
            schemaName: moduleConfig.schemaName
        };
        const testJson = await extractValidatedJson({
            input: normalizedInput,
            config,
            validator: validators[module],
            ...options,
            controller,
            usageTracker
        });
        const warnings = [...sourceWarnings];
        const result = await runFallbackImport({
            testJson,
            module,
            input: normalizedInput || {},
            answerMap,
            warnings
        });
        const outputSections = module === "reading"
            ? result.passages
            : result.parts;
        diagnosticSplit = module === "reading"
            ? {
                passages: outputSections.map((passage, index) => ({
                    number: index + 1,
                    bodyText: passage.readingHtml,
                    blocks: passage.groups.map((group) => ({
                        range: group.range,
                        hintKind: null,
                        aiKind: group.kind,
                        itemsFound: group.items.length,
                        retried: false,
                        escalated: false,
                        finishReason: null
                    }))
                }))
            }
            : {
                parts: outputSections.map((part, index) => ({
                    number: index + 1,
                    text: part.transcript || "",
                    blocks: part.groups.map((group) => ({
                        range: group.range,
                        hintKind: null,
                        aiKind: group.kind,
                        itemsFound: group.items.length,
                        retried: false,
                        escalated: false,
                        finishReason: null
                    }))
                }))
            };
        if (diagnosticsEnabled) {
            result.diagnostics = buildImportDiagnostics(
                input?.text || "",
                diagnosticSplit,
                "fallback"
            );
            if (segmentationDiagnostics) {
                result.diagnostics.segmentation = segmentationDiagnostics;
            }
            logImportDiagnostics(result.diagnostics);
        }
        return result;
    } catch (error) {
        if (diagnosticsEnabled && error && typeof error === "object") {
            error.diagnostics = buildImportDiagnostics(
                input?.text || "",
                diagnosticSplit,
                extractionMode
            );
            if (segmentationDiagnostics) {
                error.diagnostics.segmentation = segmentationDiagnostics;
            }
            logImportDiagnostics(error.diagnostics);
        }
        throw error;
    } finally {
        clearTimeout(timeout);
    }
};

module.exports = {
    MAX_FILE_SIZE,
    REQUEST_TIMEOUT_MS,
    TestImportError,
    createProviderAdapter,
    extractTestFromFile,
    getMimeType,
    normalizeMimeType,
    prepareTestFile
};
