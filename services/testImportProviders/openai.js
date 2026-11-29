const { SYSTEM_PROMPT, TEST_JSON_SCHEMA } = require("../testImportSchema");

const getSystemPrompt = (systemPrompt, responseSchema) =>
    `${systemPrompt}\n\nJSON Schema:\n${JSON.stringify(responseSchema)}`;

const createOpenAiAdapter = ({
    client,
    model,
    systemPrompt = SYSTEM_PROMPT,
    responseSchema = TEST_JSON_SCHEMA,
    schemaName = "ielts_test"
}) => async ({ text, fileBuffer, mimeType, signal }) => {
    const userContent = [{
        type: "text",
        text: text || "Extract the IELTS Reading/Listening test from the attached file."
    }];

    if (fileBuffer) {
        userContent.push({
            type: "image_url",
            image_url: {
                url: `data:${mimeType};base64,${fileBuffer.toString("base64")}`
            }
        });
    }

    const response = await client.chat.completions.create(
        {
            model,
            messages: [
                {
                    role: "system",
                    content: getSystemPrompt(systemPrompt, responseSchema)
                },
                { role: "user", content: userContent }
            ],
            response_format: {
                type: "json_schema",
                json_schema: {
                    name: schemaName,
                    strict: true,
                    schema: responseSchema
                }
            }
        },
        { signal }
    );

    const content = response.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
        throw new Error("OpenAI returned no structured test content.");
    }
    return {
        content,
        usage: response.usage || null
    };
};

module.exports = { createOpenAiAdapter };
