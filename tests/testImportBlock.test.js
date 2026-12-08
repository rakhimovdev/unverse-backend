const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const createTestImportBlockRouter = require("../routes/testImportBlock");
const { TestImportError } = require("../services/testImportError");
const {
    createTestImportBlockService,
    getExpectedNumbers,
    normalizeQuestionType
} = require("../services/testImportBlockService");

const requestBlock = {
    testType: "reading",
    partIndex: 1,
    passageText: "Exact passage.\nKeep this line.",
    questionsText: "Questions 1-2\n1. First question?\n2. Second question?",
};

const validOutput = (overrides = {}) => ({
    questionGroups: [
        {
            type: "Input",
            html: "<p>Questions 1-2</p><p>1. First question? [[input]]</p><p>2. Second question? [[input]]</p>",
            questionNumbers: [1, 2],
            answers: [
                { number: 1, value: "" },
                { number: 2, value: "" },
            ],
        }
    ],
    ...overrides,
});

const makeService = (adapter) =>
    createTestImportBlockService({ adapter, model: "test-model", provider: "openai" });

test("imports a valid single block and flags missing answers", async () => {
    const importBlock = makeService(async () => ({
        content: JSON.stringify(validOutput()),
        usage: { prompt_tokens: 10, completion_tokens: 20 },
    }));

    const result = await importBlock(requestBlock);

    assert.equal(result.passageText, requestBlock.passageText);
    assert.equal(result.partIndex, 1);
    assert.deepEqual(result.questionNumbers, [1, 2]);
    assert.deepEqual(result.answers, [
        { number: 1, value: "" },
        { number: 2, value: "" },
    ]);
    assert.deepEqual(result.needsAnswerNumbers, [1, 2]);
});

test("formats the passage and the questions in one AI response", async () => {
    let prompt = "";
    const importBlock = makeService(async ({ text }) => {
        prompt = text;
        return {
            content: JSON.stringify(validOutput({
                formattedPassage: "Exact passage.\n\nKeep this line."
            }))
        };
    });

    const result = await importBlock(requestBlock);

    assert.match(prompt, /formattedPassage/);
    assert.equal(result.passageText, "Exact passage.\n\nKeep this line.");
    assert.deepEqual(result.questionNumbers, [1, 2]);
});

test("keeps the supplied passage when the AI changes its wording", async () => {
    const importBlock = makeService(async () => ({
        content: JSON.stringify(validOutput({
            formattedPassage: "A completely different passage."
        }))
    }));

    const result = await importBlock(requestBlock);

    assert.equal(result.passageText, requestBlock.passageText);
    assert.match(result.warnings.join(" "), /supplied passage was kept/i);
});

test("returns an empty passage when no passage was supplied", async () => {
    const importBlock = makeService(async () => ({
        content: JSON.stringify(validOutput({ formattedPassage: "" }))
    }));

    const result = await importBlock({
        testType: "listening",
        partIndex: 1,
        passageText: "",
        questionsText: requestBlock.questionsText
    });

    assert.equal(result.passageText, "");
    assert.deepEqual(result.questionNumbers, [1, 2]);
});

test("retries invalid JSON twice before returning a block error", async () => {
    let calls = 0;
    const attempts = [];
    const importBlock = makeService(async () => {
        calls += 1;
        return {
            content: calls < 3 ? "{not-json" : JSON.stringify(validOutput()),
            usage: { completion_tokens: 7 },
            finishReason: "stop"
        };
    });

    const result = await importBlock(requestBlock, { onAttempt: (attempt) => attempts.push(attempt) });

    assert.equal(calls, 3);
    assert.deepEqual(result.questionNumbers, [1, 2]);
    assert.equal(attempts[0].jsonParseFailed, true);
    assert.equal(attempts[0].parseErrorPosition, 1);
    assert.equal(attempts[0].outputChars, "{not-json".length);
    assert.equal(attempts[0].outputTokens, 7);
});

test("retries missing creator tokens with the validation reason", async () => {
    let calls = 0;
    let retryPrompt = "";
    const importBlock = makeService(async ({ text }) => {
        calls += 1;
        if (calls === 1) {
            return {
                content: JSON.stringify({
                    questionGroups: [{
                        type: "Input",
                        html: "<p>1. First question?</p><p>2. Second question?</p>",
                        questionNumbers: [1, 2],
                        answers: []
                    }]
                })
            };
        }
        retryPrompt = text;
        return { content: JSON.stringify(validOutput()) };
    });

    const result = await importBlock(requestBlock);

    assert.equal(calls, 2);
    assert.match(retryPrompt, /0 question tokens/);
    assert.deepEqual(result.questionNumbers, [1, 2]);
});

test("retries truncated output with smaller question chunks", async () => {
    let calls = 0;
    const importBlock = makeService(async ({ text }) => {
        calls += 1;
        if (calls === 1) {
            const error = new TestImportError("truncated", 422);
            error.finishReason = "length";
            throw error;
        }
        const numbers = text.includes("Questions 1-2") ? [1, 2] : [3, 4];
        return {
            content: JSON.stringify({
                questionGroups: [{
                    type: "Input",
                    html: numbers.map((number) =>
                        `<p>${number}. Question? [[input]]</p>`
                    ).join(""),
                    questionNumbers: numbers,
                    answers: []
                }]
            })
        };
    });

    const result = await importBlock({
        ...requestBlock,
        questionsText: "Questions 1-4\n1. A\n2. B\n3. C\n4. D"
    });

    assert.equal(calls, 3);
    assert.deepEqual(result.questionNumbers, [1, 2, 3, 4]);
    assert.equal(result.passageText, requestBlock.passageText);
});

test("keeps successful split groups when another split fails", async () => {
    let calls = 0;
    const importBlock = makeService(async ({ text }) => {
        calls += 1;
        if (calls === 1) {
            const error = new TestImportError("truncated", 422);
            error.finishReason = "length";
            throw error;
        }
        if (!text.includes("Questions 1-2")) {
            return {
                content: JSON.stringify({
                    questionGroups: [{
                        type: "Input",
                        html: "<p>3. Invalid group.</p>",
                        questionNumbers: [3, 4],
                        answers: []
                    }]
                })
            };
        }
        return {
            content: JSON.stringify({
                questionGroups: [{
                    type: "Input",
                    html: "<p>1. First? [[input]]</p><p>2. Second? [[input]]</p>",
                    questionNumbers: [1, 2],
                    answers: []
                }]
            })
        };
    });

    const result = await importBlock({
        ...requestBlock,
        questionsText: "Questions 1-4\n1. A\n2. B\n3. C\n4. D"
    });

    assert.deepEqual(result.questionNumbers, [1, 2]);
    assert.match(result.warnings.join(" "), /split question block failed/i);
});

test("collects multiple printed ranges and preserves explicitly supplied answers", async () => {
    assert.deepEqual(
        getExpectedNumbers("Questions 1-2\n1. A\n2. B\nQuestions 3-4\n3. C\n4. D"),
        [1, 2, 3, 4]
    );
    const importBlock = makeService(async () => ({
        content: JSON.stringify(validOutput({
            questionGroups: [{
                ...validOutput().questionGroups[0],
                answers: [
                    { number: 1, value: "A" },
                    { number: 2, value: "" },
                ],
            }],
        })),
    }));

    const result = await importBlock({
        ...requestBlock,
        answersText: "1. A\n2. (no answer supplied)",
    });

    assert.deepEqual(result.answers, [
        { number: 1, value: "A" },
        { number: 2, value: "" },
    ]);
    assert.deepEqual(result.needsAnswerNumbers, [2]);
});

test("rejects non-continuous numbers and an unsupported token", async () => {
    const badNumbers = makeService(async () => ({
        content: JSON.stringify(validOutput({
            questionGroups: [{
                ...validOutput().questionGroups[0],
                questionNumbers: [1, 3]
            }]
        })),
    }));
    const badToken = makeService(async () => ({
        content: JSON.stringify(validOutput({
            questionGroups: [{
                ...validOutput().questionGroups[0],
                html: "<p>1. First [[unknown]]</p><p>2. Second [[input]]</p>"
            }]
        })),
    }));
    const badOptions = makeService(async () => ({
        content: JSON.stringify(validOutput({
            questionGroups: [{
                type: "MCQ (matnli)",
                html: "<p>1. First [[mcq:A|B|C]]</p><p>2. Second [[mcq:A|B|C|D]]</p>",
                questionNumbers: [1, 2],
                answers: []
            }]
        })),
    }));

    await assert.rejects(badNumbers(requestBlock), /expected format/);
    await assert.rejects(badToken(requestBlock), /expected format/);
    await assert.rejects(badOptions(requestBlock), /expected format/);
});

test("keeps supplied question ranges starting at 14 and 27", async () => {
    assert.deepEqual(getExpectedNumbers("Questions 14–14\n14. First?"), [14]);
    assert.deepEqual(getExpectedNumbers("Questions 27–40\n27. First?"), [
        27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40
    ]);

    for (const number of [14, 27]) {
        const importBlock = makeService(async () => ({
            content: JSON.stringify({
                questionGroups: [{
                    type: "Input",
                    html: `<p>${number}. Question? [[input]]</p>`,
                    questionNumbers: [number],
                    answers: []
                }]
            })
        }));
        const result = await importBlock({
            ...requestBlock,
            questionsText: `Questions ${number}-${number}\n${number}. Question?`
        });
        assert.deepEqual(result.questionNumbers, [number]);
        assert.equal(result.passageText, requestBlock.passageText);
    }
});

test("defaults missing answers and strips unknown generated fields", async () => {
    const generated = validOutput();
    generated.extraField = "ignored";
    generated.questionGroups[0].answerKey = "ignored";
    delete generated.questionGroups[0].answers;
    const importBlock = makeService(async () => ({ content: JSON.stringify(generated) }));

    const result = await importBlock(requestBlock);

    assert.deepEqual(result.answers, [
        { number: 1, value: "" },
        { number: 2, value: "" },
    ]);
    assert.deepEqual(result.needsAnswerNumbers, [1, 2]);
});

test("maps common question type aliases and returns valid groups with warnings", async () => {
    assert.equal(normalizeQuestionType("true/false/not given"), "T/F/NG");
    assert.equal(normalizeQuestionType("MCQ"), "MCQ (matnli)");
    assert.equal(normalizeQuestionType("unknown type"), null);

    const importBlock = makeService(async () => ({
        content: JSON.stringify({
            questionGroups: [
                {
                    type: "unsupported model label",
                    html: "<p>Question 1 [[input]]</p>",
                    questionNumbers: [1],
                    answers: []
                },
                {
                    type: "Input",
                    html: "<p>2. Second question? [[input]]</p>",
                    questionNumbers: [2],
                    answers: []
                }
            ]
        })
    }));
    const result = await importBlock({
        ...requestBlock,
        questionsText: "Questions 1-2\n1. First?\n2. Second?"
    });

    assert.deepEqual(result.questionNumbers, [2]);
    assert.match(result.warnings.join(" "), /unknown question type/i);
    assert.match(result.warnings.join(" "), /not returned: 1/i);
});

test("reports OpenAI quota failures with safe diagnostics", async () => {
    let calls = 0;
    const attempts = [];
    const importBlock = makeService(async () => {
        calls += 1;
        const error = new Error("private provider response");
        error.status = 429;
        error.type = "insufficient_quota";
        error.code = "insufficient_quota";
        throw error;
    });

    await assert.rejects(
        importBlock(requestBlock, { onAttempt: (attempt) => attempts.push(attempt) }),
        /AI service error \(quota or rate limit\)/
    );
    assert.equal(calls, 3);
    assert.equal(attempts[0].providerStatus, 429);
    assert.equal(attempts[0].providerErrorCode, "insufficient_quota");
    assert.equal(JSON.stringify(attempts).includes("private provider response"), false);
});

test("a failed block request does not fail another block request", async () => {
    const importBlock = makeService(async ({ text }) => ({
        content: text.includes("FAIL")
            ? JSON.stringify(validOutput({
                questionGroups: [{
                    ...validOutput().questionGroups[0],
                    questionNumbers: [1, 3],
                }],
            }))
            : JSON.stringify(validOutput()),
    }));
    const failed = { ...requestBlock, questionsText: "FAIL\nQuestions 1-2" };
    const results = await Promise.allSettled([
        importBlock(requestBlock),
        importBlock(failed),
    ]);

    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
});

const startRouter = async (t, importBlock, logs = []) => {
    const app = express();
    app.use(express.json());
    app.use(
        "/admin/tests/import-block",
        createTestImportBlockRouter({
            authenticate: (req, res, next) => {
                const token = req.get("authorization")?.replace(/^Bearer /, "");
                if (!token) return res.status(401).json({ message: "Authentication required." });
                const [role, id] = token.split(":");
                req.user = { role, id };
                return next();
            },
            rateLimiter: (_req, _res, next) => next(),
            importBlock,
            logger: { info: (message, entry) => logs.push({ message, entry }) },
        })
    );
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return {
        endpoint: `http://127.0.0.1:${server.address().port}/admin/tests/import-block`,
        logs,
    };
};

test("admin and teacher can import blocks while other roles are denied", async (t) => {
    const { endpoint } = await startRouter(t, async () => ({ ok: true }));
    const send = (authorization) => fetch(endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}),
        },
        body: JSON.stringify(requestBlock),
    });

    assert.equal((await send("admin:a")).status, 200);
    assert.equal((await send("teacher:t")).status, 200);
    assert.equal((await send("student:s")).status, 403);
    assert.equal((await send(null)).status, 401);
});

test("the endpoint isolates a failed request from a successful request", async (t) => {
    const { endpoint } = await startRouter(t, async (body) => {
        if (body.questionsText.includes("FAIL")) {
            throw new TestImportError("The AI could not return a valid question block after two retries.", 422);
        }
        return { partIndex: body.partIndex };
    });
    const send = (questionsText, partIndex) => fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer teacher:one" },
        body: JSON.stringify({ ...requestBlock, questionsText, partIndex }),
    });
    const [success, failure] = await Promise.all([
        send(requestBlock.questionsText, 1),
        send("FAIL", 2),
    ]);

    assert.equal(success.status, 200);
    assert.equal(failure.status, 422);
});

test("block import logs contain metadata but never pasted text or API keys", async (t) => {
    const logs = [];
    const { endpoint } = await startRouter(
        t,
        async () => ({ ok: true }),
        logs
    );
    const response = await fetch(endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer teacher:log-test",
        },
        body: JSON.stringify(requestBlock),
    });

    assert.equal(response.status, 200);
    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes(requestBlock.passageText), false);
    assert.equal(serializedLogs.includes(requestBlock.questionsText), false);
    assert.equal(serializedLogs.includes("OPENAI_API_KEY"), false);
    assert.equal(logs[0].entry.testType, "reading");
    assert.equal(logs[0].entry.partIndex, 1);
});
