# API Operations

Base URL: `https://university-festival-tech.vercel.app/api`
(site: `https://university-festival-tech.vercel.app`). Paths below are
relative to that base URL.
All requests and responses are JSON. Authenticated requests send
`Authorization: Bearer <token>` from sign-in/registration. Roles are enforced
by the server: `participant`, `organizer`, `admin`, `judge`. All recorded
activity times use the stored festival clock. Errors return
`{ "message": "..." }` with a 4xx status; conflict responses may also carry
`conflicts`, `allocation`, `obsolete` or `superseded` fields (below).

## Auth

| Method | Path | Who | Body / notes |
|---|---|---|---|
| POST | `/auth/register` | public | `{name,email,password,university,academicDivision}` → participant + token |
| POST | `/auth/sign-in` | public | `{email,password}` → user + token |
| GET | `/auth/me` | any role | current account |
| PUT | `/auth/profile` | participant | `{name,university}` only |

## Public catalogue and program

| Method | Path | Notes |
|---|---|---|
| GET | `/home` | festival, published total, next deadlines (cancelled excluded) |
| GET | `/events?search=&format=&state=&sort=&page=` | published, non-cancelled catalogue; each event has `registration`, `remainingPlaces`, `allocation`, `unscheduled` |
| GET | `/events/:code` | event detail incl. remaining places, allocation or `unscheduled`, and `cancellation` record when cancelled |
| GET | `/program?day=YYYY-MM-DD&venue=CODE` | published non-cancelled events with day/venue/session, unscheduled flagged, remaining places; also `days`, `venues`, `scheduled`, `unscheduled` lists |
| GET | `/venues` | venue list for browsing |
| GET | `/cancellations` | public cancellation records |
| GET | `/results` | competitions with publication versions |
| GET | `/results/:code?version=n` | ranking version (latest when omitted); unpublished → `published:false`, no rows |
| GET | `/events/:code/results?version=n` | same as above |

## Participant

| Method | Path | Body / notes |
|---|---|---|
| GET | `/participant/dashboard` | open events, allowance, entries, unread notices |
| GET | `/participant/entries` | own entry history + allowance |
| POST | `/participant/events/:code/enter` | enter a workshop |
| POST | `/participant/entries/:id/withdraw` | voluntary withdrawal (80% refund entitlement); returns statement |
| GET | `/participant/teams` · POST `/participant/teams` | list / form team `{eventCode,name}` |
| POST | `/participant/teams/:id/invitations` | captain invites `{email}` |
| POST | `/participant/invitations/:id/accept` · `/decline` · `/revoke` | invitation decisions |
| GET | `/participant/invitations` | received and sent |
| POST | `/participant/teams/:id/leave` · `/transfer` `{memberId}` · `/enter` | roster/captaincy/entry |
| GET | `/participant/notices` · POST `/participant/notices/:id/read` | notices |
| GET | `/participant/schedule` | `confirmedSessions` in time order; `waiting` and `unscheduled` separate |
| GET | `/participant/statements` | statements for all own confirmed entries |
| GET | `/participant/entries/:id/statement` | roster members only, retained after withdrawal: fee, discount, charge, verified, balance, refund entitlement, installments, refund due, payments |
| POST | `/participant/entries/:id/payments` | entrant/captain only; `{reference, amount, idempotencyKey?}`; amount must equal the full outstanding balance; one pending per entry; reference unique trimmed/case-insensitive forever |
| GET | `/participant/results/:code?version=n` | ranking plus `mine` (own averages/rank/score) and `qualification` (exclusion reason, no rank) |
| GET | `/participant/appeals` | own appeals |
| POST | `/participant/appeals` | recorded captain of a ranked team, once per competition: `{entryId, criterion: design\|execution\|impact, grounds}` within 24 festival hours of first publication (closing instant excluded) |

## Organizer

| Method | Path | Body / notes |
|---|---|---|
| GET | `/organizer/dashboard` · `/organizer/events?search=` | own counts/events |
| POST | `/organizer/events` · PUT `/organizer/events/:code` | create/edit (code immutable; cancelled events cannot be edited; capacity increase breaking an allocation's seat need is rejected, reduction preserves it) |
| POST | `/organizer/events/:code/publish` · `/unpublish` | before opening only; cancelled cannot reopen; an allocated event cannot be unpublished while its allocation exists |
| GET | `/organizer/events/:code/claims` | occupancy, queue, rosters, blocking members, schedule conflicts |
| POST | `/organizer/events/:code/entries/:entryId/withdraw` | `{reason}` required; 100% refund entitlement |
| GET | `/organizer/venues` · GET `/organizer/judges` | pickers |
| GET | `/organizer/events/:code/allocation` | current allocation (or unscheduled) + seat need |
| PUT | `/organizer/events/:code/allocation` | `{venueCode, day, start:"HH:MM", end:"HH:MM", expectedVersion, idempotencyKey?}` — strict two-digit `HH:MM`; one festival day, 09:00–18:00 PKT on :00/:30, positive duration; move allowed, never unscheduled; back-to-back allowed; venue/participant/judge overlap or seat shortage → 409 with `conflicts` identifying affected records (no other roster exposed); moving an existing allocation requires `expectedVersion` equal to its current version (first allocation needs none / 0), obsolete or missing → 409 with current `allocation`; an identical-target retry returns the current allocation as a no-op |
| PUT | `/organizer/events/:code/judges` | `{judgeIds:[3 distinct judge accounts]}` for a scheduled competition; may be assigned/changed after attendance opens; fixed only once the first evaluation is submitted |
| GET | `/organizer/events/:code/attendance` | roster, settled flags, decisions, qualification |
| POST | `/organizer/events/:code/attendance/open` | after registration closes, scheduled events only; fixes venue/session/roster |
| PUT | `/organizer/events/:code/attendance` | `{decisions:[{entryId,userId,present}]}`; only fully settled entries may be present; conflicting duplicate decisions for one member in a request → 400 |
| POST | `/organizer/events/:code/attendance/finalize` | requires a decision for every confirmed member; final is immutable |
| GET | `/organizer/events/:code/evaluation-progress` | submitted counts only (unpublished scores stay private), excluded teams with reasons |
| POST | `/organizer/events/:code/publish-results` | owner only; every eligible team needs 3 submitted evaluations and ≥1 qualifier; creates immutable ranking version 1 and notifies eligible members; repeats are no-ops |
| GET | `/organizer/events/:code/results?version=n` | ranking + qualification/excluded |

## Judge

| Method | Path | Body / notes |
|---|---|---|
| GET | `/judge/competitions` | only assigned competitions, session, own progress |
| GET | `/judge/competitions/:code` | eligible teams only (no excluded rosters/reasons, no judge emails), own draft, submitted scores and preserved versions |
| PUT | `/judge/competitions/:code/draft` | `{entryId, design?, execution?, impact?}` private partial draft; never replaces a submission |
| POST | `/judge/competitions/:code/evaluations` | `{entryId, design, execution, impact}` whole scores 0–100, all three required, eligible teams after final attendance; revision before publication appends a preserved version with author + festival time; identical resubmission is a no-op (no new version) |

## Administrator

| Method | Path | Body / notes |
|---|---|---|
| GET | `/admin/dashboard` | account/event totals (incl. Cancelled) |
| PUT | `/admin/festival` | `{title, firstDate, clock?}` configure festival |
| POST | `/admin/advance-clock` | `{clock}` move stored clock forward; crossed closings expire waiting entries/invitations |
| GET | `/admin/users?search=&role=` · POST `/admin/users` | list / create organizer or judge `{name,email,password,role}` |
| GET | `/admin/venues` | venues with allocation counts |
| POST | `/admin/venues` | `{code,name,seats,idempotencyKey?}` code and name unique trimmed case-insensitive, seats positive whole number (JSON number) |
| PUT | `/admin/venues/:code` | `{name,seats}` code immutable, name unique trimmed case-insensitive; seat reduction below an existing allocation's need is rejected |
| DELETE | `/admin/venues/:code` | only when no event is allocated |
| GET | `/admin/payments?status=&eventCode=` | payments incl. `verifiedBeforeCancellation` / `pendingAtCancellation` flags |
| POST | `/admin/payments/:id/verify` | verify pending payment; settles the invoice at zero balance; repeats are no-ops |
| POST | `/admin/payments/:id/reject` | `{reason}` required; frees the pending slot, reference stays consumed |
| POST | `/admin/events/:code/cancel` | `{reason}` published event until attendance opens; releases venue/judges, active entries withdrawn, invitations ended, balances/pending voided, every verified payment fully refundable (replacing earlier entitlement), public record preserved, cannot reopen; repeats are no-ops |
| POST | `/admin/invoices/:id/refunds` | `{transactionId, amount, idempotencyKey?}` refund installment; transaction ID unique forever, amount ≤ unpaid entitlement; identical retry returns the recorded installment |
| POST | `/admin/entries/:id/refunds` | same, addressed by entry |
| GET | `/admin/statements?entryId=` or `?reference=` | statement history by entry ID or payment reference |
| GET | `/admin/reports?organizerId=&eventCode=` | joint organizer+event filter; entry counts by status, verified receipts, refunds paid/outstanding, net cash retained, per-event breakdown |
| GET | `/admin/audit?eventCode=&action=&limit=1000&offset=0` | audit trace (allocations, payments, cancellations, rulings, refunds, attendance, publication, appeals) with actor (`System` for automated), festival time, before/after; `limit` 1–5000 (default 1000) + `offset`, response carries `total`/`hasMore`; unpublished evaluation scores are redacted |
| GET | `/admin/appeals?eventCode=&status=` | appeals with latest ranking version and superseded flag |
| POST | `/admin/appeals/:id/rule` | `{decision:"accepted"\|"rejected", reason, certifiedScore?, currentVersionReviewed?}` once per appeal; acceptance needs a different certified whole score 0–100 and publishes one new ranking version; a superseded ranking requires `currentVersionReviewed` to equal the current version; repeats are no-ops |

## Rules computed by the server

- Invoice per confirmed entry (including pre-program confirmations, backfilled
  lazily): 15% discount when the original confirmation is strictly before the
  registration midpoint; charge rounded to whole rupees, halves up; zero
  charge is settled immediately.
- Seat need: workshop = advertised places; competition = 5 × team capacity.
- A schedule conflict prevents confirmation (not joining a full queue);
  settlement after schedule changes/withdrawals runs in ascending event-code
  order, division C → B → A, then queue order; skipped claims keep places.
- Qualification: captain present and ≥75% of roster present (rounded up,
  captain counted once). Averages of the three judges; Design 20%, Execution
  35%, Impact 45%; rank by unrounded total, then Impact average, then entry
  order; consecutive ranks; display two decimals, halves up.
- Simultaneous mutations are serialized by a MongoDB-backed lock; repeating a
  completed operation repeats no financial, allocation or notification
  effects; transaction/reference reuse for a different operation is rejected.

## Response examples

Sign-in (`POST /auth/sign-in`):

```json
{ "token": "<jwt>", "user": { "id": "...", "name": "Judge 1",
  "email": "judge1@festival.local", "role": "judge" } }
```

Program (`GET /program?day=2026-12-27`):

```json
{ "days": ["2026-12-27", "2026-12-28", "2026-12-29"],
  "events": [{ "code": "COMP102", "state": "Open", "remainingPlaces": 20,
    "unscheduled": false,
    "allocation": { "venueCode": "V1", "day": "2026-12-27",
      "start": "09:00", "end": "11:00", "version": 1,
      "judges": [{ "id": "...", "name": "Judge 1" }] } }],
  "scheduled": [], "unscheduled": [] }
```

Allocation move (`PUT /organizer/events/COMP102/allocation` with
`{venueCode, day, start, end, expectedVersion: 1}`) → `200`:

```json
{ "allocation": { "eventCode": "COMP102", "venueCode": "V2",
    "day": "2026-12-27", "start": "13:00", "end": "15:00", "version": 2 },
  "repeated": false }
```

An obsolete version instead returns `409`:
`{ "message": "...obsolete version...", "obsolete": true,
"currentVersion": 2, "allocation": { "...": "current allocation" } }`.

Payment (`POST /participant/entries/<entryId>/payments`
`{reference, amount}`) → `201`:

```json
{ "payment": { "id": "...", "reference": "REF-1", "amount": 849,
    "status": "pending" },
  "statement": { "invoice": { "charge": 849, "balance": 849,
    "status": "outstanding" } } }
```

Results (`GET /results/COMP102?version=1`):

```json
{ "eventCode": "COMP102", "published": true, "latestVersion": 1,
  "ranking": { "version": 1, "rows": [{ "rank": 1, "teamName": "Alpha",
    "displayAverages": { "design": 80, "execution": 90, "impact": 100 },
    "displayTotal": 92.5 }] } }
```

Audit (`GET /admin/audit?eventCode=COMP102&limit=2&offset=0`):

```json
{ "total": 42, "limit": 2, "offset": 0, "hasMore": true,
  "audit": [{ "action": "allocation-moved", "actor": "Organizer One",
    "at": "2026-12-17T04:00:00.000Z", "before": {}, "after": {} }] }
```
