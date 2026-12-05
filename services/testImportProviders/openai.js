const { SYSTEM_PROMPT, TEST_JSON_SCHEMA } = require("../testImportSchema");
const { TestImportError } = require("../testImportError");
const { getMaxOutputTokens } = require("./tokenLimit");
const TEMPERATURE_UNSUPPORTED_MODELS = new Set();
const FIXED_SEED = 42;

const getSystemPrompt = (systemPrompt, responseSchema) =>
    `${systemPrompt}\n\nJSON Schema:\n${JSON.stringify(responseSchema)}`;

const getTemperature = () => {
    const configured = Number(process.env.AI_TEMPERATURE ?? 0);
    return Number.isFinite(configured)
        ? Math.max(0, Math.min(2, configured))
        : 0;
};

const isTemperatureUnsupported = (error) =>
    Number(error?.status || error?.statusCode) === 400 &&
    /temperature/i.test(String(error?.message || error?.error?.message || ""));

const createOpenAiAdapter = ({
    client,
    model,
    systemPrompt = SYSTEM_PROMPT,
    responseSchema = TEST_JSON_SCHEMA,
    schemaName = "ielts_test",
    maxOutputTokens = getMaxOutputTokens()
}) => async ({ text, fileBuffer, mimeType, signal, fewShot, temperature }) => {
    const promptText =
        text || "Extract the IELTS test questions from the attached file.";
    const userContent = [{ type: "text", text: promptText }];

    if (fileBuffer) {
        userContent.push({
            type: "image_url",
            image_url: {
                url: `data:${mimeType};base64,${fileBuffer.toString("base64")}`
            }
        });
    }

    const messages = [
        {
            role: "system",
            content: getSystemPrompt(systemPrompt, responseSchema)
        },
        ...(Array.isArray(fewShot)
            ? fewShot.flatMap(({ input, output }) => [
                { role: "user", content: input },
                { role: "assistant", content: JSON.stringify(output) }
            ])
            : []),
        {
            role: "user",
            content: fileBuffer ? userContent : promptText
        }
    ];
    const payload = {
        model,
        max_completion_tokens: maxOutputTokens,
        seed: FIXED_SEED,
        messages,
        response_format: {
            type: "json_schema",
            json_schema: {
                name: schemaName,
                strict: true,
                schema: responseSchema
            }
        }
    };
    if (!TEMPERATURE_UNSUPPORTED_MODELS.has(model)) {
        payload.temperature = Number.isFinite(temperature)
            ? Math.max(0, Math.min(2, temperature))
            : getTemperature();
    }

    let response;
    try {
        response = await client.chat.completions.create(payload, { signal });
    } catch (error) {
        if (!Object.hasOwn(payload, "temperature") || !isTemperatureUnsupported(error)) {
            throw error;
        }
        TEMPERATURE_UNSUPPORTED_MODELS.add(model);
        delete payload.temperature;
        response = await client.chat.completions.create(payload, { signal });
    }

    const content = response.choices?.[0]?.message?.content;
    const finishReason = response.choices?.[0]?.finish_reason || null;
    const usage = response.usage || null;
    if (finishReason === "length") {
        const error = new TestImportError(
            "AI output was cut off (too long). Retry with a smaller question block.",
            422
        );
        error.finishReason = finishReason;
        error.outputChars = typeof content === "string" ? content.length : 0;
        error.outputTokens = usage?.completion_tokens ?? null;
        throw error;
    }
    if (typeof content !== "string") {
        throw new Error("OpenAI returned no structured test content.");
    }
    return {
        content,
        usage,
        finishReason
    };
};

module.exports = { createOpenAiAdapter };
