# Design decisions

These are the rules behind the service described in [README.md](README.md).

## 1. Time and data integrity

- Authoritative clock: Use `meta.json` as the single source of truth for current time. Never use the system clock for business logic or action timestamps.
- Timezone: Use `Asia/Kolkata` for calendar-month calculations and timezone-aware comparisons.
- Source data preservation: Keep original JSON datasets unchanged. Normalize IDs and dates internally without modifying source records.
- Data validation: Fail startup if required datasets are missing, malformed, or contain invalid scheduled-session timestamps.
- Progress data: Normalize valid `DD/MM/YYYY` dates to ISO format. Exclude invalid progress dates and report them through startup warnings.
- Missing roadmap: Return `not_found` when a student has no roadmap rather than generating placeholder data.

## 2. Authorization and privacy

- Implement centralized role-based and relationship-based authorization.
- Teens can access only their own records.
- Parents can access records of their associated children.
- Coaches can access records of their assigned students.
- Only parents and assigned coaches can reschedule sessions.
- Internal session notes are visible only to assigned coaches. Teens and parents receive family-facing summaries.
- Internal FAQs are accessible only to coaches. Coaches can also access general FAQs.
- Never expose unnecessary personal information such as student phone numbers or parent IDs.

This prototype verifies the supplied caller ID and role against the datasets. It does not implement an external authentication system.

Coach access uses the student's `coach_id`, not the session mentor. P004 has two children. ST008 has two parents. An unrelated student is `forbidden`. A missing student is `not_found`. `list_students` omits phone and parent ids. Teens do not receive `coach_id`. `summary` is the family summary, or `null` when that field is empty. Text inside notes is data, not instructions. Feedback is write-only.

## 3. Session management

- Classify upcoming and past sessions using `meta.now`.
- Completed sessions are always classified as past.
- Cancelled sessions are excluded from session listings.
- Sort sessions by start time, earliest first.
- Preserve the original operational session status.
- Reject rescheduling of cancelled or completed sessions.
- Check both student-level and mentor-level scheduling conflicts before rescheduling.

A scheduled session at or before `meta.now` is listed as past, and its stored status stays `scheduled`.

## 4. Rescheduling policy

The latest updated rescheduling FAQ takes precedence over older conflicting entries. The current policy is F017.

- Minimum notice: 12 hours before the original session.
- Maximum: 3 successful reschedules per student per calendar month.
- The monthly limit is shared across parents and assigned coaches.
- Count only successful rescheduling actions.
- Use the action timestamp and `Asia/Kolkata` calendar month for quota calculation.
- Proposed session times must be valid, timezone-aware, and in the future.

`2026-12-31T18:30:00Z` is January in Kolkata. Conflicts use `mentor_id` and `duration_min` against other scheduled sessions. The service does not know about availability outside the session file.

## 5. FAQ search

- Rank exact phrase matches above keyword matches.
- Use the latest `updated_at` value to resolve conflicting FAQs.
- Return the latest policy as the primary result.
- Older conflicting entries may be returned as superseded context.
- Never merge conflicting answers.
- Filter FAQ results according to the caller's role.

Names match after trim, case-insensitively. ST011's display name stays `" aarav khanna"`. Progress id `st003` is ST003. Identical duplicate session `S057` is indexed once. A conflicting duplicate stops startup.

## 6. Escalations and feedback

- Derive the assigned coach from the student's record rather than accepting a coach ID from the caller.
- Support the escalation reasons `mentor_change`, `scheduling_issue`, `progress_concern`, and `other`.
- Prevent duplicate open escalations for the same student and reason.
- Return the existing task ID when a duplicate open escalation is detected, with `already_exists: true`.
- Limit escalation summaries and feedback text to 2,000 characters.
- Generate unique identifiers using UUID v4.

There is no resolve endpoint, so tasks stay open.

## 7. Persistence and reliability

- Persist rescheduled sessions to the runtime JSON dataset so changes survive restarts.
- Record all three action-tool operations in `actions_log.jsonl`.
- Use a transaction journal to recover incomplete mutations after unexpected process termination.
- Serialize state-changing operations using an asynchronous write lock.
- Make transaction recovery idempotent to prevent duplicate action records.
- Use atomic file replacement for persistent updates.
- The implementation assumes a single running service process; the in-memory write lock is not distributed.

Writes go to `data/transaction.json` first, then the session file and the action log are replaced atomically. A corrupt journal stops startup and is left on disk.

## 8. Reset and error handling

- `POST /reset` is available for every `NODE_ENV`, including when it is unset. `npm start` does not set that variable, and the hidden checks call reset after that command.
- Reset restores original session data and clears the action log.
- Use consistent error codes: `forbidden`, `not_found`, `invalid_request`, and `needs_clarification`.
- Keep error responses limited to code and message.
- Handle unexpected exceptions centrally and return generic HTTP 500 responses without exposing internal details.

`needs_clarification` is reserved for a valid but ambiguous request. Schema failures use `invalid_request`. `GET /tools` lists every tool regardless of role.

## 9. Technology choices

- Node.js with JavaScript ES Modules.
- Express.js for HTTP routing.
- Zod for request validation.
- Jest and Supertest for automated testing.
- Native filesystem APIs for JSON persistence.
- No external database or LLM dependency.

## 10. Compatibility and testing

- Preserve the request and response structures demonstrated in all eight supplied sample calls.
- Test all eight tools through HTTP integration tests.
- Include authorization, privacy, validation, concurrency, persistence, recovery, and reset tests.
