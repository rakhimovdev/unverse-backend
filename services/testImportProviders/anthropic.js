const { SYSTEM_PROMPT, TEST_JSON_SCHEMA } = require("../testImportSchema");
const { TestImportError } = require("../testImportError");
const { getMaxOutputTokens } = require("./tokenLimit");

const getSystemPrompt = (systemPrompt, responseSchema) =>
    `${systemPrompt}\n\nReturn JSON matching this schema:\n${JSON.stringify(
        responseSchema
    )}\n\nDo not wrap the JSON in Markdown fences.`;

const createAnthropicAdapter = ({
    client,
    model,
    systemPrompt = SYSTEM_PROMPT,
    responseSchema = TEST_JSON_SCHEMA,
    maxOutputTokens = getMaxOutputTokens()
}) => async ({ text, fileBuffer, mimeType, signal }) => {
    const content = [];
    if (text) {
        content.push({
            type: "text",
            text: `Extract the IELTS Reading/Listening test from this text:\n\n${text}`
        });
    } else {
        content.push({
            type: "text",
            text: "Extract the IELTS Reading/Listening test from the attached image."
        });
    }

    if (fileBuffer) {
        content.push({
            type: "image",
            source: {
                type: "base64",
                media_type: mimeType,
                data: fileBuffer.toString("base64")
            }
        });
    }

    const response = await client.messages.create(
        {
            model,
            max_tokens: maxOutputTokens,
            system: getSystemPrompt(systemPrompt, responseSchema),
            messages: [{ role: "user", content }]
        },
        { signal }
    );

    const result = (response.content || [])
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
    if (response.stop_reason === "max_tokens") {
        throw new TestImportError(
            "Natija juda uzun bo'ldi va uzilib qoldi. Faylni passage bo'yicha bo'lib yuklang.",
            422
        );
    }
    if (!result) {
        throw new Error("Anthropic returned no test content.");
    }
    return {
        content: result,
        usage: response.usage || null
    };
};

module.exports = { createAnthropicAdapter };
