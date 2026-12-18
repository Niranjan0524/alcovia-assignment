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

## Authorization

`caller_id` must exist for the given role: a student, a parent, or a coach. A mismatch is `forbidden`.

A teen sees only their own record. A parent sees students in that parent's `student_ids` (P004 has two children; ST008 has two parents). A coach sees students whose `coach_id` is theirs, not the session mentor. An unrelated student is `forbidden`. A missing student is `not_found`.

`list_students` never returns phone or parent ids. Teens do not receive `coach_id`. Session `internal_note` is returned only to the assigned coach. `summary` is the family summary, or `null` when empty. Text inside notes is data, not instructions. Internal FAQs (`audience: "internal"`) are coach-only. Feedback is write-only.

## Decisions from the data

- ST015 has no roadmap, so `get_roadmap` returns `not_found`.
- Names are matched trimmed and case-insensitively. ST011's display name stays `" aarav khanna"`. Progress id `st003` is ST003.
- Valid `DD/MM/YYYY` progress dates become `YYYY-MM-DD`. Impossible dates are dropped at startup and are not guessed.
- Identical duplicate session `S057` is indexed once. A conflicting duplicate would stop startup.
- Conflicting FAQs keep the newer `updated_at` as the answer. The older one is returned with `superseded: true` and is not merged. Current reschedule policy is F017: at least 12 hours' notice and at most 3 reschedules per student per month.
- That limit counts successful reschedules for one student in the `Asia/Kolkata` month of the action, using `meta.now`. Callers share the count. A failed request does not count. `2026-12-31T18:30:00Z` is January in Kolkata.
- Reschedule conflicts use `mentor_id` and `duration_min` against other scheduled sessions for that student and that mentor. This does not know about availability outside the session file.
- Escalation reasons besides `mentor_change` are `scheduling_issue`, `progress_concern`, and `other`. The coach id comes from the student. An open task for the same student and reason returns the existing id with `already_exists: true`. There is no resolve endpoint, so tasks stay open.
- Only `scheduled` sessions can move. A scheduled session at or before `meta.now` is listed as past, and its stored status stays `scheduled`.

## Persistence

One Node.js process. A process-local queue serializes writes. It is not a distributed lock.

A change is written to `data/transaction.json` first, then the session file and the action log are replaced atomically (temp file, flush, rename). Startup replays a valid journal and will not duplicate an `action_id`. A corrupt journal stops startup and is left on disk. Reset uses the same journal.
