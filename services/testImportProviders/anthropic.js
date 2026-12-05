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
}) => async ({ text, fileBuffer, mimeType, signal, fewShot }) => {
    const promptText = text || "Extract IELTS test questions from the attached file.";
    const content = [{ type: "text", text: promptText }];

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

    const messages = [
        ...(Array.isArray(fewShot)
            ? fewShot.flatMap(({ input, output }) => [
                { role: "user", content: input },
                { role: "assistant", content: JSON.stringify(output) }
            ])
            : []),
        {
            role: "user",
            content: fileBuffer ? content : promptText
        }
    ];
    const response = await client.messages.create(
        {
            model,
            max_tokens: maxOutputTokens,
            temperature: 0,
            system: getSystemPrompt(systemPrompt, responseSchema),
            messages
        },
        { signal }
    );

    const result = (response.content || [])
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
    if (response.stop_reason === "max_tokens") {
        const error = new TestImportError(
            "AI output was cut off (too long). Retry with a smaller question block.",
            422
        );
        error.finishReason = response.stop_reason;
        error.outputChars = result.length;
        error.outputTokens = response.usage?.output_tokens ?? null;
        throw error;
    }
    if (!result) {
        throw new Error("Anthropic returned no test content.");
    }
    return {
        content: result,
        usage: response.usage || null,
        finishReason: response.stop_reason || null
    };
};

module.exports = { createAnthropicAdapter };
