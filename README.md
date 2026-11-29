# Backend

## Switching AI provider

The admin test-file importer uses `AI_PROVIDER` and `AI_MODEL` to select an AI
provider. Set `AI_PROVIDER=openai` with `OPENAI_API_KEY`, or set
`AI_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`. Set `AI_MODEL` to a model
supported by the selected provider. The API keys must remain in the backend
environment and must never be exposed to the frontend.

The importer accepts `.docx`, `.pdf`, `.png`, `.jpg`/`.jpeg`, `.html`/`.htm`,
`.txt`, and `.md` uploads at `POST /admin/tests/import-file`. Text-file MIME
types must match their extension: HTML uses `text/html`, TXT uses `text/plain`,
and Markdown uses `text/markdown`. Include the multipart field `module` with
`reading` or `listening`; if omitted, it defaults to `reading` for existing
clients. Admins and teachers can use the endpoint; other roles are rejected.
Requests are rate-limited per user, with a default daily quota of 30 imports per
user. Set `AI_IMPORT_DAILY_LIMIT_PER_USER=0` to disable the daily quota.
Uploaded data is processed in memory and is not saved. The route returns a
preview structure only; admins or teachers save a test through the existing
test upload endpoint after reviewing it. Listening imports return `parts` with
sanitized transcript/template HTML; Reading imports continue to return
`passages`.
