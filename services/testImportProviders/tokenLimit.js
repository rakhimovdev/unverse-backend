const DEFAULT_MAX_OUTPUT_TOKENS = 8000;

const getMaxOutputTokens = () => {
    const configured = Number.parseInt(
        process.env.AI_IMPORT_MAX_OUTPUT_TOKENS,
        10
    );
    return Number.isInteger(configured) && configured > 0
        ? configured
        : DEFAULT_MAX_OUTPUT_TOKENS;
};

module.exports = { getMaxOutputTokens };
