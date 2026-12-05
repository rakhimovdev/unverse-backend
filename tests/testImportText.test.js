const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const createTestImportTextRouter = require("../routes/testImportText");

const startRouter = async (t, { extension = "txt", role = "teacher" } = {}) => {
    let preparedFile = null;
    const app = express();
    app.use(
        "/admin/tests/extract-text",
        createTestImportTextRouter({
            authenticate: (req, res, next) => {
                req.user = { id: "text-test", role };
                return next();
            },
            roleMiddleware: () => (_req, _res, next) => next(),
            upload: (req, _res, next) => {
                req.file = { originalname: `source.${extension}` };
                return next();
            },
            prepareFile: async (file) => {
                preparedFile = file;
                return { text: "Extracted text", warnings: ["Local extraction warning"] };
            },
        })
    );
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return {
        endpoint: `http://127.0.0.1:${server.address().port}/admin/tests/extract-text`,
        getPreparedFile: () => preparedFile,
    };
};

test("extract-text returns document text and warnings without AI fields", async (t) => {
    const { endpoint, getPreparedFile } = await startRouter(t);
    const response = await fetch(endpoint, { method: "POST" });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        text: "Extracted text",
        warnings: ["Local extraction warning"],
    });
    assert.equal(getPreparedFile().originalname, "source.txt");
});

test("extract-text rejects file types outside DOCX, PDF, and TXT", async (t) => {
    const { endpoint, getPreparedFile } = await startRouter(t, { extension: "png" });
    const response = await fetch(endpoint, { method: "POST" });

    assert.equal(response.status, 400);
    assert.equal(getPreparedFile(), null);
});
