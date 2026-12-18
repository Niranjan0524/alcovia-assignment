# Alcovia tools API

HTTP tool layer for the Alcovia assistant. Teens, parents, and coaches can read the students they are related to and record a reschedule, an escalation, or feedback. There is no login, UI, database, or model. Each request carries `caller_id` and `role`, and those are checked against the datasets.

The longer decision list is in [DESIGN.md](DESIGN.md). The brief is in [ASSIGNMENT.md](ASSIGNMENT.md).

## How to run

Node.js 20 or newer.

```bash
npm install
npm start
npm test
```

`npm start` listens on port 3000, or `PORT` if set. The clock is `meta.now` (`2026-12-21T10:00:00+05:30`, `Asia/Kolkata`), not the system clock.

`POST /tools/<tool_name>` takes `{ "caller_id", "role", "args" }`. Success is `{ "ok": true, "data" }`. Failure is `{ "ok": false, "error": { "code", "message" } }` with `invalid_request` (400), `forbidden` (403), `not_found` (404), or `needs_clarification` (422). An unexpected fault is `internal_error` (500) and includes no stack trace. `GET /tools` lists all eight tools with descriptions and JSON Schemas. `POST /reset` restores the original sessions and clears `data/actions_log.jsonl`. Reset runs only when `NODE_ENV` is `development` or `test`.

The service reads `data/original/` and never writes those files. Mutable state is `data/runtime/sessions.json` and `data/actions_log.jsonl`.

## What the data required

- A teen sees only their own record. A parent sees `student_ids` (P004 has two children; ST008 has two parents). A coach sees students whose `coach_id` is theirs, not the session mentor. Phone numbers and parent ids are never returned. Teens do not receive `coach_id`.
- `internal_note` is coach-only. Family callers get `summary`, or `null` when it is empty. Internal FAQs are coach-only. Notes are data, not instructions. Feedback is write-only.
- Names match after trim, ignoring case. ST011's stored name stays `" aarav khanna"`. Progress id `st003` is ST003. Valid `DD/MM/YYYY` dates become `YYYY-MM-DD`. Impossible dates are dropped with a startup warning and are not guessed. ST015 has no roadmap, so `get_roadmap` is `not_found`.
- Session `S057` is duplicated identically and is indexed once. A conflicting duplicate would stop startup. Cancelled sessions are omitted. Completed sessions are past. A scheduled session at or before `meta.now` is listed as past, and its stored status stays `scheduled`.
- Conflicting FAQs keep the newer `updated_at`. The older copy is returned with `superseded: true` and is not merged. The current reschedule rule is F017: at least 12 hours' notice and at most 3 successful reschedules per student per `Asia/Kolkata` month. Callers share that count. A failed attempt does not count. `2026-12-31T18:30:00Z` is January in Kolkata.
- Only a parent or the assigned coach can reschedule, and only a `scheduled` session. Conflicts use `mentor_id` and `duration_min` against other scheduled sessions. This does not know about availability outside the file. Escalation reasons besides `mentor_change` are `scheduling_issue`, `progress_concern`, and `other`. The coach id comes from the student. A duplicate open task returns the existing id with `already_exists: true`. There is no resolve endpoint.

This process is the only writer. A journal in `data/transaction.json` is replayed on startup. The write lock is not distributed.
