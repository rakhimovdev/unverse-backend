class TestImportError extends Error {
    constructor(message, statusCode = 502) {
        super(message);
        this.name = "TestImportError";
        this.statusCode = statusCode;
    }
}

module.exports = { TestImportError };
