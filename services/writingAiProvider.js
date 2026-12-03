const OpenAI = require("openai");

const apiKey = process.env.OPENAI_API_KEY || "";
const client = apiKey
    ? new OpenAI({
          apiKey,
          timeout: Number(process.env.WRITING_AI_TIMEOUT_MS) || 120000,
          maxRetries: 0
      })
    : null;
const model =
    process.env.AI_WRITING_MODEL ||
    process.env.OPENAI_MODEL ||
    "gpt-4.1";

module.exports = { client, model };
