# Backend

## Guided mock IELTS exams

Mock accounts use the existing `mock_user` role. On first session load, the
backend creates one unique `MockExam` record and pins the newest non-MOOC
Listening, Reading, and Writing tests. Section durations are 30 minutes for
Listening, 60 minutes for Reading, and 60 minutes for Writing. Section start
times, expiry, drafts, submissions, scores, AI status, and Speaking band are
stored in MongoDB; expired sections are submitted by the backend monitor.

Writing assessment reuses the existing OpenAI Writing configuration:
`OPENAI_API_KEY` and `AI_WRITING_MODEL` (falling back to `OPENAI_MODEL`). No AI
credentials belong in the frontend. The Writing test's `task1Type` is
`academic` or `general` and defaults to `academic`.

Mock-user endpoints require the `mock_user` role:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/mock-exam/session` | Resume the current stage without returning scores. |
| `POST` | `/mock-exam/audio-check/confirm` | Confirm the audio check and unlock Listening. |
| `POST` | `/mock-exam/section/:section/start` | Start or resume the active section (`listening`, `reading`, `writing`). |
| `GET` | `/mock-exam/section/:section` | Retrieve the active test, saved answers, and remaining time. Answer keys are removed. |
| `PUT` | `/mock-exam/section/:section/progress` | Save objective answers, or Writing text (`task1Essay`, `task2Essay`). |
| `POST` | `/mock-exam/section/listening/submit` | Save and auto-score Listening; unlock Reading. |
| `POST` | `/mock-exam/section/reading/submit` | Save and auto-score Reading; unlock Writing. |
| `POST` | `/mock-exam/section/writing/submit` | Save both essays, finish the exam, and queue background AI grading. |
| `GET` | `/mock-exam/results` | Return IELTS bands only after both Speaking and AI Writing are ready; otherwise `403` pending. |

Admin-only endpoints are mounted under `/admin/mock-users`:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/admin/mock-users` | Create a mock account (`fullname`, `email`, `password`, optional `username`). |
| `GET` | `/admin/mock-users?page=1&limit=10&search=` | Paginated mock-user status list. |
| `GET` | `/admin/mock-users/:examId` | View raw objective scores, writing text and AI assessment, and Speaking status. |
| `POST` | `/admin/mock-users/:examId/speaking` | Set a validated Speaking band (`{ "band": 7.5 }`). |
| `POST` | `/admin/mock-users/:examId/retry-ai` | Retry failed Writing grading in the background. |

The public `MockExam` record is migration-safe and separate from regular
attempt/result documents. A unique user index ensures one mock exam per
account. `utils/ieltsBands.js` is the authoritative Reading/Listening table and
half-band rounding utility. The raw-score cutoffs use published average
conversions; [IELTS notes](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail)
that exact cutoffs can vary slightly by test version.
`npm test` includes the mock band/validation cases.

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
sanitized transcript/layout HTML; Reading imports continue to return
`passages`.

The import pipeline retains a sanitized HTML representation for HTML and DOCX
sources while building structured text for passage and question analysis.
Text imports use a line-number-only AI segmenter when regex splitting is not
clean; AI identifies boundaries but never returns passage or question text.
The source is sliced in code, then Stage 2 extracts question groups from each
passage or listening part. Set `AI_SEGMENTER=auto` (default) to use AI only
when regex reconciliation is incomplete, `always` to compare AI with regex,
or `off` to use regex only. `AI_SEGMENTER_MODEL` defaults to `AI_MODEL`.
Segmentation retries once with validation feedback and may use
`AI_MODEL_FALLBACK` for one model fallback attempt.
Headings, bold/italic spans, lists, and table rows are restored as semantic HTML
in Reading passages. PDF text is extracted page-by-page; pages with little or no
selectable text use local OCR through Poppler (`pdftoppm`) and Tesseract (English
language data required). OCR is capped at 30 pages and 100 seconds per import.
If those system tools are unavailable, scanned PDFs return an explicit setup
error instead of being treated as empty. Matched PDF page references are carried
through import review and saved with their passages.

Passage detection preserves source order and supports both passages followed
immediately by their questions and documents that place all passages before the
question sections. The regex splitter reconciles repeated explicit headings;
when it is uncertain, the line-number-only segmenter can identify boundaries
even without passage headings. Question ranges guide the section boundaries,
but every imported title, passage, transcript, and question block is sliced
from the supplied source. The model never copies or generates test text.

Question text is split into blocks at headings such as `Questions 14-18`,
`Questions 14 to 18`, or `Question 14`. Each block receives one normal AI
request (concurrency defaults to three, configurable with
`AI_IMPORT_CONCURRENCY`). The exact system prompt and kind-specific few-shots
are in `services/testImportPrompts.js` and `services/testImportExamples.js`.
The model classifies the question type and extracts instruction wording,
shared options, word limits, and stems; it is not asked to generate answer
keys or layouts. A rule-based hint is supplied and overrides a conflicting
high-confidence model kind with a warning. A missing/duplicated question
triggers one corrective retry; if coverage is still wrong and
`AI_MODEL_FALLBACK` is configured, the block is retried once with that model.

Answer keys are parsed in code from common numbered, ranged, paired, and
alternative formats, then normalized and merged into the extracted items.
Without an answer key, answers remain null and the response includes one
warning. Completion layouts are generated from the original block text in
code, including numbered gaps, nested bullets, headings, and table rows; model
layouts are not trusted. Groups use the unified shape (`kind`, `range`,
`instruction`, `wordLimit`, `options`, `reusable`, `max`, `layout`, `example`,
and `items`).

When headings identify only part of a Reading test, the importer returns those
passages with their original passage numbers so they can be reviewed in the
matching editor tab. Inputs without usable headings use the extraction
fallback, which is a preview and may not form a complete test. DOCX drawing or
text-box content that Mammoth cannot read is reported as a warning. The response
includes a `warnings` array for missing or duplicate questions, type-hint
corrections, invalid option answers, and completion-layout mismatches.

Saving a full Reading test is validated on both the editor and API: it must
contain three ordered, nonempty passages, 40 weighted question fields with one
answer key per field, and 2,150–2,750 passage words. Incomplete tests are
rejected rather than saved after a warning confirmation.

Set `AI_IMPORT_MAX_OUTPUT_TOKENS` to configure the maximum generated output
tokens per request (default `8000`). `AI_TEMPERATURE` defaults to `0`; OpenAI
requests also use a fixed seed and retry without temperature once when a model
does not support it. Anthropic requests use temperature `0`. Truncated
responses return a readable 422 error. Set `AI_IMPORT_DEBUG=true` to include
bounded diagnostics in the response and server logs. Diagnostics include
detected headings with character positions, passage numbers and block
ranges/type hints/item counts/retry state, same-number continuation headings,
segmentation strategy/confidence/line ranges, and a text preview of at most
600 characters. Server logs omit the preview. Segmenter token usage is logged
separately and included in aggregate import usage.

### Import evaluation harness

`npm run import:eval` runs the live importer against every `.docx`, `.pdf`, and
`.txt` file in `tests/golden/`. Each fixture needs a sibling
`<name>.expected.json` containing `module`, optional `sections`, and `blocks`
with `section`, `range`, `kind`, and an optional question-number-to-answer map.
The harness reports section, block, kind, question-coverage, answer, and token
usage scores. It requires the same provider/model environment as the importer
and is intentionally excluded from `npm test`.

## IELTS question types and tokens

The Reading and Listening editors, imported tests, student renderers, and
objective scorer support these token forms. Existing tokens remain valid.

| IELTS question type | Reading token | Listening token | Behavior |
| --- | --- | --- | --- |
| Multiple choice (one answer) | `[[mcq:Text A|Text B|Text C|Text D]]` or legacy `[[mc]]` | Same | Stores and scores the selected letter. |
| Choose TWO/THREE | `[[checkbox:2:A|B|C|D|E]]` | Same | One answer field; Reading scoring weights the field by its maximum choices. |
| True/False/Not Given | `[[tfng]]` | `[[tfng]]` | Accepts True, False, or Not Given. |
| Yes/No/Not Given | `[[ynng]]` | — | Accepts Yes, No, or Not Given. |
| Matching information | `[[matching-information:A|B|C:reusable]]` | `[[matching-information:A|B|C:reusable]]` | Labels may be reused. |
| Matching headings | `[[matching-headings:i|ii|iii:once]]` | `[[matching-headings:A|B|C:once]]` | Each option is used once; use `[[matching-example:i|ii:example=i]]` for an already-filled example. |
| Matching features | `[[matching-features:A|B|C:reusable]]` | `[[matching-features:A|B|C:reusable]]` | Labels may be reused. |
| Matching sentence endings | `[[matching-sentence-endings:A|B|C:once]]` | `[[matching-sentence-endings:A|B|C:once]]` | Ending labels are used once. |
| Summary completion with a list | `[[summary-with-list:A|B|C]]` | `[[summary-with-list:A|B|C]]` | Selects a list label. |
| Sentence/summary/note/table/flow-chart completion | `[[sentence:words=2]]`, `[[summary:words=2]]`, `[[note:words=2]]`, `[[table:words=2]]`, `[[flow-chart:words=2]]` | Same | Shows the word limit above the gap; over-limit answers are warning-only. |
| Diagram/plan/map label | `[[diagram-label:A|B|C]]` or `[[diagram-label]]` | Same | Selects from labels when provided, otherwise accepts typed text. Attach the diagram image to its passage/part in the creator. |
| Short answer | `[[input]]` or legacy `[[short]]` | Same | Accepts normalized text and slash-separated answer alternatives. |

Matching tokens can include `group=<id>` to scope the "use once" rule to a
specific set. Completion tokens accept `words=N`; `words=1:and-number` displays
the ONE WORD AND/OR A NUMBER limit. Reading creator validation rejects a full
test that is not exactly three passages, does not contain 40 weighted questions,
has missing answer keys, or has a total passage length outside 2,150–2,750
words. Listening validation still warns unless there are four parts with ten
questions each.
