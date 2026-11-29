const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const createTestImportRouter = require("../routes/testImport");
const { extractTestFromFile } = require("../services/testImportService");

const originalDailyLimit = process.env.AI_IMPORT_DAILY_LIMIT_PER_USER;
const originalProvider = process.env.AI_PROVIDER;
process.env.AI_IMPORT_DAILY_LIMIT_PER_USER = "0";
process.env.AI_PROVIDER = "openai";

test.after(() => {
    if (originalDailyLimit === undefined) {
        delete process.env.AI_IMPORT_DAILY_LIMIT_PER_USER;
    } else {
        process.env.AI_IMPORT_DAILY_LIMIT_PER_USER = originalDailyLimit;
    }
    if (originalProvider === undefined) {
        delete process.env.AI_PROVIDER;
    } else {
        process.env.AI_PROVIDER = originalProvider;
    }
});

const startTestServer = async (t, logs = []) => {
    const app = express();
    app.use(
        "/admin/tests/import-file",
        createTestImportRouter({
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
            prepareFile: async () => ({
                text: "Mock test input",
                mimeType: "application/pdf"
            }),
            extractTest: (input, options) =>
                extractTestFromFile(input, {
                    module: options.module,
                    model: "test-model",
                    adapter: async () => ({
                        content: JSON.stringify({
                            name: null,
                            passages: [{ readingHtml: "", groups: [] }]
                        }),
                        usage: {
                            prompt_tokens: 12,
                            completion_tokens: 5,
                            total_tokens: 17
                        }
                    }),
                    onUsage: options.onUsage
                }),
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

const uploadFile = (baseUrl, { role, userId, module = "reading" } = {}) => {
    const form = new FormData();
    form.append("module", module);
    form.append(
        "file",
        new Blob(["mock PDF"], { type: "application/pdf" }),
        "test.pdf"
    );
    const headers = {};
    if (role) headers.Authorization = `Bearer ${role}:${userId}`;
    return fetch(`${baseUrl}/admin/tests/import-file`, {
        method: "POST",
        headers,
        body: form
    });
};

test("admin and teacher can import files and usage is logged without file contents", async (t) => {
    const logs = [];
    const baseUrl = await startTestServer(t, logs);

    const adminResponse = await uploadFile(baseUrl, {
        role: "admin",
        userId: "admin-import-test"
    });
    const teacherResponse = await uploadFile(baseUrl, {
        role: "teacher",
        userId: "teacher-import-test"
    });

    assert.equal(adminResponse.status, 200);
    assert.equal(teacherResponse.status, 200);
    assert.deepEqual(await adminResponse.json(), {
        name: null,
        passages: [{ readingHtml: "", groups: [] }],
        warnings: ["Passage 1 has no question groups."]
    });
    assert.deepEqual(
        logs.map(({ entry }) => ({
            userId: entry.userId,
            role: entry.role,
            module: entry.module,
            fileType: entry.fileType,
            provider: entry.provider,
            tokenUsage: entry.tokenUsage
        })),
        [
            {
                userId: "admin-import-test",
                role: "admin",
                module: "reading",
                fileType: "pdf",
                provider: "openai",
                tokenUsage: {
                    prompt_tokens: 12,
                    completion_tokens: 5,
                    total_tokens: 17
                }
            },
            {
                userId: "teacher-import-test",
                role: "teacher",
                module: "reading",
                fileType: "pdf",
                provider: "openai",
                tokenUsage: {
                    prompt_tokens: 12,
                    completion_tokens: 5,
                    total_tokens: 17
                }
            }
        ]
    );
    assert.equal(JSON.stringify(logs).includes("mock PDF"), false);
    assert.equal(JSON.stringify(logs).includes("Mock test input"), false);
});

test(
    "student, mooc, mock_user, and unauthenticated requests are rejected",
    async (t) => {
        const baseUrl = await startTestServer(t);
        const studentResponse = await uploadFile(baseUrl, {
            role: "student",
            userId: "student-import-test"
        });
        const moocResponse = await uploadFile(baseUrl, {
            role: "mooc",
            userId: "mooc-import-test"
        });
        const mockUserResponse = await uploadFile(baseUrl, {
            role: "mock_user",
            userId: "mock-user-import-test"
        });
        const unauthenticatedResponse = await uploadFile(baseUrl);

        assert.equal(studentResponse.status, 403);
        assert.equal(moocResponse.status, 403);
        assert.equal(mockUserResponse.status, 403);
        assert.equal(unauthenticatedResponse.status, 401);
    }
);

test("daily quota is enforced per user", async (t) => {
    const previousLimit = process.env.AI_IMPORT_DAILY_LIMIT_PER_USER;
    process.env.AI_IMPORT_DAILY_LIMIT_PER_USER = "1";
    t.after(() => {
        process.env.AI_IMPORT_DAILY_LIMIT_PER_USER = previousLimit;
    });
    const baseUrl = await startTestServer(t);
    const firstResponse = await uploadFile(baseUrl, {
        role: "teacher",
        userId: "daily-quota-test"
    });
    const secondResponse = await uploadFile(baseUrl, {
        role: "teacher",
        userId: "daily-quota-test"
    });

    assert.equal(firstResponse.status, 200);
    assert.equal(secondResponse.status, 429);
    assert.match((await secondResponse.json()).message, /daily AI import quota/i);
});

test("the minute limit is isolated by user id", async (t) => {
    const baseUrl = await startTestServer(t);
    let response;
    for (let request = 0; request < 11; request += 1) {
        response = await uploadFile(baseUrl, {
            role: "teacher",
            userId: "minute-limit-exhausted"
        });
    }
    const otherTeacherResponse = await uploadFile(baseUrl, {
        role: "teacher",
        userId: "minute-limit-independent"
    });

    assert.equal(response.status, 429);
    assert.equal(otherTeacherResponse.status, 200);
});
