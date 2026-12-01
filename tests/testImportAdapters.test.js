const test = require("node:test");
const assert = require("node:assert/strict");
const Ajv = require("ajv");

const {
    LISTENING_SYSTEM_PROMPT,
    LISTENING_TEST_JSON_SCHEMA,
    QUESTION_BLOCK_SCHEMA,
    SYSTEM_PROMPT,
    TEST_JSON_SCHEMA
} = require("../services/testImportSchema");
const { createAnthropicAdapter } = require("../services/testImportProviders/anthropic");
const { createOpenAiAdapter } = require("../services/testImportProviders/openai");
const { TestImportError } = require("../services/testImportError");
const { EXAMPLES } = require("../services/testImportExamples");

const validJson = JSON.stringify({ name: null, groups: [] });

test("Reading and Listening schemas validate for both provider formats", () => {
    const ajv = new Ajv({ allErrors: true });
    const validateBlock = ajv.compile(QUESTION_BLOCK_SCHEMA);
    for (const { kind, output } of EXAMPLES) {
        assert.equal(
            validateBlock({ groups: [output] }),
            true,
            `few-shot fixture ${kind} matches the block schema`
        );
    }
    for (const schema of [
        TEST_JSON_SCHEMA,
        LISTENING_TEST_JSON_SCHEMA,
        QUESTION_BLOCK_SCHEMA
    ]) {
        assert.doesNotThrow(() => ajv.compile(schema));
        const checkOpenAiStrictSchema = (node) => {
            if (node.type === "object") {
                assert.equal(node.additionalProperties, false);
                assert.deepEqual(
                    [...node.required].sort(),
                    Object.keys(node.properties).sort()
                );
                Object.values(node.properties).forEach(checkOpenAiStrictSchema);
            } else if (node.anyOf) {
                node.anyOf.forEach(checkOpenAiStrictSchema);
            } else if (node.items) {
                checkOpenAiStrictSchema(node.items);
            }
        };
        checkOpenAiStrictSchema(schema);
    }
});

test("OpenAI adapter sends shared prompt and structured JSON schema", async () => {
    let request;
    const client = {
        chat: {
            completions: {
                create: async (payload, options) => {
                    request = { payload, options };
                    return {
                        choices: [{ message: { content: validJson } }],
                        usage: {
                            prompt_tokens: 4,
                            completion_tokens: 6,
                            total_tokens: 10
                        }
                    };
                }
            }
        }
    };
    const adapter = createOpenAiAdapter({
        client,
        model: "test-model",
        maxOutputTokens: 8000
    });
    const signal = new AbortController().signal;

    const output = await adapter({ text: "Question text", signal });

    assert.equal(output.content, validJson);
    assert.deepEqual(output.usage, {
        prompt_tokens: 4,
        completion_tokens: 6,
        total_tokens: 10
    });
    assert.equal(output.finishReason, null);
    assert.equal(request.payload.model, "test-model");
    assert.equal(request.payload.max_completion_tokens, 8000);
    assert.equal(
        request.payload.messages[0].content.includes(SYSTEM_PROMPT),
        true
    );
    assert.deepEqual(
        request.payload.response_format.json_schema.schema,
        TEST_JSON_SCHEMA
    );
    assert.equal(request.options.signal, signal);
});

test("OpenAI adapter accepts Listening prompt and schema configuration", async () => {
    let request;
    const client = {
        chat: {
            completions: {
                create: async (payload) => {
                    request = payload;
                    return {
                        choices: [{ message: { content: '{"name":null,"groups":[]}' } }]
                    };
                }
            }
        }
    };
    const adapter = createOpenAiAdapter({
        client,
        model: "test-model",
        systemPrompt: LISTENING_SYSTEM_PROMPT,
        responseSchema: LISTENING_TEST_JSON_SCHEMA,
        schemaName: "ielts_listening_test"
    });

    await adapter({ text: "Listening text" });

    assert.equal(
        request.messages[0].content.includes(LISTENING_SYSTEM_PROMPT),
        true
    );
    assert.deepEqual(
        request.response_format.json_schema.schema,
        LISTENING_TEST_JSON_SCHEMA
    );
    assert.equal(
        request.response_format.json_schema.name,
        "ielts_listening_test"
    );
});

test("Anthropic adapter sends shared prompt and parses text content", async () => {
    let request;
    const client = {
        messages: {
            create: async (payload, options) => {
                request = { payload, options };
                return {
                    content: [{ type: "text", text: `\`\`\`json\n${validJson}\n\`\`\`` }],
                    usage: {
                        input_tokens: 8,
                        output_tokens: 3
                    }
                };
            }
        }
    };
    const adapter = createAnthropicAdapter({ client, model: "test-model" });
    const signal = new AbortController().signal;

    const output = await adapter({
        fileBuffer: Buffer.from("image-data"),
        mimeType: "image/png",
        signal
    });

    assert.equal(request.payload.system.includes(SYSTEM_PROMPT), true);
    assert.match(request.payload.system, /"groups"/);
    assert.equal(request.payload.model, "test-model");
    assert.equal(request.payload.messages[0].content[1].type, "image");
    assert.equal(request.payload.messages[0].content[1].source.data, "aW1hZ2UtZGF0YQ==");
    assert.equal(output.content.startsWith("```json"), true);
    assert.deepEqual(output.usage, {
        input_tokens: 8,
        output_tokens: 3
    });
    assert.equal(request.options.signal, signal);
});

test("Anthropic adapter accepts Listening prompt and schema configuration", async () => {
    let request;
    const client = {
        messages: {
            create: async (payload) => {
                request = payload;
                return { content: [{ type: "text", text: '{"name":null,"groups":[]}' }] };
            }
        }
    };
    const adapter = createAnthropicAdapter({
        client,
        model: "test-model",
        systemPrompt: LISTENING_SYSTEM_PROMPT,
        responseSchema: LISTENING_TEST_JSON_SCHEMA
    });

    await adapter({ text: "Listening text" });

    assert.equal(request.system.includes(LISTENING_SYSTEM_PROMPT), true);
    assert.equal(request.system.includes('"groups"'), true);
    assert.equal(request.system.includes("Do not wrap the JSON in Markdown fences."), true);
});

test("OpenAI truncation is returned as a readable 422", async () => {
    const adapter = createOpenAiAdapter({
        client: {
            chat: {
                completions: {
                    create: async () => ({
                        choices: [{
                            finish_reason: "length",
                            message: { content: "" }
                        }]
                    })
                }
            }
        },
        model: "test-model"
    });

    await assert.rejects(
        adapter({ text: "question text" }),
        (error) =>
            error instanceof TestImportError &&
            error.statusCode === 422 &&
            error.finishReason === "length" &&
            /Natija juda uzun bo'ldi/.test(error.message)
    );
});

test("Anthropic truncation is returned as a readable 422", async () => {
    let request;
    const adapter = createAnthropicAdapter({
        client: {
            messages: {
                create: async (payload) => {
                    request = payload;
                    return {
                        stop_reason: "max_tokens",
                        content: [{ type: "text", text: "{}" }]
                    };
                }
            }
        },
        model: "test-model"
    });

    await assert.rejects(
        adapter({ text: "question text" }),
        (error) =>
            error instanceof TestImportError &&
            error.statusCode === 422 &&
            error.finishReason === "max_tokens" &&
            /Natija juda uzun bo'ldi/.test(error.message)
    );
    assert.equal(request.max_tokens, 8000);
    assert.equal(request.temperature, 0);
});

test("OpenAI retries without an unsupported temperature and caches the decision", async (t) => {
    const previousTemperature = process.env.AI_TEMPERATURE;
    process.env.AI_TEMPERATURE = "0.4";
    t.after(() => {
        if (previousTemperature === undefined) delete process.env.AI_TEMPERATURE;
        else process.env.AI_TEMPERATURE = previousTemperature;
    });
    const requests = [];
    const model = "temperature-fallback-test-model";
    const adapter = createOpenAiAdapter({
        client: {
            chat: {
                completions: {
                    create: async (payload) => {
                        requests.push({ ...payload });
                        if (Object.hasOwn(payload, "temperature")) {
                            const error = new Error("temperature is not supported");
                            error.status = 400;
                            throw error;
                        }
                        return {
                            choices: [{ message: { content: validJson } }]
                        };
                    }
                }
            }
        },
        model
    });

    await adapter({ text: "Question text" });
    await adapter({ text: "Another question" });

    assert.equal(requests.length, 3);
    assert.equal(requests[0].temperature, 0.4);
    assert.equal(requests[0].seed, 42);
    assert.equal(Object.hasOwn(requests[1], "temperature"), false);
    assert.equal(Object.hasOwn(requests[2], "temperature"), false);
});
