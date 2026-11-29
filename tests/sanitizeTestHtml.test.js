const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeTestHtml } = require("../utils/sanitizeTestHtml");

test("test HTML sanitizer removes active content and preserves question tokens", () => {
    const sanitized = sanitizeTestHtml(
        '<p onclick="evil()">Question [[mcq:A|B|C]] <script>alert(1)</script><a href="javascript:alert(1)">link</a></p><img src=x onerror="evil()"><div class="editor">[[input]]</div>'
    );

    assert.match(sanitized, /\[\[mcq:A\|B\|C\]\]/);
    assert.match(sanitized, /\[\[input\]\]/);
    assert.doesNotMatch(sanitized, /script|onclick|onerror|javascript:/i);
    assert.match(sanitized, /<div class="editor">/);
});
