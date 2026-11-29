const { SYSTEM_PROMPT, TEST_JSON_SCHEMA } = require("../testImportSchema");

const getSystemPrompt = (systemPrompt, responseSchema) =>
    `${systemPrompt}\n\nReturn JSON matching this schema:\n${JSON.stringify(
        responseSchema
    )}\n\nDo not wrap the JSON in Markdown fences.`;

const createAnthropicAdapter = ({
    client,
    model,
    systemPrompt = SYSTEM_PROMPT,
    responseSchema = TEST_JSON_SCHEMA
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
            max_tokens: 12000,
            system: getSystemPrompt(systemPrompt, responseSchema),
            messages: [{ role: "user", content }]
        },
        { signal }
    );

    const result = (response.content || [])
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
    if (!result) {
        throw new Error("Anthropic returned no test content.");
    }
    return {
        content: result,
        usage: response.usage || null
    };
};

module.exports = { createAnthropicAdapter };
