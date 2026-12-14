const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const createAiAnswerFillRouter = require("../routes/aiAnswerFill");
const { createAiAnswerFillService } = require("../services/aiAnswerFillService");

const passage = `${"The archive keeps samples in a cold room. ".repeat(8)}`;
const questions = "<p>1. The archive is cold. [[tfng]]</p>";

const startTestServer = async (t, { logs = [], fillAnswers } = {}) => {
    const app = express();
    app.use(express.json());
    app.use(
        "/teacher/tests/ai-fill-answers",
        createAiAnswerFillRouter({
            authenticate: (req, res, next) => {
                const token = req.get("authorization")?.replace(/^Bearer /, "");
                if (!token) {
                    return res.status(401).json({
                        message: "Authentication token is required."
                    });
                }
                const [role, id] = token.split(":");
                req.user = { id, role };
                return next();
            },
            fillAnswers,
            logger: {
                info: (message, entry) => logs.push({ message, entry })
            }
        })
    );

    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `http://127.0.0.1:${server.address().port}`;
};

const postBody = (baseUrl, body, { role = "teacher", userId = "teacher-1" } = {}) =>
    fetch(`${baseUrl}/teacher/tests/ai-fill-answers`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(role ? { Authorization: `Bearer ${role}:${userId}` } : {})
        },
        body: JSON.stringify(body)
    });

const fakeService = (result) => async () => result;

test("teacher gets filled answers and admin is allowed", async (t) => {
    const logs = [];
    const baseUrl = await startTestServer(t, {
        logs,
        fillAnswers: fakeService({
            filledQuestions: questions,
            answers: { 1: "TRUE" },
            warnings: []
        })
    });

    const teacherResponse = await postBody(baseUrl, { passage, questions });
    const adminResponse = await postBody(
        baseUrl,
        { passage, questions },
        { role: "admin", userId: "admin-1" }
    );

    assert.equal(teacherResponse.status, 200);
    assert.deepEqual(await teacherResponse.json(), {
        filledQuestions: questions,
        answers: { 1: "TRUE" },
        warnings: []
    });
    assert.equal(adminResponse.status, 200);
    assert.equal(JSON.stringify(logs).includes(passage.trim()), false);
});

test("students and guests are rejected", async (t) => {
    const baseUrl = await startTestServer(t, {
        fillAnswers: fakeService({ filledQuestions: questions, answers: {}, warnings: [] })
    });

    const studentResponse = await postBody(baseUrl, { passage, questions }, {
        role: "student",
        userId: "student-1"
    });
    const guestResponse = await postBody(baseUrl, { passage, questions }, { role: null });

    assert.equal(studentResponse.status, 403);
    assert.equal(guestResponse.status, 401);
});

test("empty body, short passage and missing tokens are rejected with 400", async (t) => {
    const baseUrl = await startTestServer(t, {
        fillAnswers: createAiAnswerFillService({
            provider: "openai",
            model: "test-model",
            adapter: async () => {
                throw new Error("The provider must not be called for invalid input.");
            }
        })
    });

    const emptyResponse = await postBody(baseUrl, {});
    assert.equal(emptyResponse.status, 400);

    const shortPassageResponse = await postBody(baseUrl, {
        passage: "Short passage.",
        questions
    });
    assert.equal(shortPassageResponse.status, 400);

    const noTokensResponse = await postBody(baseUrl, {
        passage,
        questions: "Just some text without numbers."
    });
    assert.equal(noTokensResponse.status, 400);
});

test("a failed answer key returns 422 with the failed numbers", async (t) => {
    const baseUrl = await startTestServer(t, {
        fillAnswers: createAiAnswerFillService({
            provider: "openai",
            model: "test-model",
            adapter: async () => ({
                content: JSON.stringify({
                    filledQuestions: questions,
                    answerKey: [],
                    tfngEvidence: [],
                    warnings: []
                })
            })
        })
    });

    const response = await postBody(baseUrl, { passage, questions });
    const body = await response.json();

    assert.equal(response.status, 422);
    assert.match(body.message, /1/);
});

test("a corrected retry can succeed", async (t) => {
    let calls = 0;
    const baseUrl = await startTestServer(t, {
        fillAnswers: createAiAnswerFillService({
            provider: "openai",
            model: "test-model",
            adapter: async () => {
                calls += 1;
                return {
                    content: JSON.stringify({
                        filledQuestions: questions,
                        answerKey: calls === 1
                            ? []
                            : [{ number: 1, answer: "TRUE" }],
                        tfngEvidence: [],
                        warnings: ["1 raqami passage'dan topildi."]
                    })
                };
            }
        })
    });

    const response = await postBody(baseUrl, { passage, questions });
    assert.equal(response.status, 200);
    assert.equal(calls, 2);
    const body = await response.json();
    assert.deepEqual(body.answers, { 1: "TRUE" });
    assert.equal(body.warnings.length, 1);
});
