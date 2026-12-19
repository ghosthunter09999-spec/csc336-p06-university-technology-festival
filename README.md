# University Technology Festival — CSC336 P06

MERN application (MongoDB, Express, React + Vite, Node) for a three-day
university technology festival, built exactly to the CSC336 Task 1 P06
specification: 11 views (Home, Events, Event Details, Sign In, Register,
Participant Dashboard, My Profile, Organizer Dashboard, Manage Events,
Admin Dashboard, Users), participant/organizer/admin/judge roles, an
admin-controlled stored festival clock (Pakistan time), and the P06 rule
that at most two published Competitions of the same organizer may have
registration windows open at any one instant (Workshops exempt).

## Task 2 registration system

On top of Task 1, the Task 2 (P06) registration system provides: solo
Workshop entries and team Competition entries (captain-formed teams of
3–5 accepted members including the captain, submitted by the captain
only), one place per entry against capacity, vacancies / queue size /
own status on every event, a maximum of 5 confirmed entries per
participant across the festival (including closed events; waiting
consumes no allowance), waiting-list priority Division C, then B, then
A with earlier waiting requests first inside a division, invitations
by email with accept / decline / revoke / expiry records, roster and
captaincy locking while an entry is active, withdrawal (owner must give
a reason) with settlement of eligible waiting claims across open events
in ascending event-code order, entry history, dated notices with
persistent read status, and clock-driven expiry of waiting entries and
outstanding invitations at each closing time. New views: My Entries,
My Teams, Notices, and the organizer Event Claims view.

A dedicated participant account for assessment is seeded when
`SEED_PARTICIPANT_EMAIL` and `SEED_PARTICIPANT_PASSWORD` (and optionally
`SEED_PARTICIPANT_NAME`) are set in the environment. The assessment test
accounts are listed in the Test Accounts table below, as instructed for
this assessment.

## Final Task 3 program, payments, attendance and judging

On top of Tasks 1 and 2, the Final Task 3 (P06) system provides: a public
program browsable by festival day and venue with remaining places
(unscheduled published events stay available for registration), venues
with seat counts (a Workshop needs one seat per advertised place, a
Competition needs 5 seats per team it can admit), organizer scheduling
09:00-18:00 Pakistan time on the hour or half hour with venue,
participant and judge overlap protection and optimistic allocation
versions, one invoice per confirmed entry with a 15% discount when the
original confirmation is strictly before the registration midpoint,
simulated full-balance payments verified or rejected by the administrator,
refunds (80% voluntary withdrawal, 100% organizer withdrawal, fully
refundable on cancellation, payable in installments), attendance fixed
and finalized per scheduled event (only fully settled entries may be
present), three distinct judges per scheduled competition, qualification
(captain plus at least 75% of the roster present), Design / Execution /
Impact scoring weighted 20% / 35% / 45% with versioned published rankings,
captain appeals within 24 festival hours with administrator rulings and
republished rankings, financial reports, and an administrator audit trail
(actor or System, festival time, before-and-after values). New views:
Program, Results, My Schedule, My Statements, My Results, organizer
Program / Attendance / Judges, Judge evaluations, and administrator
Venues, Payments, Reports, Appeals and Audit.

API base URL: https://university-festival-tech.vercel.app/api
All API operations used by the application are documented in
[API.md](API.md).

Three dedicated judge accounts for assessment are seeded when
`SEED_JUDGE1/2/3_EMAIL` and `SEED_JUDGE1/2/3_PASSWORD` are set in the
environment.

## Test Accounts (for assessment)

Live website: https://university-festival-tech.vercel.app

API base URL: https://university-festival-tech.vercel.app/api

| Role | Email (username) | Password |
| --- | --- | --- |
| Admin | admin@festival.local | P06-Admin-7392-Kx |
| Organizer 1 | organizer1@festival.local | P06-Org1-4815-Mq |
| Organizer 2 | organizer2@festival.local | P06-Org2-9264-Zr |
| Participant | participant@festival.local | P06-Part-8584-nb |
| Judge 1 | judge1@festival.local | P06-Judge1-6024-Qf |
| Judge 2 | judge2@festival.local | P06-Judge2-7519-dy |
| Judge 3 | judge3@festival.local | P06-Judge3-9278-uJ |

Submitted by: Mohsin Yaseen (FA24-BSE-058) — CSC336 Web Technologies, Final Task 3, Profile P06.

## Project structure

```
api/        Vercel serverless entry point (exports the Express app)
backend/    Express API, Mongoose models, JWT auth, seed script, API tests
frontend/   React (Vite) single-page app with react-router
vercel.json Vercel build/output/rewrites configuration
```

On Vercel the built frontend is served from the CDN and `/api/*` requests
run the Express app as a serverless function. When run locally with
`npm start`, the backend serves the built frontend itself.

## Local setup

Requirements: Node.js 18+ and a MongoDB database (local or Atlas).

```bash
npm install
cp .env.example .env   # then edit .env with your own values
npm run seed           # creates festival, admin, 2 organizers, seeded published events
npm run build          # builds the frontend into frontend/dist
npm start              # serves API + frontend on PORT (default 5000)
```

For development with hot reload, run the backend and frontend separately:

```bash
npm run dev            # backend on http://localhost:5000
npm run dev:frontend   # frontend on http://localhost:5173 (proxies /api)
```

## Environment variables

See `.env.example`. Required: `MONGODB_URI`, `JWT_SECRET`. Optional:
`PORT`, `CLIENT_ORIGIN`, and the `SEED_*` account settings. Never commit
`.env` or a database credential. (The Test Accounts table above lists the
assessment accounts only, as instructed for this assessment.)

## Seed data and test accounts

`npm run seed` creates:

- A configured festival starting 10 days after the seed day, with the
  stored clock set to 09:00 PKT on the seed day (at least seven days
  before the festival, as required).
- One admin and two organizer accounts, taken from the `SEED_*`
  environment variables (local development defaults are in
  `.env.example` — change them before deploying).
- The seeded published events (COMP101, COMP102, WORK101, WORK102,
  COMP201, COMP202, WORK201, WORK202) covering both formats and all
  three states (Closed, Open, Upcoming), respecting the P06 overlap
  rule.

Seeding is skipped if a festival is already configured. Set
`SEED_RESET=true` to wipe users, events and festival configuration and
seed again.

## Tests

```bash
npm test
```

Runs API tests against an in-memory MongoDB covering all three tasks:
the P06 overlap rule (third overlapping competition rejected, workshop
exempt, touching windows allowed, unpublish frees a slot, violating edit
rejected with the record preserved), state transitions on clock advance,
default catalog ordering/filters/pagination, home deadlines, auth and
role restrictions, case-insensitive email uniqueness, publish/unpublish
timing, edit rules after opening, festival date locking, the Task 2
registration system (entries, teams, invitations, allowance, Division
C>B>A waiting priority, settlement, locking, notices, simultaneous
requests under the distributed lock), the Final Task 3 program system
(venues and seat needs, allocation conflicts and versions, invoice
discount midpoint, payment lifecycle, refunds and cancellation,
attendance and qualification, judge privacy, scoring/ranking/appeals,
audit pagination and redaction, strict numeric types), and the seed
data.

## Deployment on Vercel

1. Create a MongoDB Atlas cluster and database user. In Atlas under
   **Network Access**, allow access from anywhere (`0.0.0.0/0`) — Vercel
   serverless functions do not have a fixed IP address.
2. In Vercel, choose **Add New → Project** and import this GitHub
   repository (`ghosthunter09999-spec/csc336-p06-university-technology-festival`).
3. Keep the root directory as the repository root and set the framework
   preset to **Other**. The committed `vercel.json` already sets the
   install command (`npm install`), build command (`npm run build`),
   output directory (`frontend/dist`), the `/api/*` serverless function,
   and the SPA fallback rewrite, so no build settings need changing.
4. Add these environment variables in the Vercel project (Production):
   - `MONGODB_URI` — the Atlas connection string (with database name)
   - `JWT_SECRET` — a long random secret

   The `SEED_*` variables configure the seeded admin, organizer,
   participant and judge accounts. Add them in Vercel as well if the
   assessment accounts should be ensured on API requests; otherwise run
   the seed script from your local machine (step 6).
5. Click **Deploy** and wait for the deployment to finish.
6. Seed the production database once from your local machine, using the
   production Atlas URI and strong seed passwords (names only shown —
   use your own values):

   ```bash
   npm install
   MONGODB_URI='<production Atlas URI>' \
   SEED_ADMIN_NAME='<name>' SEED_ADMIN_EMAIL='<email>' SEED_ADMIN_PASSWORD='<strong password>' \
   SEED_ORGANIZER1_NAME='<name>' SEED_ORGANIZER1_EMAIL='<email>' SEED_ORGANIZER1_PASSWORD='<strong password>' \
   SEED_ORGANIZER2_NAME='<name>' SEED_ORGANIZER2_EMAIL='<email>' SEED_ORGANIZER2_PASSWORD='<strong password>' \
   npm run seed
   ```

   Alternatively put the same variables in a local `.env` file (copied
   from `.env.example`) and run `npm run seed`. Seeding is skipped if a
   festival is already configured.
7. Open the live HTTPS URL in a fresh browser (or private window) and
   verify Home, Events, sign-in for the admin and both organizers, the
   dashboards, and that refreshing on any view (for example `/events`)
   still loads the page.
