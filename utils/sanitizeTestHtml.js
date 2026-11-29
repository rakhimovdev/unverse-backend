const sanitizeHtml = require("sanitize-html");

const sanitizeTestHtml = (html) =>
    sanitizeHtml(String(html || ""), {
        allowedTags: [
            "p",
            "br",
            "strong",
            "b",
            "em",
            "i",
            "u",
            "span",
            "div",
            "ul",
            "ol",
            "li",
            "table",
            "thead",
            "tbody",
            "tr",
            "td",
            "th",
            "h3"
        ],
        allowedAttributes: {
            span: ["class"],
            div: ["class"]
        }
    });

module.exports = { sanitizeTestHtml };
