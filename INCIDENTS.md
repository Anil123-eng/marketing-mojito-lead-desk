# Lead Desk incident report

This report records the six reported issues, the causes found in the implementation, the fixes applied, and the regression coverage added. Existing migrations `001`, `002`, and `003` were not changed.

## 1. Leads missing from the morning digest

- **Observed behavior:** Leads near the edges of an IST calendar day were reported missing from the next morning's digest.
- **Root cause:** `digestWindow()` built its start from a date string without a timezone, so JavaScript interpreted it using the process timezone. The end used an explicit IST offset. The resulting interval therefore depended on runtime timezone configuration and could have a shifted start boundary. The previous code did not make both boundaries independent of runtime timezone.
- **Fix implemented:** `server/lib/time.js` now derives IST calendar dates and constructs explicit `+05:30` day boundaries. `server/lib/digest.js` uses the previous IST day as a half-open range (`>= start`, `< next day start`).
- **Regression tests:** `test/digest.test.js` checks the explicit UTC instants for IST midnight and verifies that leads just after the start and just before the end are included while a lead at the next day's midnight is excluded.
- **Relevant files:** `server/lib/time.js`, `server/lib/digest.js`, `test/digest.test.js`.

## 2. Leads today counter resets on the live site

- **Observed behavior:** The dashboard counter could report zero or inconsistent values across live requests and Lambda instances.
- **Root cause:** `server/app.js` kept `leadsToday` and `counterDay` in app-instance memory. Lambda instances have separate memory and can be frozen or restarted, so the count was neither shared nor durable.
- **Fix implemented:** `GET /api/stats` now counts persisted lead rows between the current IST day's explicit start and next-day start. The per-instance counter was removed. Migration 005 adds a supporting date/order index.
- **Regression tests:** `test/leads.test.js` inserts leads on and around IST day boundaries and queries stats through a second app instance sharing the database; the expected count includes the persisted leads for the current IST day only.
- **Relevant files:** `server/app.js`, `server/lib/time.js`, `server/migrations/005_lead_indexes_and_submission_keys.sql`, `test/leads.test.js`.

## 3. Leads list slows as records grow

- **Observed behavior:** The leads list became slow with hundreds of records.
- **Root cause:** `GET /api/leads` fetched the lead rows and then issued separate owner and note-count queries for each row. This made query count grow with the number of leads. It also returned the full result set without pagination.
- **Fix implemented:** The list route now retrieves owner names and aggregated note counts in one joined query. It supports bounded keyset pagination, ordered by `created_at DESC, id DESC`. `LeadList.jsx` requests pages of 50 and provides Previous/Next controls; the API keeps its array response and returns one lookahead row to determine whether another page exists. Migration 005 adds indexes for lead ordering/team filtering and note lookup.
- **Regression tests:** `test/leads.test.js` checks that query count remains bounded, verifies owner and note-count fields, and pages through tied timestamps and 121 leads. It inserts a newer lead between page requests and checks that the original rows are still returned exactly once, including on the last page.
- **Relevant files:** `server/app.js`, `server/migrations/005_lead_indexes_and_submission_keys.sql`, `web/src/LeadList.jsx`, `test/helpers.js`, `test/leads.test.js`.

## 4. Sales managers can see Accounts leads

- **Observed behavior:** Managers could see leads from the other team; individual detail and note routes also did not check team visibility.
- **Root cause:** `leadScope()` returned the unrestricted predicate `1 = 1` for managers. The detail and note routes fetched by lead ID without applying any user scope.
- **Fix implemented:** `server/lib/access.js` scopes managers to their team, preserves the existing member team/ownership rule, and leaves admins unrestricted. The list, detail, and note creation routes apply the same scope; out-of-scope lead IDs return not found.
- **Regression tests:** `test/leads.test.js` verifies each team's manager list, rejects cross-team detail and note creation, and confirms admins can still access both teams.
- **Relevant files:** `server/lib/access.js`, `server/app.js`, `test/leads.test.js`.

## 5. Notes disappear after migration

- **Observed behavior:** Notes created before the content-column migration could appear blank when read.
- **Root cause:** Migration 003 adds `notes.content` and then updates rows where `content IS NOT NULL`. Newly added values are null, so the old `body` text was not copied. The API reads `content` as the displayed note text.
- **Fix implemented:** Migration 004 backfills `content = body` where `content IS NULL`. Migration 003 remains unchanged, and already populated content is preserved.
- **Regression tests:** `test/migrations.test.js` creates a note under migrations 001-002, applies migration 003 and then 004, and verifies the note content is restored. It also verifies that a populated `content` value is not overwritten.
- **Relevant files:** `server/migrations/004_notes_content_backfill.sql`, `server/app.js`, `test/migrations.test.js`.

## 6. Duplicate thank-you messages and duplicate leads

- **Observed behavior:** Retried or repeated form submissions could create multiple leads and multiple thank-you outbox records.
- **Root cause:** The form already supplied a submission ID, but the route ignored it for deduplication. The old route sent the thank-you before inserting the lead, and the schema had no durable submission-key constraint. Concurrent requests could therefore each send and insert.
- **Fix implemented:** Migration 005 creates `lead_submissions` with a primary key on `submission_id`, maps historical duplicate IDs to the lowest lead ID without changing historical lead rows, adds an outbox submission ID column, and creates a unique partial outbox index. The route uses `BEGIN IMMEDIATE` to insert the lead, submission key, and thank-you outbox row in one database transaction. A repeated ID returns the canonical lead without another outbox record. The mailer has a synchronous `enqueue()` method that shares the existing outbox insert logic; the existing thank-you subject and body format are retained. The form disables Send while a request is pending and keeps its ID if a request fails.
- **Regression tests:** `test/leads.test.js` submits one ID concurrently and again as a retry, then checks for one lead, one key, one outbox row, and the original message formatting. It also forces enqueue failure and verifies the transaction leaves no lead, key, or outbox row. `test/migrations.test.js` verifies historical duplicate IDs map to the lowest lead ID while both historical lead rows remain unchanged.
- **Relevant files:** `server/app.js`, `server/lib/mailer.js`, `server/migrations/005_lead_indexes_and_submission_keys.sql`, `web/src/EnquiryForm.jsx`, `test/leads.test.js`, `test/migrations.test.js`.

## Verification recorded

- Complete test suite: 13 passed, 0 failed.
- Production build: succeeded.

