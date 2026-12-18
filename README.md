# Alcovia tools API

HTTP tool layer for the Alcovia assistant. Teens, parents, and coaches can read the students they are related to and record a small set of actions. There is no login, UI, database, or model. The caller id and role arrive on each request and are checked against the datasets.

The brief is in [ASSIGNMENT.md](ASSIGNMENT.md). The service reads `data/original/` and never writes those files. Mutable state is `data/runtime/sessions.json` and `data/actions_log.jsonl`.

## Stack and commands

Node.js 20+, JavaScript ESM, Express, Zod, Jest, Supertest.

```bash
npm install
npm start
npm test
```

`npm start` listens on port 3000, or `PORT` if set. The clock is `meta.now` (`2026-12-21T10:00:00+05:30`, `Asia/Kolkata`), not the system clock.

## Endpoints

`POST /tools/<tool_name>` with `{ "caller_id", "role", "args" }`. Success is `{ "ok": true, "data" }`. Failure is `{ "ok": false, "error": { "code", "message" } }`.

| Code | Status |
|---|---|
| `invalid_request` | 400 |
| `forbidden` | 403 |
| `not_found` | 404 |
| `needs_clarification` | 422 |
| `internal_error` | 500 |

`needs_clarification` is reserved for a request that is valid but ambiguous. Schema failures use `invalid_request`.

`GET /tools` lists all eight tools with descriptions and JSON Schemas. Tools are not hidden by role.

`POST /reset` restores runtime sessions from the original file and clears the action log. It runs only when `NODE_ENV` is `development` or `test`. Any other value, including unset, returns 403.

## Design Decisions & Assumptions

### 1. Time and Data Integrity

- Authoritative clock: Use `meta.json` as the single source of truth for current time. Never use the system clock for business logic or action timestamps.
- Timezone: Use `Asia/Kolkata` for calendar-month calculations and timezone-aware comparisons.
- Source data preservation: Keep original JSON datasets unchanged. Normalize IDs and dates internally without modifying source records.
- Data validation: Fail startup if required datasets are missing, malformed, or contain invalid scheduled-session timestamps.
- Progress data: Normalize valid `DD/MM/YYYY` dates to ISO format. Exclude invalid progress dates and report them through startup warnings.
- Missing roadmap: Return `not_found` when a student has no roadmap rather than generating placeholder data.

### 2. Authorization and Privacy

- Implement centralized role-based and relationship-based authorization.
- Teens can access only their own records.
- Parents can access records of their associated children.
- Coaches can access records of their assigned students.
- Only parents and assigned coaches can reschedule sessions.
- Internal session notes are visible only to assigned coaches. Teens and parents receive family-facing summaries.
- Internal FAQs are accessible only to coaches. Coaches can also access general FAQs.
- Never expose unnecessary personal information such as student phone numbers or parent IDs.

Note: This prototype verifies the supplied caller ID and role against the datasets; it does not implement an external authentication system.

### 3. Session Management

- Classify upcoming and past sessions using `meta.now`.
- Completed sessions are always classified as past.
- Cancelled sessions are excluded from session listings.
- Sort sessions by start time, earliest first.
- Preserve the original operational session status.
- Reject rescheduling of cancelled or completed sessions.
- Check both student-level and mentor-level scheduling conflicts before rescheduling.

### 4. Rescheduling Policy

The latest updated rescheduling FAQ takes precedence over older conflicting entries.

- Minimum notice: 12 hours before the original session.
- Maximum: 3 successful reschedules per student per calendar month.
- The monthly limit is shared across parents and assigned coaches.
- Count only successful rescheduling actions.
- Use the action timestamp and `Asia/Kolkata` calendar month for quota calculation.
- Proposed session times must be valid, timezone-aware, and in the future.

### 5. FAQ Search

- Rank exact phrase matches above keyword matches.
- Use the latest `updated_at` value to resolve conflicting FAQs.
- Return the latest policy as the primary result.
- Older conflicting entries may be returned as superseded context.
- Never merge conflicting answers.
- Filter FAQ results according to the caller's role.

### 6. Escalations and Feedback

- Derive the assigned coach from the student's record rather than accepting a coach ID from the caller.
- Support the escalation reasons `mentor_change`, `scheduling_issue`, `progress_concern`, and `other`.
- Prevent duplicate open escalations for the same student and reason.
- Return the existing task ID when a duplicate open escalation is detected.
- Limit escalation summaries and feedback text to 2,000 characters.
- Generate unique identifiers using UUID v4.

### 7. Persistence and Reliability

- Persist rescheduled sessions to the runtime JSON dataset so changes survive restarts.
- Record all three action-tool operations in `actions_log.jsonl`.
- Use a transaction journal to recover incomplete mutations after unexpected process termination.
- Serialize state-changing operations using an asynchronous write lock.
- Make transaction recovery idempotent to prevent duplicate action records.
- Use atomic file replacement for persistent updates.
- The implementation assumes a single running service process; the in-memory write lock is not distributed.

### 8. Reset and Error Handling

- Enable `POST /reset` only in development and test environments.
- Reset restores original session data and clears the action log.
- Use consistent error codes: `forbidden`, `not_found`, `invalid_request`, and `needs_clarification`.
- Keep error responses limited to code and message.
- Handle unexpected exceptions centrally and return generic HTTP 500 responses without exposing internal details.

### 9. Technology Choices

- Node.js with JavaScript ES Modules.
- Express.js for HTTP routing.
- Zod for request validation.
- Jest and Supertest for automated testing.
- Native filesystem APIs for JSON persistence.
- No external database or LLM dependency.

### 10. Compatibility and Testing

- Preserve the request and response structures demonstrated in all eight supplied sample calls.
- Test all eight tools through HTTP integration tests.
- Include authorization, privacy, validation, concurrency, persistence, recovery, and reset tests.

## Dataset notes

These follow from the supplied files and are not restated above.

- Coach access uses the student's `coach_id`, not the session mentor. P004 has two children. ST008 has two parents. An unrelated student is `forbidden`. A missing student is `not_found`.
- `list_students` omits phone and parent ids. Teens do not receive `coach_id`. `summary` is the family summary, or `null` when that field is empty. Text inside notes is data, not instructions. Feedback is write-only.
- Names match after trim, case-insensitively. ST011's display name stays `" aarav khanna"`. Progress id `st003` is ST003. ST015 has no roadmap.
- Identical duplicate session `S057` is indexed once. A conflicting duplicate stops startup. Current reschedule policy is F017. `2026-12-31T18:30:00Z` is January in Kolkata.
- Conflicts use `mentor_id` and `duration_min` against other scheduled sessions. The service does not know about availability outside the session file.
- A duplicate open escalation returns the existing task with `already_exists: true`. There is no resolve endpoint, so tasks stay open. A scheduled session at or before `meta.now` is listed as past, and its stored status stays `scheduled`.
- Writes go to `data/transaction.json` first, then the session file and the action log are replaced atomically. A corrupt journal stops startup and is left on disk. `needs_clarification` is reserved for a valid but ambiguous request. Schema failures use `invalid_request`. `GET /tools` lists every tool regardless of role.
