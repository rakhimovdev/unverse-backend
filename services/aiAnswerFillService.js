const {
    createProviderAdapter,
    REQUEST_TIMEOUT_MS,
    TestImportError
} = require("./testImportService");
const {
    getQuestionTokens,
    isAnswerable,
    validateAnswerKey
} = require("./aiAnswerFillAnswers");
const {
    AI_ANSWER_FILL_SCHEMA,
    AI_ANSWER_FILL_SYSTEM_PROMPT,
    buildAnswerFillPrompt
} = require("./aiAnswerFillPrompts");

const MIN_PASSAGE_CHARS = 200;
const DEFAULT_MAX_FILL_TOKENS = 4000;
const DEFAULT_MAX_CHARS = 60000;

const getMaxFillTokens = () => {
    const configured = Number.parseInt(process.env.AI_FILL_MAX_TOKENS || "", 10);
    return Number.isInteger(configured) && configured > 0
        ? Math.min(configured, 32000)
        : DEFAULT_MAX_FILL_TOKENS;
};

const getMaxChars = () => {
    const configured = Number.parseInt(process.env.AI_IMPORT_MAX_BLOCK_CHARS || "", 10);
    return Number.isInteger(configured) && configured > 0
        ? Math.min(configured, 200000)
        : DEFAULT_MAX_CHARS;
};

const parseJson = (output) => {
    const text = String(output || "")
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
    return JSON.parse(text);
};

const normalizeInput = (body) => {
    const passage = body?.passage;
    const questions = body?.questions;
    if (typeof passage !== "string" || typeof questions !== "string") {
        throw new TestImportError("passage and questions must be strings.", 400);
    }
    if (passage.trim().length < MIN_PASSAGE_CHARS) {
        throw new TestImportError(
            `Passage matni kamida ${MIN_PASSAGE_CHARS} belgidan iborat bo'lishi kerak.`,
            400
        );
    }
    if (!questions.trim()) {
        throw new TestImportError("Savollar matni bo'sh bo'lmasligi kerak.", 400);
    }
    if (!isAnswerable(questions)) {
        throw new TestImportError(
            "Savollar matnida [[...]] tokenlari yoki savol raqamlari topilmadi.",
            400
        );
    }
    if (passage.length + questions.length > getMaxChars()) {
        throw new TestImportError(
            `Passage va savollar ${getMaxChars()} belgidan oshmasligi kerak.`,
            413
        );
    }
    return { passage, questions };
};

const tokenSignature = (text) =>
    [...String(text || "").matchAll(/\[\[([^\]]+)\]\]/g)].map((match) => match[1].trim());

const sameTokens = (expected, actual) =>
    expected.length === actual.length &&
    expected.every((token, index) => token === actual[index]);

const normalizeWarnings = (warnings) =>
    (Array.isArray(warnings) ? warnings : [])
        .map((warning) => String(warning || "").trim())
        .filter(Boolean);

const buildResult = ({ input, output }) => {
    const raw = parseJson(output);
    const filledQuestions = typeof raw?.filledQuestions === "string"
        ? raw.filledQuestions
        : "";
    if (!filledQuestions.trim()) {
        throw new TestImportError(
            "AI javoblari qaytarilmadi: filledQuestions bo'sh.",
            422
        );
    }
    if (!sameTokens(tokenSignature(input.questions), tokenSignature(filledQuestions))) {
        throw new TestImportError(
            "AI javoblari noto'g'ri formatda: tokenlar o'zgardi yoki yo'qoldi.",
            422
        );
    }

    const validation = validateAnswerKey({
        questionsText: input.questions,
        answerKey: raw?.answerKey
    });
    if (validation.error) {
        throw new TestImportError(validation.error, 422);
    }
    if (validation.failedNumbers?.length) {
        throw new TestImportError(
            `AI javoblari to'liq emas. Tekshirilmagan savol raqamlari: ${validation.failedNumbers.join(", ")}.`,
            422
        );
    }

    const answers = {};
    for (const [number, value] of Object.entries(validation.answers)) {
        answers[String(number)] = value;
    }

    return {
        filledQuestions,
        answers,
        warnings: normalizeWarnings(raw?.warnings)
    };
};

const getStatusCode = (error) =>
    Number(error?.status || error?.statusCode || error?.response?.status || 0);

const getProviderFailureMessage = (error) => {
    const status = getStatusCode(error);
    const code = String(error?.code || error?.error?.code || "").toLowerCase();
    if (status === 401 || status === 403 || code.includes("api_key")) {
        return "AI service error (API key yoki ruxsat). Administratorga xabar bering.";
    }
    if (status === 429 || code.includes("quota") || code.includes("rate_limit")) {
        return "AI service error (quota yoki rate limit). Keyinroq qayta urinib ko'ring.";
    }
    if (code.includes("context_length")) {
        return "AI service error (matn model limitidan uzun). Savollarni bo'lib yuboring.";
    }
    if (status) return `AI service error (HTTP ${status}).`;
    return "AI service error. Provayder sozlamalarini tekshiring.";
};

const createAiAnswerFillService = ({
    adapter,
    provider = process.env.AI_PROVIDER,
    model = process.env.AI_MODEL
} = {}) => {
    return async (requestBody) => {
        const input = normalizeInput(requestBody);
        if (!model) throw new TestImportError("AI_MODEL must be configured.", 503);

        const aiAdapter = adapter || createProviderAdapter({
            provider,
            model,
            systemPrompt: AI_ANSWER_FILL_SYSTEM_PROMPT,
            responseSchema: AI_ANSWER_FILL_SCHEMA,
            schemaName: "bandup_reading_answers",
            maxOutputTokens: getMaxFillTokens()
        });

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        let correction = "";
        let lastError = null;
        const expectedNumbers = getQuestionTokens(input.questions).map((token) => token.index);

        try {
            for (let attempt = 0; attempt < 2; attempt += 1) {
                let output;
                try {
                    output = await aiAdapter({
                        text: buildAnswerFillPrompt({ ...input, correction }),
                        signal: controller.signal,
                        temperature: 0
                    });
                } catch (error) {
                    if (controller.signal.aborted) {
                        throw new TestImportError(
                            "AI so'rovi vaqtida tugadi. Qayta urinib ko'ring.",
                            504
                        );
                    }
                    if (error instanceof TestImportError) {
                        if (error.finishReason === "length") {
                            throw new TestImportError(
                                "AI javobi juda uzun bo'lib kesildi. Savollarni bo'lib yuboring.",
                                422
                            );
                        }
                        throw error;
                    }
                    throw new TestImportError(getProviderFailureMessage(error), 502);
                }

                try {
                    return buildResult({ input, output: output?.content });
                } catch (error) {
                    if (!(error instanceof TestImportError) || error.statusCode !== 422) {
                        throw error;
                    }
                    lastError = error;
                    correction = [
                        `Oldingi javobda xato bor: ${error.message}`,
                        `Har bir savol raqami uchun bitta javob yoz: ${expectedNumbers.join(", ")}.`,
                        "Tokenlarni o'zgartirmasdan qaytar."
                    ].join(" ");
                }
            }
            throw lastError || new TestImportError(
                "AI javoblari tekshiruvdan o'tmadi.",
                422
            );
        } finally {
            clearTimeout(timeout);
        }
    };
};

module.exports = {
    createAiAnswerFillService,
    getMaxFillTokens,
    normalizeInput,
    sameTokens,
    tokenSignature,
    MIN_PASSAGE_CHARS
};
