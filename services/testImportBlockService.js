const Ajv = require("ajv");
const sanitizeHtml = require("sanitize-html");
const {
    createProviderAdapter,
    REQUEST_TIMEOUT_MS,
    TestImportError
} = require("./testImportService");
const {
    IMPORT_BLOCK_SCHEMA,
    QUESTION_GROUP_SCHEMA,
    QUESTION_TOKEN_NAMES,
    QUESTION_TYPE_TOKEN_MAP,
    QUESTION_TYPES
} = require("./testImportBlockSchema");
const { BLOCK_SYSTEM_PROMPT, buildBlockPrompt } = require("./testImportBlockPrompts");

const ajv = new Ajv({ allErrors: true });
const validateQuestionGroupSchema = ajv.compile(QUESTION_GROUP_SCHEMA);
const ALLOWED_HTML_TAGS = [
    "p", "h3", "strong", "em", "br", "ul", "li", "table", "thead",
    "tbody", "tr", "th", "td"
];
const TOKEN_PATTERN = /\[\[([^\]]+)\]\]/g;
const DEFAULT_MAX_BLOCK_CHARS = 50000;

const getMaxBlockChars = () => {
    const configured = Number.parseInt(process.env.AI_IMPORT_MAX_BLOCK_CHARS || "", 10);
    return Number.isInteger(configured) && configured > 0
        ? Math.min(configured, 200000)
        : DEFAULT_MAX_BLOCK_CHARS;
};

const getBlockTimeoutMs = () => {
    const configured = Number.parseInt(process.env.AI_IMPORT_BLOCK_TIMEOUT_MS || "", 10);
    return Number.isInteger(configured) && configured > 0
        ? Math.min(configured, 300000)
        : REQUEST_TIMEOUT_MS;
};

const parseJson = (output) => {
    const text = String(output || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    return JSON.parse(text);
};

const getExpectedNumbers = (questionsText) => {
    const ranges = [
        ...String(questionsText).matchAll(
            /\bquestions?\s*(\d{1,3})\s*(?:-|–|—|to)\s*(\d{1,3})\b/gi
        )
    ];
    if (ranges.length) {
        const numbers = [];
        for (const range of ranges) {
            const from = Number(range[1]);
            const to = Number(range[2]);
            if (to < from || to - from >= 200) return [];
            numbers.push(...Array.from(
                { length: to - from + 1 },
                (_, index) => from + index
            ));
        }
        return [...new Set(numbers)];
    }

    const numbers = [];
    for (const line of String(questionsText).split(/\r?\n/)) {
        const match = line.match(/^\s*\(?(\d{1,3})\)?[.)]?\s+\S/);
        if (match) numbers.push(Number(match[1]));
    }
    return [...new Set(numbers)];
};

const isContinuous = (numbers) =>
    numbers.length > 0 &&
    numbers.every((number, index) =>
        Number.isInteger(number) && number === numbers[0] + index
    );

const normalizeTypeName = (value) => String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

const QUESTION_TYPE_ALIASES = new Map(
    QUESTION_TYPES.map((type) => [normalizeTypeName(type), type])
);
[
    ["mc", "Multiple choice"],
    ["multiple choice questions", "Multiple choice"],
    ["multiple-choice", "Multiple choice"],
    ["mcq", "MCQ (matnli)"],
    ["multiple choice text", "MCQ (matnli)"],
    ["multiple choice (text)", "MCQ (matnli)"],
    ["checkbox two", "Checkbox (2)"],
    ["checkbox three", "Checkbox (3)"],
    ["true false not given", "T/F/NG"],
    ["true/false/not given", "T/F/NG"],
    ["tfng", "T/F/NG"],
    ["yes no not given", "Y/N/NG"],
    ["yes/no/not given", "Y/N/NG"],
    ["ynng", "Y/N/NG"],
    ["short-answer", "Short answer"],
    ["note completion", "Note completion (2 words)"],
    ["flow chart completion", "Flow-chart completion"],
    ["summary", "Summary completion"],
    ["summary with word list", "Summary (word list)"],
    ["summary completion with word list", "Summary (word list)"]
].forEach(([alias, type]) => QUESTION_TYPE_ALIASES.set(normalizeTypeName(alias), type));

const normalizeQuestionType = (value) =>
    QUESTION_TYPE_ALIASES.get(normalizeTypeName(value)) || null;

const validateTokens = (html, expectedCount) => {
    const tokens = [...String(html).matchAll(TOKEN_PATTERN)].map((match) => match[1]);
    let questionCount = 0;
    for (const rawToken of tokens) {
        const [name, rawOptions = ""] = rawToken.split(/:(.*)/s);
        if (!QUESTION_TOKEN_NAMES.has(name)) {
            return "The response contains a token not supported by the creator.";
        }
        if (name === "matching-example") continue;
        questionCount += 1;
        if (name === "mcq") {
            const choices = rawOptions.split(":")[0].split("|").filter(Boolean);
            if (choices.length !== 4) return "MCQ tokens must have exactly four options.";
        } else if (
            ["matching-information", "matching-features",
                "matching-sentence-endings", "summary-with-list"]
                .includes(name) &&
            rawOptions.split(":")[0].split("|").filter(Boolean).length < 2
        ) {
            return "Option-list tokens must include at least two options.";
        } else if (
            name === "diagram-label" &&
            rawOptions &&
            rawOptions.split(":")[0].split("|").filter(Boolean).length < 2
        ) {
            return "Diagram select tokens must include at least two options.";
        } else if (name === "checkbox" && !["2", "3"].includes(rawOptions.trim())) {
            return "Checkbox tokens must request two or three answers.";
        }
    }
    return questionCount === expectedCount
        ? null
        : `The response has ${questionCount} question tokens for ${expectedCount} question numbers.`;
};

const validateGroup = (group) => {
    if (!validateQuestionGroupSchema(group)) {
        return ajv.errorsText(validateQuestionGroupSchema.errors, { separator: "; " });
    }

    if (!group.html.trim()) return "Question group HTML is empty.";
    if (group.questionNumbers.some((number) => !Number.isInteger(number) || number < 1)) {
        return "Question numbers must be positive integers.";
    }
    if (new Set(group.questionNumbers).size !== group.questionNumbers.length) {
        return "Question numbers must be unique.";
    }
    if (group.type !== "Matching example" &&
        (!group.questionNumbers.length || !isContinuous(group.questionNumbers))) {
        return "Question numbers must be continuous within each question group.";
    }

    const tokenNames = [...group.html.matchAll(TOKEN_PATTERN)]
        .map((match) => match[1].split(":", 1)[0])
        .filter((name) => name !== "matching-example");
    const expectedToken = QUESTION_TYPE_TOKEN_MAP[group.type];
    if (group.type !== "Matching example" &&
        tokenNames.some((name) => name !== expectedToken)) {
        return "Question tokens do not match the declared question type.";
    }
    if (group.type === "Matching example" &&
        [...group.html.matchAll(TOKEN_PATTERN)].some(
            (match) => match[1].split(":", 1)[0] !== "matching-example"
        )) {
        return "A matching example group may contain only example tokens.";
    }
    if (group.type === "Diagram label (select)" &&
        [...group.html.matchAll(TOKEN_PATTERN)].some((match) => {
            const [name, rawOptions = ""] = match[1].split(/:(.*)/s);
            return name === "diagram-label" &&
                rawOptions.split(":")[0].split("|").filter(Boolean).length < 2;
        })) {
        return "Diagram select tokens must include at least two options.";
    }

    return validateTokens(group.html, group.questionNumbers.length);
};

const normalizeGeneratedGroup = (group) => {
    const type = normalizeQuestionType(group?.type);
    if (!type) return { error: "Unknown question type; group was skipped." };

    const normalized = {
        type,
        html: typeof group?.html === "string" ? group.html : "",
        questionNumbers: Array.isArray(group?.questionNumbers)
            ? group.questionNumbers.filter(Number.isInteger)
            : [],
        answers: Array.isArray(group?.answers)
            ? group.answers
                .filter((answer) => answer && Number.isInteger(answer.number))
                .map((answer) => ({
                    number: answer.number,
                    value: typeof answer.value === "string" ? answer.value : ""
                }))
            : []
    };

    const error = validateGroup(normalized);
    return error ? { error } : { group: normalized };
};

const countWords = (value) =>
    String(value || "").match(/[\p{L}\p{N}]+/gu)?.length || 0;

const normalizeFormattedPassage = (input, generated) => {
    const original = String(input.passageText || "");
    if (!original.trim()) return { passageText: original, warning: null };

    const formatted = typeof generated === "string"
        ? generated.replace(/\r\n?/g, "\n").trim()
        : "";
    if (!formatted) {
        return {
            passageText: original,
            warning: "The AI returned no formatted passage, so the supplied passage was kept."
        };
    }

    const originalWords = countWords(original);
    const ratio = originalWords ? countWords(formatted) / originalWords : 1;
    if (ratio < 0.97 || ratio > 1.03) {
        return {
            passageText: original,
            warning: "The AI passage differed from the supplied passage, so the supplied passage was kept."
        };
    }

    return {
        passageText: formatted,
        warning: null
    };
};

const validateBlock = (result, input) => {
    const warnings = [];
    const expectedNumbers = getExpectedNumbers(input.questionsText);
    const expectedSet = new Set(expectedNumbers);
    const claimedNumbers = new Set();
    const groups = [];
    const candidates = Array.isArray(result?.questionGroups) ? result.questionGroups : [];

    candidates.forEach((candidate, index) => {
        const normalized = normalizeGeneratedGroup(candidate);
        if (normalized.error) {
            warnings.push(`Question group ${index + 1}: ${normalized.error}`);
            return;
        }

        const { group } = normalized;
        const isExample = group.type === "Matching example";
        const outOfRange = !isExample && expectedSet.size > 0 &&
            group.questionNumbers.some((number) => !expectedSet.has(number));
        const alreadyClaimed = group.questionNumbers.some((number) =>
            claimedNumbers.has(number)
        );
        if (outOfRange || alreadyClaimed) {
            warnings.push(`Question group ${index + 1}: question numbers are out of range or duplicated.`);
            return;
        }
        group.questionNumbers.forEach((number) => claimedNumbers.add(number));
        groups.push(group);
    });

    const questionNumbers = [...claimedNumbers].sort((a, b) => a - b);
    if (expectedNumbers.length) {
        const missing = expectedNumbers.filter((number) => !claimedNumbers.has(number));
        if (missing.length) {
            warnings.push(`Question numbers not returned: ${missing.join(", ")}.`);
        }
    }
    if (questionNumbers.length && !isContinuous(questionNumbers)) {
        warnings.push("Question numbers are not continuous across the valid groups.");
    }
    if (!questionNumbers.length) {
        return {
            error: [
                warnings.find((warning) => warning.startsWith("Question group")),
                warnings.find((warning) => warning.startsWith("Question numbers not returned"))
            ].filter(Boolean).join(" ") || "No valid question groups were returned.",
            validationErrors: warnings
        };
    }

    const suppliedAnswers = new Map();
    groups.forEach((group) => {
        group.answers.forEach((answer) => {
            if (group.questionNumbers.includes(answer.number) &&
                answer.value.trim() &&
                !suppliedAnswers.has(answer.number)) {
                suppliedAnswers.set(answer.number, answer.value);
            }
        });
    });
    const answers = questionNumbers.map((number) => ({
        number,
        value: input.answersText.trim() ? suppliedAnswers.get(number) || "" : ""
    }));
    if (input.answersText.trim()) {
        const missingAnswers = answers
            .filter((answer) => !answer.value.trim())
            .map(({ number }) => number);
        if (missingAnswers.length) {
            warnings.push(`Answers not provided for question numbers: ${missingAnswers.join(", ")}.`);
        }
    }

    return {
        groups,
        formattedPassage: typeof result?.formattedPassage === "string"
            ? result.formattedPassage
            : "",
        questionsHtml: groups.map((group) => group.html).join("\n"),
        questionNumbers,
        answers,
        warnings: [...new Set(warnings)],
        validationErrors: [...new Set(warnings)]
    };
};

const getStatusCode = (error) =>
    Number(error?.status || error?.statusCode || error?.response?.status || 0);

const getProviderDiagnostics = (error) => {
    const providerError = error?.error || error?.response?.data?.error || {};
    const status = getStatusCode(error);
    const outputTokens = error?.outputTokens ??
        error?.usage?.completion_tokens ??
        error?.usage?.output_tokens;
    const safeLabel = (value) => typeof value === "string"
        ? value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80)
        : null;
    return {
        providerStatus: status || null,
        providerErrorType: safeLabel(providerError.type || error?.type || error?.name),
        providerErrorCode: safeLabel(providerError.code || error?.code),
        finishReason: safeLabel(error?.finishReason),
        outputChars: Number.isInteger(error?.outputChars) ? error.outputChars : null,
        outputTokens: Number.isInteger(outputTokens) ? outputTokens : null
    };
};

const getParseErrorPosition = (error) => {
    const match = String(error?.message || "").match(/\bposition\s+(\d+)\b/i);
    return match ? Number(match[1]) : null;
};

const reportAttempt = (runtime, details) => {
    if (typeof runtime.onAttempt === "function") {
        runtime.onAttempt(details);
    }
};

const getProviderFailureMessage = (error) => {
    const { providerStatus, providerErrorCode, providerErrorType } =
        getProviderDiagnostics(error);
    const code = String(providerErrorCode || "").toLowerCase();
    if (providerStatus === 401 || providerStatus === 403 || code.includes("api_key")) {
        return "AI service error (API key or permission). Ask an administrator to check the provider configuration.";
    }
    if (providerStatus === 429 || code.includes("quota") || code.includes("rate_limit")) {
        return "AI service error (quota or rate limit). Check the provider quota or retry shortly.";
    }
    if (code.includes("context_length")) {
        return "AI service error (input exceeds the model context limit). Split the question block into smaller groups.";
    }
    if (providerStatus === 404 && code.includes("model")) {
        return "AI service error (configured model not found). Check AI_MODEL.";
    }
    if (providerStatus) {
        return `AI service error (HTTP ${providerStatus}${providerErrorType ? `, ${providerErrorType}` : ""}${providerErrorCode ? `/${providerErrorCode}` : ""}).`;
    }
    return "AI service error. Check the provider configuration and retry.";
};

const splitQuestionText = (questionsText) => {
    const text = String(questionsText || "");
    const rangeHeadings = [
        ...text.matchAll(/^\s*questions?\s+\d{1,3}\s*(?:-|–|—|to)\s*\d{1,3}\b.*$/gim)
    ];
    if (rangeHeadings.length > 1) {
        const prefix = text.slice(0, rangeHeadings[0].index).trim();
        return rangeHeadings.map((heading, index) => {
            const end = rangeHeadings[index + 1]?.index ?? text.length;
            const section = text.slice(heading.index, end).trim();
            return [prefix, section].filter(Boolean).join("\n\n");
        }).filter(Boolean);
    }

    const lines = text.split(/\r?\n/);
    const questionStarts = [];
    lines.forEach((line, index) => {
        if (/^\s*\(?\d{1,3}\)?[.)]\s+\S/.test(line)) questionStarts.push(index);
    });
    if (questionStarts.length < 2) return [];

    const prefix = lines.slice(0, questionStarts[0]);
    const blocks = questionStarts.map((start, index) =>
        lines.slice(start, questionStarts[index + 1] ?? lines.length)
    );
    const middle = Math.ceil(blocks.length / 2);
    return [
        [blocks.slice(0, middle), blocks.slice(middle)].map((part) => {
            const firstNumber = part[0]?.[0]?.match(/^\s*\(?(\d{1,3})/);
            const lastNumber = part.at(-1)?.[0]?.match(/^\s*\(?(\d{1,3})/);
            const questionLines = part.flat();
            const adjustedPrefix = prefix.join("\n").replace(
                /(\bquestions?\s+)\d{1,3}\s*(?:-|–|—|to)\s*\d{1,3}\b/i,
                firstNumber && lastNumber
                    ? `$1${firstNumber[1]}-${lastNumber[1]}`
                    : "$&"
            );
            return [adjustedPrefix, questionLines.join("\n")].filter(Boolean).join("\n\n");
        })
    ].flat().filter(Boolean);
};

const mergeSplitResults = (results) => {
    const questionNumbers = results
        .flatMap((result) => result.questionNumbers)
        .sort((left, right) => left - right);
    const answersByNumber = new Map(
        results.flatMap((result) => result.answers.map((answer) => [answer.number, answer]))
    );
    return {
        ...results[0],
        questionsHtml: results.map((result) => result.questionsHtml).filter(Boolean).join("\n"),
        questionNumbers,
        answers: questionNumbers.map((number) =>
            answersByNumber.get(number) || { number, value: "" }
        ),
        needsAnswerNumbers: questionNumbers.filter(
            (number) => !answersByNumber.get(number)?.value.trim()
        ),
        warnings: [...new Set(results.flatMap((result) => result.warnings || []))]
    };
};

const sleep = (ms, signal) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("AI block import timed out."));
    }, { once: true });
});

const normalizeInput = (body) => {
    const testType = body?.testType;
    const partIndex = body?.partIndex;
    const passageText = body?.passageText;
    const questionsText = body?.questionsText;
    const answersText = body?.answersText == null ? "" : body.answersText;
    if (!["reading", "listening"].includes(testType)) {
        throw new TestImportError("testType must be reading or listening.", 400);
    }
    const maxPart = testType === "reading" ? 3 : 4;
    if (!Number.isInteger(partIndex) || partIndex < 1 || partIndex > maxPart) {
        throw new TestImportError(`partIndex must be between 1 and ${maxPart}.`, 400);
    }
    if (typeof passageText !== "string" || typeof questionsText !== "string" ||
        typeof answersText !== "string") {
        throw new TestImportError("passageText, questionsText, and answersText must be strings.", 400);
    }
    if (testType === "reading" && !passageText.trim()) {
        throw new TestImportError("A Reading passage is required.", 400);
    }
    if (!questionsText.trim()) {
        throw new TestImportError("Questions text is required.", 400);
    }
    const maxChars = getMaxBlockChars();
    if (passageText.length + questionsText.length + answersText.length > maxChars) {
        throw new TestImportError(`This block exceeds the ${maxChars} character limit.`, 413);
    }
    return { testType, partIndex, passageText, questionsText, answersText };
};

const createTestImportBlockService = ({
    adapter,
    provider = process.env.AI_PROVIDER,
    model = process.env.AI_MODEL,
    onUsage
} = {}) => {
    const processBlock = async (requestBody, runtime = {}, splitDepth = 0) => {
        const input = normalizeInput(requestBody);
        if (!model) throw new TestImportError("AI_MODEL must be configured.", 503);
        const aiAdapter = adapter || createProviderAdapter({
            provider,
            model,
            systemPrompt: BLOCK_SYSTEM_PROMPT,
            responseSchema: IMPORT_BLOCK_SCHEMA,
            schemaName: "bandup_question_block"
        });
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), getBlockTimeoutMs());
        let correction = "";
        let validationResult;
        let validationError = "";
        try {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                let output;
                let usedProviderAttempt = 0;
                for (let providerAttempt = 0; providerAttempt < 3; providerAttempt += 1) {
                    usedProviderAttempt = providerAttempt + 1;
                    try {
                        output = await aiAdapter({
                            text: buildBlockPrompt({ ...input, correction }),
                            signal: controller.signal,
                            temperature: 0
                        });
                        break;
                    } catch (error) {
                        reportAttempt(runtime, {
                            attempt: attempt + 1,
                            providerAttempt: providerAttempt + 1,
                            provider,
                            model,
                            ...getProviderDiagnostics(error),
                            jsonParseFailed: false,
                            parseErrorPosition: null,
                            validationErrors: []
                        });
                        if (error.finishReason === "length" && splitDepth < 8) {
                            const chunks = splitQuestionText(input.questionsText);
                            if (chunks.length > 1) {
                                const splitResults = [];
                                const splitWarnings = [];
                                for (const questionsText of chunks) {
                                    try {
                                        splitResults.push(await processBlock(
                                            { ...input, questionsText },
                                            runtime,
                                            splitDepth + 1
                                        ));
                                    } catch (splitError) {
                                        splitWarnings.push(
                                            `A split question block failed: ${splitError.message}`
                                        );
                                    }
                                }
                                if (splitResults.length) {
                                    const merged = mergeSplitResults(splitResults);
                                    merged.warnings = [...new Set([
                                        ...merged.warnings,
                                        ...splitWarnings
                                    ])];
                                    return merged;
                                }
                                if (splitWarnings.length) {
                                    throw new TestImportError(
                                        splitWarnings.join(" "),
                                        error.statusCode || 422
                                    );
                                }
                            }
                        }
                        const retryable = getStatusCode(error) === 429 ||
                            (getStatusCode(error) >= 500 && getStatusCode(error) < 600);
                        if (!retryable || providerAttempt === 2 || controller.signal.aborted) {
                            throw error;
                        }
                        await sleep(250 * (2 ** providerAttempt), controller.signal);
                    }
                }

                if (output?.usage) (runtime.onUsage || onUsage)?.(output.usage);
                const outputContent = typeof output?.content === "string" ? output.content : "";
                const outputTokens = output?.usage?.completion_tokens ??
                    output?.usage?.output_tokens;
                let parseFailed = false;
                let parseErrorPosition = null;
                try {
                    const rawResult = parseJson(output?.content);
                    validationResult = validateBlock(rawResult, input);
                    validationError = validationResult.error || "";
                } catch (error) {
                    if (error instanceof SyntaxError) {
                        parseFailed = true;
                        parseErrorPosition = getParseErrorPosition(error);
                        validationError = `JSON parse failed${parseErrorPosition == null ? "" : ` at position ${parseErrorPosition}`}.`;
                    } else {
                        validationError = "The generated question groups could not be validated.";
                    }
                    validationResult = null;
                }
                reportAttempt(runtime, {
                    attempt: attempt + 1,
                    providerAttempt: usedProviderAttempt,
                    provider,
                    model,
                    providerStatus: null,
                    providerErrorType: null,
                    providerErrorCode: null,
                    finishReason: output?.finishReason || null,
                    outputChars: outputContent.length,
                    outputTokens: Number.isInteger(outputTokens) ? outputTokens : null,
                    jsonParseFailed: parseFailed,
                    parseErrorPosition,
                    validationErrors: validationResult?.validationErrors ||
                        (validationError ? [validationError] : [])
                });
                if (!validationError) break;
                correction = `The previous response had this issue: ${validationError}. Return corrected strict JSON.`;
            }
            if (validationError || !validationResult) {
                throw new TestImportError(
                    `AI output did not match the expected format: ${validationError || "No valid question groups were returned."}`,
                    422
                );
            }
            const answers = validationResult.answers;
            const passage = normalizeFormattedPassage(
                input,
                validationResult.formattedPassage
            );
            return {
                testType: input.testType,
                partIndex: input.partIndex,
                passageText: passage.passageText,
                questionsHtml: sanitizeHtml(validationResult.questionsHtml, {
                    allowedTags: ALLOWED_HTML_TAGS,
                    allowedAttributes: {}
                }),
                questionNumbers: validationResult.questionNumbers,
                answers,
                needsAnswerNumbers: answers
                    .filter(({ value }) => !value.trim())
                    .map(({ number }) => number),
                warnings: passage.warning
                    ? [...validationResult.warnings, passage.warning]
                    : validationResult.warnings
            };
        } catch (error) {
            if (controller.signal.aborted) {
                throw new TestImportError("The AI request timed out. Please try again.", 504);
            }
            if (error instanceof TestImportError) throw error;
            const statusCode = getStatusCode(error);
            throw new TestImportError(
                getProviderFailureMessage(error),
                statusCode === 429 ? 503 : 502
            );
        } finally {
            clearTimeout(timeout);
        }
    };

    return (requestBody, runtime = {}) => processBlock(requestBody, runtime);
};

module.exports = {
    createTestImportBlockService,
    getExpectedNumbers,
    normalizeFormattedPassage,
    normalizeQuestionType,
    normalizeInput,
    splitQuestionText,
    validateBlock
};
