const Ajv = require("ajv");
const Anthropic = require("@anthropic-ai/sdk");
const mammoth = require("mammoth");
const OpenAI = require("openai");
const pdfParse = require("pdf-parse");
const sanitizeHtml = require("sanitize-html");
const { decodeHTML } = require("entities");
const { TextDecoder } = require("node:util");

const {
    LISTENING_GROUPS_SCHEMA,
    LISTENING_PART_SYSTEM_PROMPT,
    LISTENING_SYSTEM_PROMPT,
    LISTENING_TEST_JSON_SCHEMA,
    READING_GROUPS_SCHEMA,
    READING_PASSAGE_SYSTEM_PROMPT,
    SYSTEM_PROMPT,
    TEST_JSON_SCHEMA
} = require("./testImportSchema");
const { createAnthropicAdapter } = require("./testImportProviders/anthropic");
const { createOpenAiAdapter } = require("./testImportProviders/openai");
const { TestImportError } = require("./testImportError");
const {
    countReadingPassageHeadings,
    splitListeningText,
    splitReadingText
} = require("./testImportSplit");

const MAX_FILE_SIZE = 15 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120000;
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
    "span"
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
const moduleConfigs = {
    reading: {
        systemPrompt: SYSTEM_PROMPT,
        responseSchema: TEST_JSON_SCHEMA,
        schemaName: "ielts_test",
        groupsSystemPrompt: READING_PASSAGE_SYSTEM_PROMPT,
        groupsSchema: READING_GROUPS_SCHEMA,
        groupsSchemaName: "ielts_reading_groups"
    },
    listening: {
        systemPrompt: LISTENING_SYSTEM_PROMPT,
        responseSchema: LISTENING_TEST_JSON_SCHEMA,
        schemaName: "ielts_listening_test",
        groupsSystemPrompt: LISTENING_PART_SYSTEM_PROMPT,
        groupsSchema: LISTENING_GROUPS_SCHEMA,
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
        ajv.compile(config.groupsSchema)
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
    const sanitizedHtml = sanitizeHtml(html, {
        allowedTags: IMPORT_HTML_TAGS,
        allowedAttributes: {},
        nonTextTags: IMPORT_HTML_NON_TEXT_TAGS
    });
    const textWithSeparators = addListMarkers(sanitizedHtml)
        .replace(/<\/(?:td|th)\s*>/gi, "\t")
        .replace(/<br\b[^>]*>/gi, "\n")
        .replace(/<\/(?:p|h[1-6]|div|tr|table)\s*>/gi, "\n")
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
            if (listIndex < 0 || listCounters[listIndex] === null) {
                return "\n- ";
            }
            const number = listCounters[listIndex];
            listCounters[listIndex] += 1;
            return `\n${number}. `;
        }
    );
};

const prepareTestFile = async (file) => {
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
        const text =
            extension === "html" || extension === "htm"
                ? htmlToText(decoded)
                : decoded;
        return {
            text: ensureReadableText(text),
            mimeType
        };
    }

    if (extension === "docx") {
        try {
            const result = await mammoth.extractRawText({ buffer: file.buffer });
            if (!result.value.trim()) {
                throw new TestImportError(
                    "No readable text was found in the DOCX file.",
                    422
                );
            }
            return { text: result.value, mimeType };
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
            const result = await pdfParse(file.buffer);
            if (!result.text.trim()) {
                throw new TestImportError(
                    "No selectable text was found in the PDF. Please use a text-based PDF or image file.",
                    422
                );
            }
            return { text: result.text, mimeType };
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
            schemaName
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
            responseSchema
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

const sanitizePassageHtml = (testJson) => ({
    ...testJson,
    passages: testJson.passages.map((passage) => ({
        ...passage,
        readingHtml: sanitizeHtml(passage.readingHtml, {
            allowedTags: ["p", "strong", "h3", "br"],
            allowedAttributes: {}
        })
    }))
});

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

const sanitizeListeningGroups = (groups) =>
    groups.map((group) => ({
        ...group,
        template:
            group.template === null
                ? null
                : sanitizeHtml(group.template, {
                    allowedTags: LISTENING_HTML_TAGS,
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
                : sanitizeHtml(part.transcript, {
                    allowedTags: LISTENING_HTML_TAGS,
                    allowedAttributes: {}
                }),
        groups: sanitizeListeningGroups(part.groups)
    }))
});

const escapeHtml = (value) =>
    String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const buildReadingHtml = (title, bodyText) => {
    const paragraphs = String(bodyText || "")
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter(Boolean)
        .map(
            (paragraph) =>
                `<p>${paragraph
                    .split("\n")
                    .map((line) => escapeHtml(line.trim()))
                    .join("<br>")}</p>`
        );
    if (title) {
        paragraphs.unshift(`<p><strong>${escapeHtml(title)}</strong></p>`);
    }
    return paragraphs.join("");
};

const addWarning = (warnings, warning) => {
    if (!warnings.includes(warning)) warnings.push(warning);
};

const normalizeAnswer = (answer, group, item, warnings, location) => {
    if (answer === null || answer === undefined) return null;

    const trimmed = String(answer).trim();
    if (!trimmed) return "";
    const type = group.type;

    if (type === "mcq") {
        const normalized = trimmed.toUpperCase();
        const optionLabels =
            Array.isArray(item.options) && item.options.length
                ? item.options.map((_, index) =>
                    String.fromCharCode(65 + index)
                )
                : Array.isArray(group.options) &&
                    group.options.every((option) => /^[A-Z]$/i.test(option))
                    ? group.options.map((option) => option.toUpperCase())
                    : [];
        if (optionLabels.length && !optionLabels.includes(normalized)) {
            addWarning(
                warnings,
                `${location} has an MCQ answer that is not one of its option letters.`
            );
            return null;
        }
        return normalized;
    }

    if (type === "checkbox") {
        const normalized = trimmed
            .replace(/\band\b/gi, ",")
            .split(/[,/&+]/)
            .map((option) => option.trim().toUpperCase())
            .filter(Boolean)
            .join(", ");
        const allowed = Array.isArray(group.options)
            ? group.options.map((option) => option.trim().toUpperCase())
            : [];
        if (
            allowed.length &&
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

    if (type === "matching") {
        const options = Array.isArray(group.options) ? group.options : [];
        const match = options.find(
            (option) => option.trim().toLowerCase() === trimmed.toLowerCase()
        );
        if (options.length && !match) {
            addWarning(
                warnings,
                `${location} has a matching answer that is not one of its option labels.`
            );
            return null;
        }
        return match || trimmed;
    }

    if (type === "tfng" || type === "ynng") {
        const normalized = trimmed.toUpperCase();
        const aliases =
            type === "tfng"
                ? {
                    TRUE: "True",
                    T: "True",
                    FALSE: "False",
                    F: "False",
                    "NOT GIVEN": "Not Given",
                    NG: "Not Given"
                }
                : {
                    YES: "Yes",
                    Y: "Yes",
                    NO: "No",
                    N: "No",
                    "NOT GIVEN": "Not Given",
                    NG: "Not Given"
                };
        return aliases[normalized] || trimmed;
    }

    if (type === "short") {
        return trimmed
            .split("/")
            .map((alternative) => alternative.trim())
            .filter(Boolean)
            .join(" / ");
    }

    return trimmed;
};

const normalizeGroups = (groups, answerKeyExists, warnings, location) =>
    groups.map((group) => ({
        ...group,
        items: group.items.map((item) => {
            const itemLocation = `${location}, question ${item.number}`;
            const answer = normalizeAnswer(
                item.answer,
                group,
                item,
                warnings,
                itemLocation
            );
            if (answerKeyExists && answer === null) {
                addWarning(
                    warnings,
                    `${itemLocation} has no answer although an answer key was found.`
                );
            }
            return { ...item, answer };
        })
    }));

const addQuestionNumberWarnings = (groupsBySection, warnings) => {
    const numbers = [];
    groupsBySection.forEach(({ groups, label }) => {
        if (!groups.length) {
            addWarning(warnings, `${label} has no question groups.`);
        }
        groups.forEach((group) => {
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
    location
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
            }
        } catch (error) {
            if (controller.signal.aborted) {
                throw new TestImportError(
                    "The AI request timed out after 120 seconds. Please try again.",
                    504
                );
            }
            throw error;
        }

        try {
            const parsed = parseModelJson(getOutputContent(output));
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

const hasAnswerKey = (text) =>
    /^\s*(?:ANSWERS?|ANSWER\s*KEY|KEY)\b/im.test(String(text || ""));

const buildPassagePromptText = (questionsText, answerKeyText) => {
    const source = questionsText || "No question text was found for this passage.";
    if (!answerKeyText) return source;
    return `${source}\n\nAnswer key (use only the answers for question numbers that appear in these questions):\n${answerKeyText}`;
};

const runSplitReadingImport = async ({
    split,
    options,
    controller,
    usageTracker
}) => {
    const warnings = [];
    const passages = [];

    for (const passage of split.passages) {
        const label = `Passage ${passage.number}`;
        const result = await extractValidatedJson({
            input: {
                text: buildPassagePromptText(
                    passage.questionsText,
                    split.answerKeyText
                )
            },
            config: {
                systemPrompt: moduleConfigs.reading.groupsSystemPrompt,
                responseSchema: moduleConfigs.reading.groupsSchema,
                schemaName: moduleConfigs.reading.groupsSchemaName
            },
            validator: groupsValidators.reading,
            ...options,
            controller,
            usageTracker,
            location: label
        });
        const groups = normalizeGroups(
            result.groups,
            Boolean(split.answerKeyText),
            warnings,
            label
        );
        passages.push({
            readingHtml: buildReadingHtml(passage.title, passage.bodyText),
            groups
        });
    }

    addQuestionNumberWarnings(
        passages.map((passage, index) => ({
            groups: passage.groups,
            label: `Passage ${split.passages[index].number}`
        })),
        warnings
    );
    return { name: null, passages, warnings };
};

const runSplitListeningImport = async ({
    split,
    options,
    controller,
    usageTracker
}) => {
    const warnings = [];
    const parts = [];

    for (const part of split.parts) {
        const label = `Part ${part.number}`;
        const result = await extractValidatedJson({
            input: {
                text: buildPassagePromptText(part.text, split.answerKeyText)
            },
            config: {
                systemPrompt: moduleConfigs.listening.groupsSystemPrompt,
                responseSchema: moduleConfigs.listening.groupsSchema,
                schemaName: moduleConfigs.listening.groupsSchemaName
            },
            validator: groupsValidators.listening,
            ...options,
            controller,
            usageTracker,
            location: label
        });
        parts.push({
            transcript:
                part.transcript === null
                    ? null
                    : sanitizeHtml(part.transcript, {
                        allowedTags: LISTENING_HTML_TAGS,
                        allowedAttributes: {}
                    }),
            groups: sanitizeListeningGroups(
                normalizeGroups(
                    result.groups,
                    Boolean(split.answerKeyText),
                    warnings,
                    label
                )
            )
        });
    }

    addQuestionNumberWarnings(
        parts.map((part, index) => ({
            groups: part.groups,
            label: `Part ${split.parts[index].number}`
        })),
        warnings
    );
    return { name: null, parts, warnings };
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

    try {
        if (module === "reading" && typeof input?.text === "string") {
            const split = splitReadingText(input.text);
            if (split) {
                return await runSplitReadingImport({
                    split,
                    options,
                    controller,
                    usageTracker
                });
            }
        }

        if (module === "listening" && typeof input?.text === "string") {
            const split = splitListeningText(input.text);
            if (split) {
                return await runSplitListeningImport({
                    split,
                    options,
                    controller,
                    usageTracker
                });
            }
        }

        const config = {
            systemPrompt: moduleConfig.systemPrompt,
            responseSchema: moduleConfig.responseSchema,
            schemaName: moduleConfig.schemaName
        };
        const testJson = await extractValidatedJson({
            input,
            config,
            validator: validators[module],
            ...options,
            controller,
            usageTracker
        });
        const answerKeyExists = hasAnswerKey(input?.text);

        if (module === "listening") {
            const sanitized = sanitizeListeningHtml(testJson);
            const warnings = [];
            const parts = sanitized.parts.map((part, index) => ({
                ...part,
                groups: normalizeGroups(
                    part.groups,
                    answerKeyExists,
                    warnings,
                    `Part ${index + 1}`
                )
            }));
            addQuestionNumberWarnings(
                parts.map((part, index) => ({
                    groups: part.groups,
                    label: `Part ${index + 1}`
                })),
                warnings
            );
            return { ...sanitized, parts, warnings };
        }

        let extracted = testJson;
        const passageCount = countReadingPassageHeadings(input?.text);
        if (typeof input?.text === "string" && passageCount > extracted.passages.length) {
            extracted = await extractValidatedJson({
                input,
                config,
                validator: validators[module],
                ...options,
                controller,
                usageTracker
            });
        }

        const warnings = [];
        const normalized = {
            ...extracted,
            passages: extracted.passages.map((passage, index) => ({
                ...passage,
                groups: normalizeGroups(
                    passage.groups,
                    answerKeyExists,
                    warnings,
                    `Passage ${index + 1}`
                )
            }))
        };
        const sanitized = sanitizePassageHtml(normalized);
        if (passageCount > sanitized.passages.length) {
            addWarning(
                warnings,
                `The input contains ${passageCount} passage headings but the AI returned ${sanitized.passages.length} passages.`
            );
        }
        addQuestionNumberWarnings(
            sanitized.passages.map((passage, index) => ({
                groups: passage.groups,
                label: `Passage ${index + 1}`
            })),
            warnings
        );
        return { ...sanitized, warnings };
    } finally {
        clearTimeout(timeout);
    }
};

module.exports = {
    MAX_FILE_SIZE,
    REQUEST_TIMEOUT_MS,
    TestImportError,
    extractTestFromFile,
    getMimeType,
    normalizeMimeType,
    prepareTestFile
};
