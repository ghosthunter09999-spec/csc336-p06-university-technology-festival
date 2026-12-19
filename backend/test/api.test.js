import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app.js';
import { createUserAccount } from '../src/utils/helpers.js';
import { seedDatabase } from '../src/seed.js';
import Event from '../src/models/Event.js';
import Festival from '../src/models/Festival.js';
import User from '../src/models/User.js';
import { Lock } from '../src/models/Registration.js';
import { Invoice, Allocation, Evaluation } from '../src/models/Program.js';
import { rankingArithmetic } from '../src/utils/program.js';
import {
  acquireRegistrationLock, releaseRegistrationLock, withRegistrationLock,
} from '../src/utils/registration.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret';
process.env.SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'test-admin-password';
process.env.SEED_ORGANIZER1_PASSWORD = process.env.SEED_ORGANIZER1_PASSWORD || 'test-organizer1-password';
process.env.SEED_ORGANIZER2_PASSWORD = process.env.SEED_ORGANIZER2_PASSWORD || 'test-organizer2-password';

let mongo;
let server;
let base;
const tokens = {};

async function req(method, path, { token, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json().catch(() => ({})) };
}

async function signIn(email, password = 'password123') {
  const { status, data } = await req('POST', '/api/auth/sign-in', { body: { email, password } });
  assert.equal(status, 200, `sign-in ${email}: ${JSON.stringify(data)}`);
  return data.token;
}

function eventBody(code, overrides = {}) {
  return {
    code, title: `Event ${code}`, description: `Description ${code}`,
    format: 'Workshop', capacity: 10, fee: 100,
    opening: '2027-02-05T09:00', closing: '2027-02-07T09:00',
    ...overrides,
  };
}

async function createAndPublish(token, body) {
  const created = await req('POST', '/api/organizer/events', { token, body });
  assert.equal(created.status, 201, `create ${body.code}: ${JSON.stringify(created.data)}`);
  const published = await req('POST', `/api/organizer/events/${body.code}/publish`, { token });
  assert.equal(published.status, 200, `publish ${body.code}: ${JSON.stringify(published.data)}`);
  return published.data.event;
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await createUserAccount({ name: 'Admin', email: 'admin@test.local', password: 'password123', role: 'admin' });
  tokens.admin = await signIn('admin@test.local');
  const configured = await req('PUT', '/api/admin/festival', {
    token: tokens.admin,
    body: { title: 'University Technology Festival', firstDate: '2027-02-20', clock: '2027-01-20T09:00' },
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.data));
  for (const [key, role] of [['org1', 'organizer'], ['org2', 'organizer'], ['judge', 'judge']]) {
    const created = await req('POST', '/api/admin/users', {
      token: tokens.admin,
      body: { name: key, email: `${key}@test.local`, password: 'password123', role },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    tokens[key] = await signIn(`${key}@test.local`);
  }
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test('auth, email uniqueness (case-insensitive) and role restrictions', async () => {
  const registered = await req('POST', '/api/auth/register', {
    body: { name: 'Participant', email: '  Person@Test.local ', password: 'password123', university: 'Test University', academicDivision: 'B' },
  });
  assert.equal(registered.status, 201);
  assert.equal(registered.data.user.role, 'participant');
  assert.equal(registered.data.user.email, 'person@test.local');
  tokens.participant = registered.data.token;

  const duplicate = await req('POST', '/api/auth/register', {
    body: { name: 'Other', email: 'PERSON@test.local', password: 'password123', university: 'X', academicDivision: 'A' },
  });
  assert.equal(duplicate.status, 409);

  const duplicateByAdmin = await req('POST', '/api/admin/users', {
    token: tokens.admin,
    body: { name: 'Copy', email: 'person@TEST.local', password: 'password123', role: 'organizer' },
  });
  assert.equal(duplicateByAdmin.status, 409);

  // Participants and judges have no organizer/admin privileges.
  assert.equal((await req('POST', '/api/organizer/events', { token: tokens.participant, body: eventBody('NOPE1') })).status, 403);
  assert.equal((await req('GET', '/api/organizer/dashboard', { token: tokens.judge })).status, 403);
  assert.equal((await req('GET', '/api/admin/dashboard', { token: tokens.judge })).status, 403);
  assert.equal((await req('GET', '/api/participant/dashboard', { token: tokens.judge })).status, 403);
  assert.equal((await req('GET', '/api/admin/users', { token: tokens.org1 })).status, 403);
  assert.equal((await req('GET', '/api/participant/dashboard')).status, 401);

  // Judge can view account identity.
  const me = await req('GET', '/api/auth/me', { token: tokens.judge });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role, 'judge');

  // Profile: only name and university change.
  const profile = await req('PUT', '/api/auth/profile', {
    token: tokens.participant,
    body: { name: 'Renamed', university: 'New University', email: 'changed@test.local', academicDivision: 'C' },
  });
  assert.equal(profile.status, 200);
  assert.equal(profile.data.user.name, 'Renamed');
  assert.equal(profile.data.user.university, 'New University');
  assert.equal(profile.data.user.email, 'person@test.local');
  assert.equal(profile.data.user.academicDivision, 'B');
});

test('event validation and festival change that would invalidate events', async () => {
  const bad = [
    eventBody('lower1'),
    eventBody('BAD1', { capacity: 31 }),
    eventBody('BAD2', { capacity: 0 }),
    eventBody('BAD3', { fee: 4001 }),
    eventBody('BAD4', { fee: 10.5 }),
    eventBody('BAD5', { title: '   ' }),
    eventBody('BAD6', { opening: '2027-02-10T09:00', closing: '2027-02-10T09:00' }),
    // Closing must be strictly before 00:00 on 2027-02-20.
    eventBody('BAD7', { opening: '2027-02-18T09:00', closing: '2027-02-20T00:00' }),
    eventBody('BAD8', { format: 'Seminar' }),
  ];
  for (const body of bad) {
    const result = await req('POST', '/api/organizer/events', { token: tokens.org1, body });
    assert.equal(result.status, 400, `${body.code}: ${JSON.stringify(result.data)}`);
  }

  const draft = await req('POST', '/api/organizer/events', {
    token: tokens.org1,
    body: eventBody('VAL01', { opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }),
  });
  assert.equal(draft.status, 201);
  assert.equal(draft.data.event.state, 'Draft');

  const duplicateCode = await req('POST', '/api/organizer/events', { token: tokens.org2, body: eventBody('VAL01') });
  assert.equal(duplicateCode.status, 409);

  // Moving the festival earlier would invalidate VAL01.
  const invalidChange = await req('PUT', '/api/admin/festival', {
    token: tokens.admin,
    body: { title: 'University Technology Festival', firstDate: '2027-02-17' },
  });
  assert.equal(invalidChange.status, 409);

  // Draft visibility: owner and admin only.
  assert.equal((await req('GET', '/api/events/VAL01')).status, 403);
  assert.equal((await req('GET', '/api/events/VAL01', { token: tokens.org2 })).status, 403);
  assert.equal((await req('GET', '/api/events/VAL01', { token: tokens.participant })).status, 403);
  assert.equal((await req('GET', '/api/events/VAL01', { token: tokens.org1 })).status, 200);
  assert.equal((await req('GET', '/api/events/VAL01', { token: tokens.admin })).status, 200);
  // Only the owner may edit/publish.
  assert.equal((await req('POST', '/api/organizer/events/VAL01/publish', { token: tokens.org2 })).status, 403);
});

test('catalog ordering, filters, pagination, home deadlines, state transitions', async () => {
  const catalog = [
    eventBody('CAT01', { title: 'Alpha One', fee: 300, opening: '2027-01-23T09:00', closing: '2027-01-25T09:00' }),
    eventBody('CAT02', { title: 'Beta Two', fee: 100, opening: '2027-01-26T09:00', closing: '2027-01-28T09:00' }),
    eventBody('CAT03', { title: 'Alpha Three', fee: 200, opening: '2027-01-31T10:00', closing: '2027-02-02T10:00' }),
    eventBody('CAT04', { title: 'Gamma Four', fee: 200, opening: '2027-02-01T09:00', closing: '2027-02-03T09:00' }),
    eventBody('CAT05', { title: 'Delta Five', format: 'Competition', fee: 500, opening: '2027-02-05T09:00', closing: '2027-02-07T09:00' }),
    eventBody('CAT06', { title: 'Epsilon Six', fee: 500, opening: '2027-02-06T09:00', closing: '2027-02-08T09:00' }),
    eventBody('CAT07', { title: 'Zeta Seven', fee: 50, opening: '2027-02-09T09:00', closing: '2027-02-11T09:00' }),
    eventBody('CAT08', { title: 'Eta Eight', fee: 1000, opening: '2027-01-31T09:00', closing: '2027-02-02T09:00' }),
  ];
  for (const body of catalog) await createAndPublish(tokens.org2, body);

  // First publication locks the festival dates.
  const locked = await req('PUT', '/api/admin/festival', {
    token: tokens.admin,
    body: { title: 'University Technology Festival', firstDate: '2027-02-21' },
  });
  assert.equal(locked.status, 409);
  const retitle = await req('PUT', '/api/admin/festival', {
    token: tokens.admin,
    body: { title: 'University Technology Festival', firstDate: '2027-02-20' },
  });
  assert.equal(retitle.status, 200);

  // Clock advances only to a later time; one advance crosses many boundaries.
  assert.equal((await req('POST', '/api/admin/advance-clock', { token: tokens.admin, body: { clock: '2027-01-20T09:00' } })).status, 409);
  assert.equal((await req('POST', '/api/admin/advance-clock', { token: tokens.admin, body: { clock: '2027-01-19T09:00' } })).status, 409);
  const advanced = await req('POST', '/api/admin/advance-clock', { token: tokens.admin, body: { clock: '2027-02-01T09:00' } });
  assert.equal(advanced.status, 200);

  const page1 = await req('GET', '/api/events');
  assert.equal(page1.data.total, 8);
  assert.equal(page1.data.totalPages, 2);
  assert.deepEqual(page1.data.events.map((e) => e.code), ['CAT01', 'CAT02', 'CAT05', 'CAT06', 'CAT07', 'CAT08']);
  assert.deepEqual(page1.data.events.map((e) => e.state), ['Closed', 'Closed', 'Upcoming', 'Upcoming', 'Upcoming', 'Open']);
  const page2 = await req('GET', '/api/events?page=2');
  assert.deepEqual(page2.data.events.map((e) => e.code), ['CAT03', 'CAT04']);

  const feeAsc = await req('GET', '/api/events?sort=feeAsc');
  assert.deepEqual(feeAsc.data.events.map((e) => e.code), ['CAT07', 'CAT02', 'CAT03', 'CAT04', 'CAT01', 'CAT05']);
  const closingDesc = await req('GET', '/api/events?sort=closingDesc');
  assert.deepEqual(closingDesc.data.events.map((e) => e.code), ['CAT07', 'CAT06', 'CAT05', 'CAT04', 'CAT03', 'CAT08']);

  const search = await req('GET', `/api/events?search=${encodeURIComponent(' alpha ')}`);
  assert.equal(search.data.total, 2);
  const combined = await req('GET', '/api/events?format=Competition&state=Upcoming');
  assert.deepEqual(combined.data.events.map((e) => e.code), ['CAT05']);
  const open = await req('GET', '/api/events?state=Open');
  assert.equal(open.data.total, 3);
  const none = await req('GET', '/api/events?search=no-such-title');
  assert.equal(none.data.total, 0);
  assert.deepEqual(none.data.events, []);

  const home = await req('GET', '/api/home');
  assert.equal(home.data.totalPublishedEvents, 8);
  assert.equal(home.data.festival.profileId, 'P06');
  assert.deepEqual(home.data.nextDeadlines.map((e) => e.code), ['CAT08', 'CAT03', 'CAT04']);

  const participantDash = await req('GET', '/api/participant/dashboard', { token: tokens.participant });
  assert.deepEqual(participantDash.data.openEvents.map((e) => e.code), ['CAT08', 'CAT03', 'CAT04']);
});

test('P06 constraint: third overlapping competition rejected, workshop exempt, touching allowed, unpublish frees slot', async () => {
  const comp = (code, opening, closing) => eventBody(code, { format: 'Competition', opening, closing });
  await createAndPublish(tokens.org1, comp('P06A', '2027-02-05T09:00', '2027-02-07T09:00'));
  await createAndPublish(tokens.org1, comp('P06B', '2027-02-05T09:00', '2027-02-07T09:00'));

  // Third competition overlapping both at once must be rejected and stay draft.
  const third = await req('POST', '/api/organizer/events', { token: tokens.org1, body: comp('P06C', '2027-02-06T09:00', '2027-02-08T09:00') });
  assert.equal(third.status, 201);
  const rejected = await req('POST', '/api/organizer/events/P06C/publish', { token: tokens.org1 });
  assert.equal(rejected.status, 409);
  assert.match(rejected.data.message, /P06/);
  const stillDraft = await req('GET', '/api/events/P06C', { token: tokens.org1 });
  assert.equal(stillDraft.data.event.state, 'Draft');

  // Workshops are exempt from the restriction.
  await createAndPublish(tokens.org1, eventBody('P06W', { opening: '2027-02-06T09:00', closing: '2027-02-08T09:00' }));

  // A window opening exactly when P06A closes does not overlap P06A.
  await createAndPublish(tokens.org1, comp('P06D', '2027-02-07T09:00', '2027-02-09T09:00'));

  // Unpublishing P06B immediately releases its place, so P06C can publish.
  const unpublished = await req('POST', '/api/organizer/events/P06B/unpublish', { token: tokens.org1 });
  assert.equal(unpublished.status, 200);
  const nowAllowed = await req('POST', '/api/organizer/events/P06C/publish', { token: tokens.org1 });
  assert.equal(nowAllowed.status, 200, JSON.stringify(nowAllowed.data));

  // An edit that would create three overlapping competitions is rejected
  // and the previously published record is preserved.
  const badEdit = await req('PUT', '/api/organizer/events/P06D', {
    token: tokens.org1,
    body: comp('P06D', '2027-02-06T09:00', '2027-02-08T09:00'),
  });
  assert.equal(badEdit.status, 409);
  const preserved = await req('GET', '/api/events/P06D');
  assert.equal(preserved.data.event.opening, '2027-02-07T04:00:00.000Z'); // 09:00 PKT

  // The same windows for a different organizer are unaffected.
  await createAndPublish(tokens.org2, comp('P06X', '2027-02-06T09:00', '2027-02-08T09:00'));
});

test('publish/unpublish timing and edit rules after opening', async () => {
  // Draft whose opening has passed (clock 2027-02-01) cannot be published.
  const late = await req('POST', '/api/organizer/events', {
    token: tokens.org1,
    body: eventBody('LATE1', { opening: '2027-01-30T09:00', closing: '2027-02-01T09:00' }),
  });
  assert.equal(late.status, 201);
  assert.equal((await req('POST', '/api/organizer/events/LATE1/publish', { token: tokens.org1 })).status, 409);

  // Drafts may be rescheduled, then published before the new opening.
  const rescheduled = await req('PUT', '/api/organizer/events/LATE1', {
    token: tokens.org1,
    body: eventBody('LATE1', { opening: '2027-02-14T09:00', closing: '2027-02-15T09:00' }),
  });
  assert.equal(rescheduled.status, 200);
  assert.equal((await req('POST', '/api/organizer/events/LATE1/publish', { token: tokens.org1 })).status, 200);

  // Code is immutable.
  const codeChange = await req('PUT', '/api/organizer/events/LATE1', {
    token: tokens.org1,
    body: eventBody('OTHER1', { opening: '2027-02-14T09:00', closing: '2027-02-15T09:00' }),
  });
  assert.equal(codeChange.status, 400);

  // Open published event (CAT03): unpublish rejected; only title/description editable.
  assert.equal((await req('POST', '/api/organizer/events/CAT03/unpublish', { token: tokens.org2 })).status, 409);
  const feeEdit = await req('PUT', '/api/organizer/events/CAT03', {
    token: tokens.org2,
    body: eventBody('CAT03', { title: 'Alpha Three', fee: 999, opening: '2027-01-31T10:00', closing: '2027-02-02T10:00' }),
  });
  assert.equal(feeEdit.status, 409);
  const titleEdit = await req('PUT', '/api/organizer/events/CAT03', {
    token: tokens.org2,
    body: eventBody('CAT03', { title: 'Alpha Three Updated', fee: 200, opening: '2027-01-31T10:00', closing: '2027-02-02T10:00' }),
  });
  assert.equal(titleEdit.status, 200);
  assert.equal(titleEdit.data.event.title, 'Alpha Three Updated');

  // Dashboard counts agree with states.
  const orgDash = await req('GET', '/api/organizer/dashboard', { token: tokens.org2 });
  assert.equal(orgDash.data.counts.Closed, 2);
  assert.equal(orgDash.data.counts.Open, 3);
  const adminDash = await req('GET', '/api/admin/dashboard', { token: tokens.admin });
  assert.equal(adminDash.data.accountTotals.organizer, 2);
  assert.equal(adminDash.data.accountTotals.judge, 1);
  assert.equal(adminDash.data.eventTotals.Closed, 2);
});


// --- Task 2 (P06) registration -------------------------------------------

const reg = {};
async function registerParticipant(key, division) {
  const created = await req('POST', '/api/auth/register', {
    body: {
      name: key, email: `${key}@test.local`, password: 'password123',
      university: 'Test University', academicDivision: division,
    },
  });
  assert.equal(created.status, 201, `register ${key}: ${JSON.stringify(created.data)}`);
  reg[key] = { token: created.data.token, id: created.data.user.id, email: created.data.user.email };
  return reg[key];
}
async function advanceClock(clock) {
  const result = await req('POST', '/api/admin/advance-clock', { token: tokens.admin, body: { clock } });
  assert.equal(result.status, 200, `advance ${clock}: ${JSON.stringify(result.data)}`);
}
async function enterWorkshop(key, code) {
  return req('POST', `/api/participant/events/${code}/enter`, { token: reg[key].token });
}
async function myEntries(key) {
  const result = await req('GET', '/api/participant/entries', { token: reg[key].token });
  assert.equal(result.status, 200);
  return result.data;
}
async function myNotices(key) {
  const result = await req('GET', '/api/participant/notices', { token: reg[key].token });
  assert.equal(result.status, 200);
  return result.data;
}

test('task2 workshop: confirm, waiting priority C>B>A, promotion, duplicate, simultaneous', async () => {
  await createAndPublish(tokens.org1, eventBody('WORKREG', {
    capacity: 1, opening: '2027-02-06T09:00', closing: '2027-02-08T09:00',
  }));
  await createAndPublish(tokens.org1, eventBody('SIMW', {
    capacity: 1, opening: '2027-02-06T09:00', closing: '2027-02-08T09:00',
  }));
  for (const [key, division] of [['filler', 'A'], ['diva', 'A'], ['divb', 'B'], ['divc', 'C'], ['divc2', 'C'], ['racer1', 'B'], ['racer2', 'B']]) {
    await registerParticipant(key, division);
  }
  await advanceClock('2027-02-06T09:00');

  const confirmed = await enterWorkshop('filler', 'WORKREG');
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.data.entry.status, 'confirmed');

  // Waiting submissions in A, B, C, C order at the same festival minute.
  const waitingIds = {};
  for (const key of ['diva', 'divb', 'divc', 'divc2']) {
    const result = await enterWorkshop(key, 'WORKREG');
    assert.equal(result.status, 201, key);
    assert.equal(result.data.entry.status, 'waiting');
    waitingIds[key] = result.data.entry.id;
  }
  // Duplicate submission never creates a second active entry.
  const duplicate = await enterWorkshop('divc', 'WORKREG');
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.entry.id, waitingIds.divc);
  assert.equal((await myEntries('divc')).entries.filter((e) => e.eventCode === 'WORKREG').length, 1);

  // Organizer sees ordered claims: C, C (earlier first), B, A.
  const claims = await req('GET', '/api/organizer/events/WORKREG/claims', { token: tokens.org1 });
  assert.equal(claims.status, 200);
  assert.equal(claims.data.capacity, 1);
  assert.equal(claims.data.occupancy, 1);
  assert.equal(claims.data.vacancies, 0);
  assert.equal(claims.data.queueSize, 4);
  assert.deepEqual(claims.data.waiting.map((e) => e.roster[0].name), ['divc', 'divc2', 'divb', 'diva']);
  assert.deepEqual(claims.data.waiting.map((e) => e.position), [1, 2, 3, 4]);
  // Another organizer may not inspect it.
  assert.equal((await req('GET', '/api/organizer/events/WORKREG/claims', { token: tokens.org2 })).status, 403);

  // Event details show vacancies, queue size and own status.
  const details = await req('GET', '/api/events/WORKREG', { token: reg.divb.token });
  assert.equal(details.data.event.registration.vacancies, 0);
  assert.equal(details.data.event.registration.queueSize, 4);
  assert.equal(details.data.event.registration.myStatus, 'waiting');

  // Withdrawal promotes the head of the queue, preserving ID and time.
  const withdrawn = await req('POST', `/api/participant/entries/${confirmed.data.entry.id}/withdraw`, { token: reg.filler.token });
  assert.equal(withdrawn.status, 200);
  const divcEntries = (await myEntries('divc')).entries;
  assert.equal(divcEntries[0].id, waitingIds.divc);
  assert.equal(divcEntries[0].status, 'confirmed');
  assert.ok(divcEntries[0].confirmedAt);
  assert.equal((await myEntries('divc')).allowance.remaining, 4);
  // Repeated withdrawal: no further effect, no new notice.
  const noticesBefore = (await myNotices('filler')).notices.length;
  const repeated = await req('POST', `/api/participant/entries/${confirmed.data.entry.id}/withdraw`, { token: reg.filler.token });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.repeated, true);
  assert.equal((await myNotices('filler')).notices.length, noticesBefore);
  assert.ok((await myNotices('divc')).notices.some((n) => n.action === 'promoted' && n.eventCode === 'WORKREG'));

  // Simultaneous requests for one place: one confirmed, one waiting.
  const [r1, r2] = await Promise.all([enterWorkshop('racer1', 'SIMW'), enterWorkshop('racer2', 'SIMW')]);
  assert.deepEqual([r1.data.entry.status, r2.data.entry.status].sort(), ['confirmed', 'waiting']);
});

test('task2 distributed lock: another instance holding the lock serializes entry requests', async () => {
  // SIMW is open with its one place already confirmed (previous test).
  await registerParticipant('locka', 'B');
  await registerParticipant('lockb', 'B');

  // Simulate a second server instance mid-mutation: it holds the MongoDB
  // lock directly, bypassing this process's in-process chain entirely.
  const otherInstanceToken = await acquireRegistrationLock();
  let settled = false;
  const pending = enterWorkshop('locka', 'SIMW').then((r) => { settled = true; return r; });
  await new Promise((resolve) => { setTimeout(resolve, 500); });
  assert.equal(settled, false, 'entry request must wait for the other instance');
  assert.equal((await myEntries('locka')).entries.length, 0, 'no record changed while waiting');
  await releaseRegistrationLock(otherInstanceToken);
  const completed = await pending;
  assert.equal(completed.status, 201);
  assert.equal(completed.data.entry.status, 'waiting'); // decided after the lock freed

  // A contender that cannot get the lock in time fails cleanly with 503
  // and runs nothing.
  const heldToken = await acquireRegistrationLock();
  let ran = false;
  await assert.rejects(
    withRegistrationLock(async () => { ran = true; }, { timeoutMs: 300 }),
    (err) => err.status === 503
  );
  assert.equal(ran, false);
  // Releasing with the wrong token must not free someone else's lock.
  await releaseRegistrationLock('not-the-holder');
  await assert.rejects(
    withRegistrationLock(async () => { ran = true; }, { timeoutMs: 300 }),
    (err) => err.status === 503
  );
  await releaseRegistrationLock(heldToken);

  // An expired lock (holder died mid-mutation) is taken over, not a deadlock.
  await Lock.updateOne({ key: 'registration' }, { $set: { holder: 'dead-instance', expiresAt: new Date(Date.now() - 1000) } });
  const takeover = await enterWorkshop('lockb', 'SIMW');
  assert.equal(takeover.status, 201);
  assert.equal(takeover.data.entry.status, 'waiting'); // the one place is taken
});

test('task2 allowance: limit declines with a place available, waiting allowed when full, blocked claim skipped but keeps position', async () => {
  await registerParticipant('limited', 'B');
  await registerParticipant('eligible', 'A');
  await registerParticipant('filler2', 'A');
  for (let i = 1; i <= 6; i += 1) {
    await createAndPublish(tokens.org1, eventBody(`ALLOW${i}`, {
      capacity: 10, opening: '2027-02-07T09:00', closing: '2027-02-09T09:00',
    }));
  }
  await createAndPublish(tokens.org1, eventBody('FULLW', {
    capacity: 1, opening: '2027-02-07T09:00', closing: '2027-02-08T09:00',
  }));
  await advanceClock('2027-02-07T09:00');
  for (let i = 1; i <= 5; i += 1) {
    const result = await enterWorkshop('limited', `ALLOW${i}`);
    assert.equal(result.data.entry?.status, 'confirmed', `ALLOW${i}: ${JSON.stringify(result.data)}`);
  }
  assert.equal((await myEntries('limited')).allowance.remaining, 0);
  // Sixth place is available but the limit declines the request.
  const noticesBeforeDecline = (await myNotices('limited')).notices.length;
  const declined = await enterWorkshop('limited', 'ALLOW6');
  assert.equal(declined.status, 409);
  assert.match(declined.data.message, /limit of 5/);
  assert.equal((await myEntries('limited')).entries.filter((e) => e.eventCode === 'ALLOW6').length, 0);
  // Rejected action: no notice, no record.
  assert.equal((await myNotices('limited')).notices.length, noticesBeforeDecline);
  assert.ok(!(await myNotices('limited')).notices.some((n) => n.action === 'declined'));

  // Full event: the limited participant may still join the waiting list.
  const full = await enterWorkshop('filler2', 'FULLW');
  assert.equal(full.data.entry.status, 'confirmed');
  const blockedWaiting = await enterWorkshop('limited', 'FULLW');
  assert.equal(blockedWaiting.data.entry.status, 'waiting');
  const eligibleWaiting = await enterWorkshop('eligible', 'FULLW');
  assert.equal(eligibleWaiting.data.entry.status, 'waiting');
  // Waiting consumes no allowance.
  assert.equal((await myEntries('limited')).allowance.confirmed, 5);

  // Organizer claims name the blocking member.
  const claims = await req('GET', '/api/organizer/events/FULLW/claims', { token: tokens.org1 });
  const blockedClaim = claims.data.waiting.find((e) => e.roster[0].name === 'limited');
  assert.deepEqual(blockedClaim.blockingMembers.map((m) => m.name), ['limited']);

  // Owner withdrawal needs a reason; then the eligible claim is promoted
  // ahead of the blocked one, which keeps position 1.
  const noReason = await req('POST', `/api/organizer/events/FULLW/entries/${full.data.entry.id}/withdraw`, { token: tokens.org1, body: {} });
  assert.equal(noReason.status, 400);
  const ownerWithdraw = await req('POST', `/api/organizer/events/FULLW/entries/${full.data.entry.id}/withdraw`, {
    token: tokens.org1, body: { reason: 'Room unavailable' },
  });
  assert.equal(ownerWithdraw.status, 200);
  assert.equal((await myEntries('eligible')).entries.find((e) => e.eventCode === 'FULLW').status, 'confirmed');
  const after = await req('GET', '/api/organizer/events/FULLW/claims', { token: tokens.org1 });
  assert.equal(after.data.waiting[0].roster[0].name, 'limited');
  assert.equal(after.data.waiting[0].position, 1);
  assert.ok((await myNotices('filler2')).notices.some(
    (n) => n.action === 'withdrawn' && n.message.includes('Room unavailable')
  ));
});

test('task2 teams: form, invite, accept/decline/revoke, lock, submit, transfer and leave', async () => {
  await createAndPublish(tokens.org1, eventBody('TEAM1', {
    format: 'Competition', capacity: 1, opening: '2027-02-09T09:00', closing: '2027-02-11T09:00',
  }));
  await createAndPublish(tokens.org2, eventBody('TEAM2', {
    format: 'Competition', capacity: 10, opening: '2027-02-09T09:00', closing: '2027-02-11T09:00',
  }));
  await createAndPublish(tokens.org1, eventBody('TEAM3', {
    format: 'Competition', capacity: 10, opening: '2027-02-09T09:00', closing: '2027-02-11T09:00',
  }));
  for (const key of ['cap', 'm1', 'm2', 'm3', 'm4', 'm5', 'cap2', 'n1', 'n2', 'n3', 'wcap', 'w1', 'w2', 'invitee']) {
    await registerParticipant(key, 'B');
  }
  // Closing WORKREG/FULLW (2027-02-08) expires their waiting entries.
  await advanceClock('2027-02-09T09:00');
  assert.equal((await myEntries('diva')).entries.find((e) => e.eventCode === 'WORKREG').status, 'expired');
  assert.ok((await myNotices('diva')).notices.some((n) => n.action === 'waiting-expired'));
  // Confirmed entry in a closed event still counts toward allowance.
  assert.equal((await myEntries('divc')).allowance.confirmed, 1);

  const formed = await req('POST', '/api/participant/teams', {
    token: reg.cap.token, body: { eventCode: 'TEAM1', name: 'Alpha Team' },
  });
  assert.equal(formed.status, 201, JSON.stringify(formed.data));
  const teamId = formed.data.team.id;
  assert.equal(formed.data.team.competitionCode, 'TEAM1');
  assert.equal(formed.data.team.captain.name, 'cap');

  async function invite(team, key, token = reg.cap.token) {
    return req('POST', `/api/participant/teams/${team}/invitations`, {
      token, body: { email: reg[key].email },
    });
  }
  const inv1 = await invite(teamId, 'm1');
  assert.equal(inv1.status, 201);
  assert.equal((await invite(teamId, 'm1')).status, 409); // duplicate outstanding
  assert.equal((await invite(teamId, 'm2', reg.m1.token)).status, 403); // not captain
  const inv2 = await invite(teamId, 'm2');
  const inv3 = await invite(teamId, 'm3');
  const inv4 = await invite(teamId, 'm4');
  const inv5 = await invite(teamId, 'm5');
  assert.ok((await myNotices('m1')).notices.some((n) => n.action === 'invitation'));

  // Only the recipient may accept or decline.
  assert.equal((await req('POST', `/api/participant/invitations/${inv1.data.invitation.id}/accept`, { token: reg.m2.token })).status, 403);
  for (const inv of [inv1, inv2, inv4]) {
    const key = inv === inv1 ? 'm1' : inv === inv2 ? 'm2' : 'm4';
    assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
  }
  assert.equal((await req('POST', `/api/participant/invitations/${inv3.data.invitation.id}/decline`, { token: reg.m3.token })).status, 200);
  assert.ok((await myNotices('cap')).notices.some((n) => n.action === 'invitation-accepted'));
  assert.ok((await myNotices('cap')).notices.some((n) => n.action === 'invitation-declined'));

  // One team per participant per competition; another competition is fine.
  assert.equal((await req('POST', '/api/participant/teams', {
    token: reg.m1.token, body: { eventCode: 'TEAM1', name: 'Second' },
  })).status, 409);
  const otherComp = await req('POST', '/api/participant/teams', {
    token: reg.m1.token, body: { eventCode: 'TEAM2', name: 'M1 Team' },
  });
  assert.equal(otherComp.status, 201);

  // Only the captain submits; submission locks roster and expires invites.
  assert.equal((await req('POST', `/api/participant/teams/${teamId}/enter`, { token: reg.m1.token })).status, 403);
  const submitted = await req('POST', `/api/participant/teams/${teamId}/enter`, { token: reg.cap.token });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  assert.equal(submitted.data.entry.status, 'confirmed');
  assert.equal(submitted.data.entry.roster.length, 4);
  const teams = await req('GET', '/api/participant/teams', { token: reg.cap.token });
  const alpha = teams.data.teams.find((t) => t.id === teamId);
  assert.equal(alpha.locked, true);
  assert.equal(alpha.registrationStatus, 'confirmed');
  assert.equal(alpha.outstandingInvitations.length, 0);
  const m5Invitations = await req('GET', '/api/participant/invitations', { token: reg.m5.token });
  assert.equal(m5Invitations.data.received[0].status, 'expired');
  const capInvitations = await req('GET', '/api/participant/invitations', { token: reg.cap.token });
  assert.ok(capInvitations.data.sent.length >= 5);
  assert.equal((await req('POST', `/api/participant/teams/${teamId}/leave`, { token: reg.m1.token })).status, 409);
  // Team confirmation counts toward every member.
  assert.equal((await myEntries('m4')).allowance.confirmed, 1);

  // Second team in the full competition waits, locked.
  const wFormed = await req('POST', '/api/participant/teams', {
    token: reg.wcap.token, body: { eventCode: 'TEAM1', name: 'Waiting Team' },
  });
  const wTeamId = wFormed.data.team.id;
  for (const key of ['w1', 'w2']) {
    const inv = await req('POST', `/api/participant/teams/${wTeamId}/invitations`, {
      token: reg.wcap.token, body: { email: reg[key].email },
    });
    assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
  }
  const wSubmitted = await req('POST', `/api/participant/teams/${wTeamId}/enter`, { token: reg.wcap.token });
  assert.equal(wSubmitted.data.entry.status, 'waiting');

  // Transfer and leave in TEAM2; revoke an invitation.
  const cap2Team = await req('POST', '/api/participant/teams', {
    token: reg.cap2.token, body: { eventCode: 'TEAM2', name: 'Beta Team' },
  });
  const betaId = cap2Team.data.team.id;
  for (const key of ['n1', 'n2']) {
    const inv = await req('POST', `/api/participant/teams/${betaId}/invitations`, {
      token: reg.cap2.token, body: { email: reg[key].email },
    });
    assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
  }
  const revokeInv = await req('POST', `/api/participant/teams/${betaId}/invitations`, {
    token: reg.cap2.token, body: { email: reg.invitee.email },
  });
  assert.equal((await req('POST', `/api/participant/invitations/${revokeInv.data.invitation.id}/revoke`, { token: reg.cap2.token })).status, 200);
  assert.ok((await myNotices('invitee')).notices.some((n) => n.action === 'invitation-revoked'));
  assert.equal((await req('POST', `/api/participant/teams/${betaId}/leave`, { token: reg.cap2.token })).status, 409);
  assert.equal((await req('POST', `/api/participant/teams/${betaId}/transfer`, {
    token: reg.cap2.token, body: { memberId: reg.n1.id },
  })).status, 200);
  assert.equal((await req('POST', `/api/participant/teams/${betaId}/leave`, { token: reg.cap2.token })).status, 200);

  // Outstanding invitation that will expire at closing (TEAM3).
  const team3 = await req('POST', '/api/participant/teams', {
    token: reg.cap.token, body: { eventCode: 'TEAM3', name: 'Gamma Team' },
  });
  assert.equal(team3.status, 201);
  const pending = await req('POST', `/api/participant/teams/${team3.data.team.id}/invitations`, {
    token: reg.cap.token, body: { email: reg.invitee.email },
  });
  assert.equal(pending.status, 201);

  // Notices: mark read persists and unread count drops; others cannot.
  const notices = await myNotices('cap');
  assert.ok(notices.unreadCount > 0);
  const first = notices.notices.find((n) => !n.read);
  assert.equal((await req('POST', `/api/participant/notices/${first.id}/read`, { token: reg.m1.token })).status, 403);
  const marked = await req('POST', `/api/participant/notices/${first.id}/read`, { token: reg.cap.token });
  assert.equal(marked.data.unreadCount, notices.unreadCount - 1);
  assert.equal((await myNotices('cap')).notices.find((n) => n.id === first.id).read, true);

  // Clock advance across the 2027-02-11 closings.
  await advanceClock('2027-02-11T09:00');
  const wEntries = (await myEntries('wcap')).entries;
  assert.equal(wEntries.find((e) => e.eventCode === 'TEAM1').status, 'expired');
  assert.ok((await myNotices('wcap')).notices.some((n) => n.action === 'waiting-expired'));
  const wTeams = await req('GET', '/api/participant/teams', { token: reg.wcap.token });
  assert.equal(wTeams.data.teams.find((t) => t.id === wTeamId).locked, false);
  // Confirmations stand after closing.
  assert.equal((await myEntries('cap')).entries.find((e) => e.eventCode === 'TEAM1').status, 'confirmed');
  const inviteeInvitations = await req('GET', '/api/participant/invitations', { token: reg.invitee.token });
  assert.ok(inviteeInvitations.data.received.some((inv) => inv.eventCode === 'TEAM3' && inv.status === 'expired'));
});


test('task2 joining expires other invitations; team entry declined at member limit', async () => {
  await createAndPublish(tokens.org2, eventBody('TEAM4', {
    format: 'Competition', capacity: 10, opening: '2027-02-12T09:00', closing: '2027-02-14T09:00',
  }));
  await advanceClock('2027-02-12T09:00');
  for (const key of ['capA', 'capB', 'joiner', 'x1', 'x2']) await registerParticipant(key, 'C');
  const teamA = await req('POST', '/api/participant/teams', {
    token: reg.capA.token, body: { eventCode: 'TEAM4', name: 'Team A' },
  });
  const teamB = await req('POST', '/api/participant/teams', {
    token: reg.capB.token, body: { eventCode: 'TEAM4', name: 'Team B' },
  });
  const invA = await req('POST', `/api/participant/teams/${teamA.data.team.id}/invitations`, {
    token: reg.capA.token, body: { email: reg.joiner.email },
  });
  const invB = await req('POST', `/api/participant/teams/${teamB.data.team.id}/invitations`, {
    token: reg.capB.token, body: { email: reg.joiner.email },
  });
  assert.equal((await req('POST', `/api/participant/invitations/${invA.data.invitation.id}/accept`, { token: reg.joiner.token })).status, 200);
  const joinerInvitations = await req('GET', '/api/participant/invitations', { token: reg.joiner.token });
  assert.equal(joinerInvitations.data.received.find((inv) => inv.id === invB.data.invitation.id).status, 'expired');

  // 'limited' already holds 5 confirmed entries: a team entry with a
  // place available is declined and the team stays unlocked.
  const limitedTeam = await req('POST', '/api/participant/teams', {
    token: reg.limited.token, body: { eventCode: 'TEAM4', name: 'Limited Team' },
  });
  assert.equal(limitedTeam.status, 201, JSON.stringify(limitedTeam.data));
  for (const key of ['x1', 'x2']) {
    const inv = await req('POST', `/api/participant/teams/${limitedTeam.data.team.id}/invitations`, {
      token: reg.limited.token, body: { email: reg[key].email },
    });
    assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
  }
  const declined = await req('POST', `/api/participant/teams/${limitedTeam.data.team.id}/enter`, { token: reg.limited.token });
  assert.equal(declined.status, 409);
  assert.match(declined.data.message, /limit of 5/);
  const teams = await req('GET', '/api/participant/teams', { token: reg.limited.token });
  assert.equal(teams.data.teams.find((team) => team.id === limitedTeam.data.team.id).locked, false);
});


test('task2 settlement across events follows ascending event code; fresh entry gets new ID', async () => {
  for (const code of ['SETA', 'SETB']) {
    await createAndPublish(tokens.org1, eventBody(code, {
      capacity: 1, opening: '2027-02-13T09:00', closing: '2027-02-15T09:00',
    }));
  }
  for (let i = 1; i <= 5; i += 1) {
    await createAndPublish(tokens.org1, eventBody(`SETP${i}`, {
      capacity: 10, opening: '2027-02-13T09:00', closing: '2027-02-15T09:00',
    }));
  }
  await createAndPublish(tokens.org1, eventBody('FREW', {
    capacity: 10, opening: '2027-02-13T09:00', closing: '2027-02-15T09:00',
  }));
  for (const key of ['settleP', 'fillA', 'fillB', 'freshP']) await registerParticipant(key, 'B');
  await advanceClock('2027-02-13T09:00');

  const ownEntries = [];
  for (let i = 1; i <= 5; i += 1) {
    const result = await enterWorkshop('settleP', `SETP${i}`);
    assert.equal(result.data.entry.status, 'confirmed');
    ownEntries.push(result.data.entry.id);
  }
  const fillA = await enterWorkshop('fillA', 'SETA');
  const fillB = await enterWorkshop('fillB', 'SETB');
  assert.equal((await enterWorkshop('settleP', 'SETB')).data.entry.status, 'waiting');
  assert.equal((await enterWorkshop('settleP', 'SETA')).data.entry.status, 'waiting');
  // Vacancies appear in both, but settleP is blocked at the limit.
  await req('POST', `/api/participant/entries/${fillB.data.entry.id}/withdraw`, { token: reg.fillB.token });
  await req('POST', `/api/participant/entries/${fillA.data.entry.id}/withdraw`, { token: reg.fillA.token });
  let entries = (await myEntries('settleP')).entries;
  assert.equal(entries.find((e) => e.eventCode === 'SETA').status, 'waiting');
  assert.equal(entries.find((e) => e.eventCode === 'SETB').status, 'waiting');
  // Releasing one allowance settles SETA before SETB (code ascending),
  // so SETA promotes and SETB stays waiting at the limit again.
  await req('POST', `/api/participant/entries/${ownEntries[0]}/withdraw`, { token: reg.settleP.token });
  entries = (await myEntries('settleP')).entries;
  assert.equal(entries.find((e) => e.eventCode === 'SETA').status, 'confirmed');
  assert.equal(entries.find((e) => e.eventCode === 'SETB').status, 'waiting');
  assert.equal((await myEntries('settleP')).allowance.confirmed, 5);

  // Fresh entry after withdrawal: new ID, no former priority.
  const first = await enterWorkshop('freshP', 'FREW');
  assert.equal(first.data.entry.status, 'confirmed');
  await req('POST', `/api/participant/entries/${first.data.entry.id}/withdraw`, { token: reg.freshP.token });
  const second = await enterWorkshop('freshP', 'FREW');
  assert.equal(second.status, 201);
  assert.notEqual(second.data.entry.id, first.data.entry.id);
  assert.equal(second.data.entry.status, 'confirmed');
});

test('task2 waiting withdrawal unlocks team; exact notice counts; empty division is a clean 409', async () => {
  await createAndPublish(tokens.org1, eventBody('WUNLOCK', {
    format: 'Competition', capacity: 1, opening: '2027-02-14T09:00', closing: '2027-02-16T09:00',
  }));
  await createAndPublish(tokens.org1, eventBody('NOTICEW', {
    capacity: 1, opening: '2027-02-14T09:00', closing: '2027-02-16T09:00',
  }));
  for (const key of ['ucap1', 'ua1', 'ua2', 'ucap2', 'ub1', 'ub2', 'nfill', 'nwait', 'nodiv']) {
    await registerParticipant(key, 'A');
  }
  await advanceClock('2027-02-14T09:00');

  async function makeTeam(capKey, memberKeys) {
    const formed = await req('POST', '/api/participant/teams', {
      token: reg[capKey].token, body: { eventCode: 'WUNLOCK', name: `Team ${capKey}` },
    });
    assert.equal(formed.status, 201, JSON.stringify(formed.data));
    for (const key of memberKeys) {
      const inv = await req('POST', `/api/participant/teams/${formed.data.team.id}/invitations`, {
        token: reg[capKey].token, body: { email: reg[key].email },
      });
      assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
    }
    return formed.data.team.id;
  }
  const team1 = await makeTeam('ucap1', ['ua1', 'ua2']);
  const team2 = await makeTeam('ucap2', ['ub1', 'ub2']);
  assert.equal((await req('POST', `/api/participant/teams/${team1}/enter`, { token: reg.ucap1.token })).data.entry.status, 'confirmed');
  const waiting = await req('POST', `/api/participant/teams/${team2}/enter`, { token: reg.ucap2.token });
  assert.equal(waiting.data.entry.status, 'waiting');
  let teams = await req('GET', '/api/participant/teams', { token: reg.ucap2.token });
  assert.equal(teams.data.teams.find((team) => team.id === team2).locked, true);
  // Withdrawing the waiting entry unlocks the team, releases no place.
  await req('POST', `/api/participant/entries/${waiting.data.entry.id}/withdraw`, { token: reg.ucap2.token });
  teams = await req('GET', '/api/participant/teams', { token: reg.ucap2.token });
  assert.equal(teams.data.teams.find((team) => team.id === team2).locked, false);
  const claims = await req('GET', '/api/organizer/events/WUNLOCK/claims', { token: tokens.org1 });
  assert.equal(claims.data.occupancy, 1);

  // Exact notice counts for a confirm + promote flow.
  const fill = await enterWorkshop('nfill', 'NOTICEW');
  assert.equal(fill.data.entry.status, 'confirmed');
  assert.equal((await myNotices('nfill')).notices.length, 1);
  const wait = await enterWorkshop('nwait', 'NOTICEW');
  assert.equal(wait.data.entry.status, 'waiting');
  assert.equal((await myNotices('nwait')).notices.length, 1);
  await req('POST', `/api/participant/entries/${fill.data.entry.id}/withdraw`, { token: reg.nfill.token });
  assert.equal((await myNotices('nfill')).notices.length, 2);
  const waitNotices = (await myNotices('nwait')).notices;
  assert.equal(waitNotices.length, 2);
  assert.deepEqual(waitNotices.map((n) => n.action).sort(), ['promoted', 'waiting']);

  // Participant with no division: clean 409 with reason, never a 500.
  await User.updateOne({ email: reg.nodiv.email }, { academicDivision: '' });
  const noDivision = await enterWorkshop('nodiv', 'NOTICEW');
  assert.equal(noDivision.status, 409);
  assert.match(noDivision.data.message, /academic division/);
  const noDivisionTeam = await req('POST', '/api/participant/teams', {
    token: reg.nodiv.token, body: { eventCode: 'WUNLOCK', name: 'No Division' },
  });
  assert.equal(noDivisionTeam.status, 409);
});


// --- Task 3 (P06) program, payments, attendance, judging -------------------

async function makeJudge(key) {
  const created = await req('POST', '/api/admin/users', {
    token: tokens.admin,
    body: { name: key, email: `${key}@test.local`, password: 'password123', role: 'judge' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  tokens[key] = await signIn(`${key}@test.local`);
  return created.data.user.id;
}
async function statementOf(key, entryId) {
  const result = await req('GET', `/api/participant/entries/${entryId}/statement`, { token: reg[key].token });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.statement;
}
async function payAndVerify(key, entryId, reference) {
  const statement = await statementOf(key, entryId);
  const paid = await req('POST', `/api/participant/entries/${entryId}/payments`, {
    token: reg[key].token, body: { reference, amount: statement.invoice.balance },
  });
  assert.equal(paid.status, 201, JSON.stringify(paid.data));
  const verified = await req('POST', `/api/admin/payments/${paid.data.payment.id}/verify`, { token: tokens.admin });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  return paid.data.payment;
}

test('task3 venues, allocation conflicts, version, simultaneous reservation', async () => {
  for (const [code, seats] of [['V1', 10], ['V2', 100], ['V3', 100]]) {
    const venue = await req('POST', '/api/admin/venues', { token: tokens.admin, body: { code, name: `Venue ${code}`, seats } });
    assert.equal(venue.status, 201, JSON.stringify(venue.data));
  }
  const dupVenue = await req('POST', '/api/admin/venues', { token: tokens.admin, body: { code: 'v1', name: 'Copy', seats: 5 } });
  assert.equal(dupVenue.status, 409);
  await createAndPublish(tokens.org1, eventBody('ALLOC1', { format: 'Competition', capacity: 2, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  await createAndPublish(tokens.org1, eventBody('ALLOC2', { capacity: 11, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  await createAndPublish(tokens.org2, eventBody('ALLOC3', { capacity: 5, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  // Competition needs 5*2=10 seats: fits V1 exactly.
  const alloc = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
    token: tokens.org1, body: { venueCode: 'V1', day: '2027-02-20', start: '09:00', end: '10:00', expectedVersion: 0 },
  });
  assert.equal(alloc.status, 200, JSON.stringify(alloc.data));
  assert.equal(alloc.data.allocation.version, 1);
  // Workshop needs 11 seats > V1.
  const seatFail = await req('PUT', '/api/organizer/events/ALLOC2/allocation', {
    token: tokens.org1, body: { venueCode: 'V1', day: '2027-02-20', start: '10:00', end: '11:00' },
  });
  assert.equal(seatFail.status, 409);
  // Venue overlap rejected with affected record identified; back-to-back ok.
  const overlap = await req('PUT', '/api/organizer/events/ALLOC3/allocation', {
    token: tokens.org2, body: { venueCode: 'V1', day: '2027-02-20', start: '09:30', end: '10:30' },
  });
  assert.equal(overlap.status, 409);
  assert.match(JSON.stringify(overlap.data.conflicts), /ALLOC1/);
  const backToBack = await req('PUT', '/api/organizer/events/ALLOC3/allocation', {
    token: tokens.org2, body: { venueCode: 'V1', day: '2027-02-20', start: '10:00', end: '11:00' },
  });
  assert.equal(backToBack.status, 200, JSON.stringify(backToBack.data));
  // Obsolete version rejected, current allocation retrievable.
  const obsolete = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
    token: tokens.org1, body: { venueCode: 'V2', day: '2027-02-20', start: '09:00', end: '10:00', expectedVersion: 0 },
  });
  assert.equal(obsolete.status, 409);
  assert.equal(obsolete.data.allocation.version, 1);
  const current = await req('GET', '/api/organizer/events/ALLOC1/allocation', { token: tokens.org1 });
  assert.equal(current.data.allocation.venueCode, 'V1');
  // Seat reduction below existing allocation need rejected.
  const shrink = await req('PUT', '/api/admin/venues/V1', { token: tokens.admin, body: { name: 'Venue V1', seats: 9 } });
  assert.equal(shrink.status, 409);
  // Simultaneous incompatible reservations: only one succeeds.
  await createAndPublish(tokens.org1, eventBody('ALLOC4', { capacity: 5, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  await createAndPublish(tokens.org2, eventBody('ALLOC5', { capacity: 5, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  const [r1, r2] = await Promise.all([
    req('PUT', '/api/organizer/events/ALLOC4/allocation', { token: tokens.org1, body: { venueCode: 'V3', day: '2027-02-21', start: '09:00', end: '10:00' } }),
    req('PUT', '/api/organizer/events/ALLOC5/allocation', { token: tokens.org2, body: { venueCode: 'V3', day: '2027-02-21', start: '09:00', end: '10:00' } }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  // Program browse by day/venue + unscheduled.
  const program = await req('GET', '/api/program?day=2027-02-20&venue=V1');
  assert.equal(program.status, 200);
  assert.ok(JSON.stringify(program.data).includes('ALLOC1'));
  const detail = await req('GET', '/api/events/ALLOC2');
  assert.equal(detail.data.event.unscheduled, true);
  assert.equal(detail.data.event.remainingPlaces, 11);
});

test('task3 invoice discount midpoint, payment lifecycle, refunds, schedule conflict', async () => {
  await createAndPublish(tokens.org1, eventBody('SCH1', { capacity: 1, fee: 0, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  await createAndPublish(tokens.org1, eventBody('SCH2', { capacity: 1, fee: 0, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  await createAndPublish(tokens.org1, eventBody('DISC1', { capacity: 2, fee: 999, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  await createAndPublish(tokens.org1, eventBody('FREE1', { capacity: 1, fee: 0, opening: '2027-02-15T09:00', closing: '2027-02-17T09:00' }));
  for (const key of ['disc1', 'disc2', 'free1', 'sched1']) await registerParticipant(key, 'B');
  await advanceClock('2027-02-15T09:00');
  // Advance to opening; midpoint is 2027-02-16T09:00: discount applies.
  const early = await enterWorkshop('disc1', 'DISC1');
  assert.equal(early.data.entry.status, 'confirmed');
  let statement = await statementOf('disc1', early.data.entry.id);
  assert.equal(statement.invoice.originalFee, 999);
  assert.equal(statement.invoice.charge, 849); // round(999*0.85)=849
  assert.equal(statement.invoice.discount, 150);
  const free = await enterWorkshop('free1', 'FREE1');
  statement = await statementOf('free1', free.data.entry.id);
  assert.equal(statement.invoice.charge, 0);
  assert.equal(statement.invoice.status, 'settled');
  // Payment lifecycle: full balance, one pending, reference unique forever.
  const pay1 = await req('POST', `/api/participant/entries/${early.data.entry.id}/payments`, {
    token: reg.disc1.token, body: { reference: 'REF-1', amount: 849 },
  });
  assert.equal(pay1.status, 201, JSON.stringify(pay1.data));
  const secondPending = await req('POST', `/api/participant/entries/${early.data.entry.id}/payments`, {
    token: reg.disc1.token, body: { reference: 'REF-2', amount: 849 },
  });
  assert.equal(secondPending.status, 409);
  const rejected = await req('POST', `/api/admin/payments/${pay1.data.payment.id}/reject`, {
    token: tokens.admin, body: { reason: 'Unreadable reference' },
  });
  assert.equal(rejected.status, 200);
  const reuse = await req('POST', `/api/participant/entries/${early.data.entry.id}/payments`, {
    token: reg.disc1.token, body: { reference: ' ref-1 ', amount: 849 },
  });
  assert.equal(reuse.status, 409);
  const pay2 = await req('POST', `/api/participant/entries/${early.data.entry.id}/payments`, {
    token: reg.disc1.token, body: { reference: 'REF-3', amount: 849 },
  });
  assert.equal(pay2.status, 201);
  assert.equal((await req('POST', `/api/admin/payments/${pay2.data.payment.id}/verify`, { token: tokens.admin })).status, 200);
  // Repeat verify: no repeated effect.
  assert.equal((await req('POST', `/api/admin/payments/${pay2.data.payment.id}/verify`, { token: tokens.admin })).status, 200);
  statement = await statementOf('disc1', early.data.entry.id);
  assert.equal(statement.invoice.verifiedAmount, 849);
  assert.equal(statement.invoice.status, 'settled');
  const settledPay = await req('POST', `/api/participant/entries/${early.data.entry.id}/payments`, {
    token: reg.disc1.token, body: { reference: 'REF-4', amount: 849 },
  });
  assert.equal(settledPay.status, 409);
  // Voluntary withdrawal: 80% of 849 = 679.2 -> 679.
  await req('POST', `/api/participant/entries/${early.data.entry.id}/withdraw`, { token: reg.disc1.token });
  statement = await statementOf('disc1', early.data.entry.id);
  assert.equal(statement.invoice.refundEntitlement, 679);
  assert.equal(statement.invoice.refundDue, 679);
  // Installments capped, transaction ID unique, identical retry idempotent.
  const over = await req('POST', `/api/admin/entries/${early.data.entry.id}/refunds`, {
    token: tokens.admin, body: { transactionId: 'TXN-1', amount: 680 },
  });
  assert.equal(over.status, 409);
  const inst = await req('POST', `/api/admin/entries/${early.data.entry.id}/refunds`, {
    token: tokens.admin, body: { transactionId: 'TXN-1', amount: 679 },
  });
  assert.equal(inst.status, 201, JSON.stringify(inst.data));
  const retry = await req('POST', `/api/admin/entries/${early.data.entry.id}/refunds`, {
    token: tokens.admin, body: { transactionId: 'TXN-1', amount: 679 },
  });
  assert.ok([200, 201].includes(retry.status));
  statement = await statementOf('disc1', early.data.entry.id);
  assert.equal(statement.invoice.refundedAmount, 679);
  assert.equal(statement.invoice.refundDue, 0);
  // Exactly at midpoint: no discount (strictly before required).
  await advanceClock('2027-02-16T09:00');
  const atMid = await enterWorkshop('disc2', 'DISC1');
  assert.equal(atMid.data.entry.status, 'confirmed');
  statement = await statementOf('disc2', atMid.data.entry.id);
  assert.equal(statement.invoice.charge, 999);
  assert.equal(statement.invoice.discount, 0);
  // Schedule conflict prevents confirmation, not queue join; move settles.
  await req('PUT', '/api/organizer/events/SCH1/allocation', { token: tokens.org1, body: { venueCode: 'V2', day: '2027-02-20', start: '09:00', end: '10:00' } });
  await req('PUT', '/api/organizer/events/SCH2/allocation', { token: tokens.org1, body: { venueCode: 'V3', day: '2027-02-20', start: '09:30', end: '10:30' } });
  assert.equal((await enterWorkshop('sched1', 'SCH1')).data.entry.status, 'confirmed');
  const conflicted = await enterWorkshop('sched1', 'SCH2');
  assert.equal(conflicted.data.entry.status, 'waiting');
  const sch2Alloc = await req('GET', '/api/organizer/events/SCH2/allocation', { token: tokens.org1 });
  const moved = await req('PUT', '/api/organizer/events/SCH2/allocation', {
    token: tokens.org1,
    body: { venueCode: 'V3', day: '2027-02-20', start: '11:00', end: '12:00', expectedVersion: sch2Alloc.data.allocation.version },
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  const entries = await myEntries('sched1');
  assert.equal(entries.entries.find((e) => e.eventCode === 'SCH2').status, 'confirmed');
});

test('task3 cancellation full refund, attendance, qualification, scores, appeal, audit', async () => {
  // Cancellation: verified payment fully refundable incl. withdrawn entry.
  await createAndPublish(tokens.org1, eventBody('COMPX', { format: 'Competition', capacity: 2, fee: 100, opening: '2027-02-17T09:00', closing: '2027-02-19T09:00' }));
  await createAndPublish(tokens.org2, eventBody('CANC1', { capacity: 2, fee: 100, opening: '2027-02-17T09:00', closing: '2027-02-19T09:00' }));
  await registerParticipant('canc1', 'A');
  await advanceClock('2027-02-17T09:00');
  const cancEntry = await enterWorkshop('canc1', 'CANC1');
  await payAndVerify('canc1', cancEntry.data.entry.id, 'CANC-REF-1');
  await req('POST', `/api/participant/entries/${cancEntry.data.entry.id}/withdraw`, { token: reg.canc1.token });
  let statement = await statementOf('canc1', cancEntry.data.entry.id);
  assert.equal(statement.invoice.refundEntitlement, 68); // 80% of 85
  const cancelled = await req('POST', '/api/admin/events/CANC1/cancel', { token: tokens.admin, body: { reason: 'Venue unavailable' } });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  statement = await statementOf('canc1', cancEntry.data.entry.id);
  assert.equal(statement.invoice.refundEntitlement, 85); // full verified replaces 80%
  const cancellations = await req('GET', '/api/cancellations');
  assert.match(JSON.stringify(cancellations.data), /CANC1/);
  assert.equal((await req('POST', '/api/organizer/events/CANC1/publish', { token: tokens.org2 })).status, 409);

  // Competition with two teams, judges, attendance, scores, appeal.
  const judgeIds = [await makeJudge('judgeA'), await makeJudge('judgeB'), await makeJudge('judgeC')];
  const alloc = await req('PUT', '/api/organizer/events/COMPX/allocation', {
    token: tokens.org1, body: { venueCode: 'V2', day: '2027-02-20', start: '12:00', end: '14:00' },
  });
  assert.equal(alloc.status, 200, JSON.stringify(alloc.data));
  const judges = await req('PUT', '/api/organizer/events/COMPX/judges', { token: tokens.org1, body: { judgeIds } });
  assert.equal(judges.status, 200, JSON.stringify(judges.data));
  for (const key of ['xcap1', 'xa1', 'xa2', 'xcap2', 'xb1', 'xb2']) await registerParticipant(key, 'C');
  async function makeTeamX(capKey, memberKeys, name) {
    const formed = await req('POST', '/api/participant/teams', {
      token: reg[capKey].token, body: { eventCode: 'COMPX', name },
    });
    assert.equal(formed.status, 201, JSON.stringify(formed.data));
    for (const key of memberKeys) {
      const inv = await req('POST', `/api/participant/teams/${formed.data.team.id}/invitations`, {
        token: reg[capKey].token, body: { email: reg[key].email },
      });
      assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
    }
    const entered = await req('POST', `/api/participant/teams/${formed.data.team.id}/enter`, { token: reg[capKey].token });
    assert.equal(entered.data.entry.status, 'confirmed', JSON.stringify(entered.data));
    return entered.data.entry;
  }
  const entry1 = await makeTeamX('xcap1', ['xa1', 'xa2'], 'Alpha');
  const entry2 = await makeTeamX('xcap2', ['xb1', 'xb2'], 'Beta');
  await payAndVerify('xcap1', entry1.id, 'COMPX-REF-1');
  await payAndVerify('xcap2', entry2.id, 'COMPX-REF-2');
  await advanceClock('2027-02-19T09:00'); // registration closes
  const opened = await req('POST', '/api/organizer/events/COMPX/attendance/open', { token: tokens.org1 });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  const decisions = [
    ...entry1.roster.map((m) => ({ entryId: entry1.id, userId: m.id, present: true })),
    ...entry2.roster.map((m) => ({ entryId: entry2.id, userId: m.id, present: m.id !== entry2.captain.id })),
  ];
  const marked = await req('PUT', '/api/organizer/events/COMPX/attendance', { token: tokens.org1, body: { decisions } });
  assert.equal(marked.status, 200, JSON.stringify(marked.data));
  assert.equal((await req('POST', '/api/organizer/events/COMPX/attendance/finalize', { token: tokens.org1 })).status, 200);
  // Final attendance immutable.
  assert.equal((await req('PUT', '/api/organizer/events/COMPX/attendance', { token: tokens.org1, body: { decisions } })).status, 409);
  // Beta excluded: captain absent. Judges score Alpha only.
  for (const judgeKey of ['judgeA', 'judgeB', 'judgeC']) {
    const draft = await req('PUT', '/api/judge/competitions/COMPX/draft', {
      token: tokens[judgeKey], body: { entryId: entry1.id, design: 80 },
    });
    assert.equal(draft.status, 200, JSON.stringify(draft.data));
    const scored = await req('POST', '/api/judge/competitions/COMPX/evaluations', {
      token: tokens[judgeKey], body: { entryId: entry1.id, design: 80, execution: 90, impact: 100 },
    });
    assert.equal(scored.status, 200, JSON.stringify(scored.data));
    const excludedScore = await req('POST', '/api/judge/competitions/COMPX/evaluations', {
      token: tokens[judgeKey], body: { entryId: entry2.id, design: 50, execution: 50, impact: 50 },
    });
    assert.equal(excludedScore.status, 409);
  }
  const published = await req('POST', '/api/organizer/events/COMPX/publish-results', { token: tokens.org1 });
  assert.equal(published.status, 200, JSON.stringify(published.data));
  const results = await req('GET', '/api/results/COMPX');
  assert.equal(results.data.ranking.rows.length, 1);
  assert.equal(results.data.ranking.rows[0].rank, 1);
  assert.equal(Number(results.data.ranking.rows[0].displayTotal).toFixed(2), '92.50'); // .2*80+.35*90+.45*100
  // Appeal within 24 festival hours; acceptance publishes new version.
  const appeal = await req('POST', '/api/participant/appeals', {
    token: reg.xcap1.token, body: { entryId: entry1.id, criterion: 'design', grounds: 'Design was under-scored' },
  });
  assert.equal(appeal.status, 201, JSON.stringify(appeal.data));
  const ruled = await req('POST', `/api/admin/appeals/${appeal.data.appeal.id}/rule`, {
    token: tokens.admin,
    body: { decision: 'accepted', reason: 'Grounds upheld', certifiedScore: 90, currentVersionReviewed: 1 },
  });
  assert.equal(ruled.status, 200, JSON.stringify(ruled.data));
  const v2 = await req('GET', '/api/results/COMPX?version=2');
  assert.equal(Number(v2.data.ranking.rows[0].displayTotal).toFixed(2), '94.50');
  const v1 = await req('GET', '/api/results/COMPX?version=1');
  assert.equal(Number(v1.data.ranking.rows[0].displayTotal).toFixed(2), '92.50');
  // Reports + audit.
  const reports = await req('GET', '/api/admin/reports?eventCode=COMPX', { token: tokens.admin });
  assert.equal(reports.status, 200);
  assert.ok(reports.data.verifiedReceipts >= 170);
  const audit = await req('GET', '/api/admin/audit?eventCode=COMPX', { token: tokens.admin });
  assert.equal(audit.status, 200);
  assert.ok(audit.data.audit.length > 0);
  assert.ok(audit.data.audit.every((row) => row.actor && row.at !== undefined || row.date !== undefined || row.festivalTime !== undefined));
});


test('task3 strict-audit partials: version, time, privacy, idempotency, audit', async () => {
  // Integer-exact ranking arithmetic and 2dp halves-up display.
  const arith = rankingArithmetic({ design: 240, execution: 270, impact: 300 });
  assert.equal(arith.totalNumerator, 27750);
  assert.equal(arith.displayTotal, 92.5);
  assert.equal(rankingArithmetic({ design: 26, execution: 0, impact: 0 }).displayAverages.design, 8.67);
  assert.equal(rankingArithmetic({ design: 25, execution: 0, impact: 0 }).displayAverages.design, 8.33);

  // Strict HH:MM session times.
  for (const start of ['16:90', '9:00', '16:60']) {
    const bad = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
      token: tokens.org1,
      body: { venueCode: 'V1', day: '2027-02-20', start, end: '17:00', expectedVersion: 1 },
    });
    assert.equal(bad.status, 400, `${start}: ${JSON.stringify(bad.data)}`);
  }
  // Identical-target retry with an old version is a no-op success.
  const identical = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
    token: tokens.org1,
    body: { venueCode: 'V1', day: '2027-02-20', start: '09:00', end: '10:00', expectedVersion: 0 },
  });
  assert.equal(identical.status, 200, JSON.stringify(identical.data));
  assert.equal(identical.data.repeated, true);
  assert.equal(identical.data.allocation.version, 1);
  // Moving an existing allocation requires the current expectedVersion.
  const noVersion = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
    token: tokens.org1, body: { venueCode: 'V2', day: '2027-02-20', start: '15:00', end: '16:00' },
  });
  assert.equal(noVersion.status, 409);
  assert.equal(noVersion.data.allocation.version, 1);
  const movedAlloc = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
    token: tokens.org1,
    body: { venueCode: 'V2', day: '2027-02-20', start: '15:00', end: '16:00', expectedVersion: 1 },
  });
  assert.equal(movedAlloc.status, 200, JSON.stringify(movedAlloc.data));
  assert.equal(movedAlloc.data.allocation.version, 2);

  // An allocated event cannot be unpublished while its allocation exists.
  await createAndPublish(tokens.org1, eventBody('ALLOC6', {
    capacity: 5, opening: '2027-02-19T10:00', closing: '2027-02-19T12:00',
  }));
  assert.equal((await req('PUT', '/api/organizer/events/ALLOC6/allocation', {
    token: tokens.org1, body: { venueCode: 'V2', day: '2027-02-21', start: '09:00', end: '10:00' },
  })).status, 200);
  const unpublishAllocated = await req('POST', '/api/organizer/events/ALLOC6/unpublish', { token: tokens.org1 });
  assert.equal(unpublishAllocated.status, 409);
  assert.match(unpublishAllocated.data.message, /allocated/i);

  // Payment references and refund transaction IDs cannot cross-reuse.
  const disc2Entry = (await myEntries('disc2')).entries.find((e) => e.eventCode === 'DISC1');
  const crossPay = await req('POST', `/api/participant/entries/${disc2Entry.id}/payments`, {
    token: reg.disc2.token, body: { reference: 'TXN-1', amount: 999 },
  });
  assert.equal(crossPay.status, 409);
  const disc1Entry = (await myEntries('disc1')).entries.find((e) => e.eventCode === 'DISC1');
  const crossRefund = await req('POST', `/api/admin/entries/${disc1Entry.id}/refunds`, {
    token: tokens.admin, body: { transactionId: 'REF-3', amount: 1 },
  });
  assert.equal(crossRefund.status, 409);

  // Judge privacy: only eligible teams, no excluded roster/reason, and no
  // judge emails in judge or public program allocation payloads.
  const judgeView = await req('GET', '/api/judge/competitions/COMPX', { token: tokens.judgeA });
  assert.equal(judgeView.status, 200, JSON.stringify(judgeView.data));
  assert.equal(judgeView.data.teams.length, 1);
  assert.equal(judgeView.data.teams[0].teamName, 'Alpha');
  assert.ok(!JSON.stringify(judgeView.data.teams).includes('Beta'));
  assert.ok(judgeView.data.allocation.judges.every((judge) => !('email' in judge)));
  const program = await req('GET', '/api/program');
  for (const item of program.data.events) {
    if (item.allocation) {
      assert.ok(item.allocation.judges.every((judge) => !('email' in judge)), item.code);
    }
  }

  // Audit pagination + richer cancellation detail.
  const auditPage = await req('GET', '/api/admin/audit?limit=2&offset=0', { token: tokens.admin });
  assert.equal(auditPage.status, 200);
  assert.equal(auditPage.data.audit.length, 2);
  assert.ok(auditPage.data.total > 2);
  assert.equal(auditPage.data.hasMore, true);
  assert.equal((await req('GET', '/api/admin/audit?limit=0', { token: tokens.admin })).status, 400);
  const cancelAudit = await req('GET', '/api/admin/audit?eventCode=CANC1&action=event-cancelled', { token: tokens.admin });
  assert.equal(cancelAudit.data.audit.length, 1);
  assert.equal(cancelAudit.data.audit[0].after.verifiedRefundable, 85);
  assert.ok('entriesWithdrawn' in cancelAudit.data.audit[0].after);
  assert.ok('invitationsExpired' in cancelAudit.data.audit[0].after);
  assert.ok('pendingPaymentsVoided' in cancelAudit.data.audit[0].after);

  // Backfilled invoices for withdrawn / cancelled entries are void and
  // accept no payment.
  await Invoice.deleteOne({ entry: disc1Entry.id });
  let statement = await statementOf('disc1', disc1Entry.id);
  assert.equal(statement.invoice.status, 'void');
  assert.equal(statement.invoice.balance, 0);
  const payWithdrawn = await req('POST', `/api/participant/entries/${disc1Entry.id}/payments`, {
    token: reg.disc1.token, body: { reference: 'AFTER-WITHDRAW', amount: 1 },
  });
  assert.equal(payWithdrawn.status, 409);
  const cancEntryId = (await myEntries('canc1')).entries.find((e) => e.eventCode === 'CANC1').id;
  await Invoice.deleteOne({ entry: cancEntryId });
  statement = await statementOf('canc1', cancEntryId);
  assert.equal(statement.invoice.status, 'void');
  assert.equal(statement.invoice.balance, 0);

  // Judges assignable after attendance opens/finalizes until first
  // evaluation; conflicting duplicate attendance decisions rejected;
  // identical evaluation resubmission creates no version; audit redacts.
  await createAndPublish(tokens.org1, eventBody('COMPY', {
    format: 'Competition', capacity: 2, fee: 100,
    opening: '2027-02-19T10:00', closing: '2027-02-19T12:00',
  }));
  assert.equal((await req('PUT', '/api/organizer/events/COMPY/allocation', {
    token: tokens.org1, body: { venueCode: 'V3', day: '2027-02-20', start: '15:00', end: '16:00' },
  })).status, 200);
  for (const key of ['ycap', 'ya', 'yb']) await registerParticipant(key, 'C');
  await advanceClock('2027-02-19T10:00');
  const formed = await req('POST', '/api/participant/teams', {
    token: reg.ycap.token, body: { eventCode: 'COMPY', name: 'Gamma' },
  });
  assert.equal(formed.status, 201, JSON.stringify(formed.data));
  for (const key of ['ya', 'yb']) {
    const inv = await req('POST', `/api/participant/teams/${formed.data.team.id}/invitations`, {
      token: reg.ycap.token, body: { email: reg[key].email },
    });
    assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, { token: reg[key].token })).status, 200);
  }
  const entered = await req('POST', `/api/participant/teams/${formed.data.team.id}/enter`, { token: reg.ycap.token });
  assert.equal(entered.data.entry.status, 'confirmed', JSON.stringify(entered.data));
  await payAndVerify('ycap', entered.data.entry.id, 'COMPY-REF-1');
  await advanceClock('2027-02-19T12:00');
  assert.equal((await req('POST', '/api/organizer/events/COMPY/attendance/open', { token: tokens.org1 })).status, 200);
  const judgeList = await req('GET', '/api/organizer/judges', { token: tokens.org1 });
  const judgeIdByEmail = new Map(judgeList.data.judges.map((j) => [j.email, j.id]));
  const abcIds = ['judgea@test.local', 'judgeb@test.local', 'judgec@test.local'].map((e) => judgeIdByEmail.get(e));
  // Assigned after attendance opened: no deadlock.
  const assignedLate = await req('PUT', '/api/organizer/events/COMPY/judges', {
    token: tokens.org1, body: { judgeIds: abcIds },
  });
  assert.equal(assignedLate.status, 200, JSON.stringify(assignedLate.data));
  const captainId = entered.data.entry.captain.id;
  const conflicting = await req('PUT', '/api/organizer/events/COMPY/attendance', {
    token: tokens.org1,
    body: {
      decisions: [
        { entryId: entered.data.entry.id, userId: captainId, present: true },
        { entryId: entered.data.entry.id, userId: captainId, present: false },
      ],
    },
  });
  assert.equal(conflicting.status, 400);
  const decisions = entered.data.entry.roster.map((m) => ({
    entryId: entered.data.entry.id, userId: m.id, present: true,
  }));
  assert.equal((await req('PUT', '/api/organizer/events/COMPY/attendance', {
    token: tokens.org1, body: { decisions },
  })).status, 200);
  assert.equal((await req('POST', '/api/organizer/events/COMPY/attendance/finalize', { token: tokens.org1 })).status, 200);
  // Still changeable after final attendance, before any evaluation.
  const judgeDId = await makeJudge('judgeD');
  assert.equal((await req('PUT', '/api/organizer/events/COMPY/judges', {
    token: tokens.org1, body: { judgeIds: [abcIds[0], abcIds[1], judgeDId] },
  })).status, 200);
  assert.equal((await req('PUT', '/api/organizer/events/COMPY/judges', {
    token: tokens.org1, body: { judgeIds: abcIds },
  })).status, 200);
  const scores = { entryId: entered.data.entry.id, design: 37, execution: 41, impact: 43 };
  const scored = await req('POST', '/api/judge/competitions/COMPY/evaluations', {
    token: tokens.judgeA, body: scores,
  });
  assert.equal(scored.status, 200, JSON.stringify(scored.data));
  assert.equal(scored.data.teams[0].versions.length, 1);
  const rescored = await req('POST', '/api/judge/competitions/COMPY/evaluations', {
    token: tokens.judgeA, body: scores,
  });
  assert.equal(rescored.status, 200, JSON.stringify(rescored.data));
  assert.equal(rescored.data.teams[0].versions.length, 1);
  const evalAudit = await req('GET', '/api/admin/audit?eventCode=COMPY&action=evaluation-submitted', { token: tokens.admin });
  assert.equal(evalAudit.data.audit.length, 1);
  assert.equal(evalAudit.data.audit[0].after.scores, 'redacted');
  assert.ok(!JSON.stringify(evalAudit.data.audit).includes('"design":37'));
  for (const judgeKey of ['judgeB', 'judgeC']) {
    assert.equal((await req('POST', '/api/judge/competitions/COMPY/evaluations', {
      token: tokens[judgeKey], body: scores,
    })).status, 200);
  }
  assert.equal((await req('POST', '/api/organizer/events/COMPY/publish-results', { token: tokens.org1 })).status, 200);
});

test('task3 strict-audit fixes: workshop scores, venue names, excluded flag, merged cancellation notices, strict numbers', async () => {
  // Venue names unique trimmed/case-insensitive; seats must be a number.
  assert.equal((await req('POST', '/api/admin/venues', {
    token: tokens.admin, body: { code: 'V9', name: 'Grand Arena', seats: 100 },
  })).status, 201);
  assert.equal((await req('POST', '/api/admin/venues', {
    token: tokens.admin, body: { code: 'V10', name: ' grand arena ', seats: 50 },
  })).status, 409);
  for (const seats of ['50', true]) {
    assert.equal((await req('POST', '/api/admin/venues', {
      token: tokens.admin, body: { code: 'V10', name: 'Other Hall', seats },
    })).status, 400);
  }
  assert.equal((await req('PUT', '/api/admin/venues/V9', {
    token: tokens.admin, body: { name: 'Venue V1', seats: 100 },
  })).status, 409);
  assert.equal((await req('PUT', '/api/admin/venues/V9', {
    token: tokens.admin, body: { name: 'GRAND ARENA', seats: 100 },
  })).status, 200);

  // Allocation version must be a JSON number, not "2" or true.
  for (const expectedVersion of ['2', true]) {
    const bad = await req('PUT', '/api/organizer/events/ALLOC1/allocation', {
      token: tokens.org1,
      body: { venueCode: 'V2', day: '2027-02-20', start: '16:00', end: '17:00', expectedVersion },
    });
    assert.equal(bad.status, 409, JSON.stringify(bad.data));
  }

  const window19 = { opening: '2027-02-19T13:00', closing: '2027-02-19T15:00' };
  await createAndPublish(tokens.org1, eventBody('WORKJ', { capacity: 5, fee: 0, ...window19 }));
  await createAndPublish(tokens.org1, eventBody('COMPJ', { format: 'Competition', capacity: 2, ...window19 }));
  await createAndPublish(tokens.org1, eventBody('COMPQ', { format: 'Competition', capacity: 2, ...window19 }));
  await createAndPublish(tokens.org2, eventBody('CANX', { format: 'Competition', capacity: 2, ...window19 }));
  await createAndPublish(tokens.org1, eventBody('WDR1', { capacity: 5, ...window19 }));
  for (const [code, token, day, start, end] of [
    ['WORKJ', tokens.org1, '2027-02-22', '16:00', '17:00'],
    ['COMPJ', tokens.org1, '2027-02-21', '09:00', '11:00'],
    ['COMPQ', tokens.org1, '2027-02-22', '09:00', '12:00'],
    ['CANX', tokens.org2, '2027-02-22', '13:00', '15:00'],
  ]) {
    const allocated = await req('PUT', `/api/organizer/events/${code}/allocation`, {
      token, body: { venueCode: 'V9', day, start, end },
    });
    assert.equal(allocated.status, 200, `${code}: ${JSON.stringify(allocated.data)}`);
  }
  const judgeList = await req('GET', '/api/organizer/judges', { token: tokens.org1 });
  const judgeIdByEmail = new Map(judgeList.data.judges.map((j) => [j.email, j.id]));
  const abcIds = ['judgea@test.local', 'judgeb@test.local', 'judgec@test.local']
    .map((email) => judgeIdByEmail.get(email));
  for (const code of ['COMPJ', 'COMPQ']) {
    assert.equal((await req('PUT', `/api/organizer/events/${code}/judges`, {
      token: tokens.org1, body: { judgeIds: abcIds },
    })).status, 200);
  }

  // FAIL fix: judge routes reject a workshop even with judges attached,
  // and format edits are blocked once judges/evaluations exist.
  await Allocation.updateOne({ eventCode: 'WORKJ' }, { $set: { judges: [abcIds[0]] } });
  assert.equal((await req('GET', '/api/judge/competitions/WORKJ', { token: tokens.judgeA })).status, 409);
  assert.equal((await req('PUT', '/api/judge/competitions/WORKJ/draft', {
    token: tokens.judgeA, body: { entryId: 'x', design: 10 },
  })).status, 409);
  assert.equal((await req('POST', '/api/judge/competitions/WORKJ/evaluations', {
    token: tokens.judgeA, body: { entryId: 'x', design: 10, execution: 10, impact: 10 },
  })).status, 409);
  const formatEdit = () => req('PUT', '/api/organizer/events/COMPJ', {
    token: tokens.org1,
    body: eventBody('COMPJ', { format: 'Workshop', capacity: 2, ...window19 }),
  });
  assert.equal((await formatEdit()).status, 409);
  await Allocation.updateOne({ eventCode: 'COMPJ' }, { $set: { judges: [] } });
  const compj = await Event.findOne({ code: 'COMPJ' });
  await Evaluation.create({
    event: compj._id, eventCode: 'COMPJ',
    entry: new mongoose.Types.ObjectId(), judge: abcIds[0],
    versions: [{
      scores: { design: 1, execution: 2, impact: 3 },
      author: abcIds[0], authorName: 'judgeA', at: new Date(),
    }],
  });
  assert.equal((await formatEdit()).status, 409);

  for (const key of ['qcap', 'qa', 'qb', 'rcap', 'ra', 'rb', 'ccap', 'ca', 'cb', 'csend', 'cinvitee', 'wdr']) {
    await registerParticipant(key, 'C');
  }
  async function makeTeam(capKey, memberKeys, code, name) {
    const formed = await req('POST', '/api/participant/teams', {
      token: reg[capKey].token, body: { eventCode: code, name },
    });
    assert.equal(formed.status, 201, JSON.stringify(formed.data));
    for (const key of memberKeys) {
      const inv = await req('POST', `/api/participant/teams/${formed.data.team.id}/invitations`, {
        token: reg[capKey].token, body: { email: reg[key].email },
      });
      assert.equal((await req('POST', `/api/participant/invitations/${inv.data.invitation.id}/accept`, {
        token: reg[key].token,
      })).status, 200);
    }
    const entered = await req('POST', `/api/participant/teams/${formed.data.team.id}/enter`, {
      token: reg[capKey].token,
    });
    assert.equal(entered.data.entry.status, 'confirmed', JSON.stringify(entered.data));
    return { teamId: formed.data.team.id, entry: entered.data.entry };
  }

  await advanceClock('2027-02-19T13:00');
  const alpha = await makeTeam('qcap', ['qa', 'qb'], 'COMPQ', 'QAlpha');
  const beta = await makeTeam('rcap', ['ra', 'rb'], 'COMPQ', 'QBeta');
  await payAndVerify('qcap', alpha.entry.id, 'COMPQ-REF-1');
  await payAndVerify('rcap', beta.entry.id, 'COMPQ-REF-2');

  // Cancellation setup: one user in a withdrawn + a confirmed entry,
  // plus an outstanding invitation between two other users.
  const cancFirst = await makeTeam('ccap', ['ca', 'cb'], 'CANX', 'CTeam');
  await payAndVerify('ccap', cancFirst.entry.id, 'CANX-REF-1');
  assert.equal((await req('POST', `/api/participant/entries/${cancFirst.entry.id}/withdraw`, {
    token: reg.ccap.token,
  })).status, 200);
  const reentered = await req('POST', `/api/participant/teams/${cancFirst.teamId}/enter`, {
    token: reg.ccap.token,
  });
  assert.equal(reentered.data.entry.status, 'confirmed', JSON.stringify(reentered.data));
  await payAndVerify('ccap', reentered.data.entry.id, 'CANX-REF-2');
  const senderTeam = await req('POST', '/api/participant/teams', {
    token: reg.csend.token, body: { eventCode: 'CANX', name: 'SenderTeam' },
  });
  assert.equal(senderTeam.status, 201, JSON.stringify(senderTeam.data));
  const invitation = await req('POST', `/api/participant/teams/${senderTeam.data.team.id}/invitations`, {
    token: reg.csend.token, body: { email: reg.cinvitee.email },
  });
  assert.equal(invitation.status, 201, JSON.stringify(invitation.data));

  // Payment amount must be a JSON number; withdrawal audit before-state
  // is captured before the invoice is voided; refund amount likewise.
  const wdrEntry = (await enterWorkshop('wdr', 'WDR1')).data.entry;
  for (const amount of ['85', true]) {
    assert.equal((await req('POST', `/api/participant/entries/${wdrEntry.id}/payments`, {
      token: reg.wdr.token, body: { reference: `WDR-BAD-${String(amount)}`, amount },
    })).status, 400);
  }
  await payAndVerify('wdr', wdrEntry.id, 'WDR-REF-1');
  assert.equal((await req('POST', `/api/participant/entries/${wdrEntry.id}/withdraw`, {
    token: reg.wdr.token,
  })).status, 200);
  const withdrawAudit = await req('GET', '/api/admin/audit?eventCode=WDR1&action=entry-withdrawn', {
    token: tokens.admin,
  });
  assert.equal(withdrawAudit.data.audit.length, 1);
  assert.equal(withdrawAudit.data.audit[0].before.status, 'settled');
  assert.equal(withdrawAudit.data.audit[0].after.status, 'void');
  for (const amount of ['10', true]) {
    assert.equal((await req('POST', `/api/admin/entries/${wdrEntry.id}/refunds`, {
      token: tokens.admin, body: { transactionId: `WDR-TXN-${String(amount)}`, amount },
    })).status, 400);
  }

  // Cancellation: merged single notice with combined entitlement for the
  // multi-entry user; invitee and sender each notified once.
  assert.equal((await req('POST', '/api/admin/events/CANX/cancel', {
    token: tokens.admin, body: { reason: 'Venue unavailable' },
  })).status, 200);
  const cancNotices = async (key) => (await myNotices(key)).notices
    .filter((notice) => notice.action === 'event-cancelled' && notice.eventCode === 'CANX');
  const ccapNotices = await cancNotices('ccap');
  assert.equal(ccapNotices.length, 1);
  assert.match(ccapNotices[0].message, /PKR 170/);
  assert.match(ccapNotices[0].message, /Combined across 2 entries/);
  const inviteeNotices = await cancNotices('cinvitee');
  assert.equal(inviteeNotices.length, 1);
  assert.match(inviteeNotices[0].message, /invitation/);
  const senderNotices = await cancNotices('csend');
  assert.equal(senderNotices.length, 1);
  assert.match(senderNotices[0].message, /invitation/);


  // Excluded flag only after attendance is final.
  await advanceClock('2027-02-19T15:00');
  assert.equal((await req('POST', '/api/organizer/events/COMPQ/attendance/open', {
    token: tokens.org1,
  })).status, 200);
  const decisions = [
    ...alpha.entry.roster.map((m) => ({ entryId: alpha.entry.id, userId: m.id, present: true })),
    ...beta.entry.roster.map((m) => ({
      entryId: beta.entry.id, userId: m.id, present: m.id !== beta.entry.captain.id,
    })),
  ];
  assert.equal((await req('PUT', '/api/organizer/events/COMPQ/attendance', {
    token: tokens.org1, body: { decisions },
  })).status, 200);
  let myResult = await req('GET', '/api/participant/results/COMPQ', { token: reg.rcap.token });
  assert.equal(myResult.data.attendanceFinal, false);
  assert.equal(myResult.data.qualification.excluded, false);
  assert.equal(myResult.data.excluded, null);
  let progress = await req('GET', '/api/organizer/events/COMPQ/evaluation-progress', {
    token: tokens.org1,
  });
  assert.equal(progress.data.excluded.length, 0);
  assert.equal((await req('POST', '/api/organizer/events/COMPQ/attendance/finalize', {
    token: tokens.org1,
  })).status, 200);
  myResult = await req('GET', '/api/participant/results/COMPQ', { token: reg.rcap.token });
  assert.equal(myResult.data.attendanceFinal, true);
  assert.equal(myResult.data.qualification.excluded, true);
  assert.ok(myResult.data.excluded);
  progress = await req('GET', '/api/organizer/events/COMPQ/evaluation-progress', {
    token: tokens.org1,
  });
  assert.equal(progress.data.excluded.length, 1);

  // Scores, certified score and reviewed version must be JSON numbers.
  for (const design of ['80', true]) {
    assert.equal((await req('POST', '/api/judge/competitions/COMPQ/evaluations', {
      token: tokens.judgeA,
      body: { entryId: alpha.entry.id, design, execution: 90, impact: 100 },
    })).status, 400);
  }
  for (const judgeKey of ['judgeA', 'judgeB', 'judgeC']) {
    assert.equal((await req('POST', '/api/judge/competitions/COMPQ/evaluations', {
      token: tokens[judgeKey],
      body: { entryId: alpha.entry.id, design: 80, execution: 90, impact: 100 },
    })).status, 200);
  }
  assert.equal((await req('POST', '/api/organizer/events/COMPQ/publish-results', {
    token: tokens.org1,
  })).status, 200);
  const appeal = await req('POST', '/api/participant/appeals', {
    token: reg.qcap.token,
    body: { entryId: alpha.entry.id, criterion: 'design', grounds: 'Design was under-scored.' },
  });
  assert.equal(appeal.status, 201, JSON.stringify(appeal.data));
  assert.equal((await req('POST', `/api/admin/appeals/${appeal.data.appeal.id}/rule`, {
    token: tokens.admin,
    body: { decision: 'accepted', reason: 'Upheld', certifiedScore: '90', currentVersionReviewed: 1 },
  })).status, 400);
  assert.equal((await req('POST', `/api/admin/appeals/${appeal.data.appeal.id}/rule`, {
    token: tokens.admin,
    body: { decision: 'accepted', reason: 'Upheld', certifiedScore: 90, currentVersionReviewed: '1' },
  })).status, 409);
  assert.equal((await req('POST', `/api/admin/appeals/${appeal.data.appeal.id}/rule`, {
    token: tokens.admin,
    body: { decision: 'accepted', reason: 'Upheld', certifiedScore: 90, currentVersionReviewed: 1 },
  })).status, 200);

  // Admin statement lookup: entryId + reference must match the same entry.
  assert.equal((await req('GET',
    `/api/admin/statements?entryId=${cancFirst.entry.id}&reference=CANX-REF-2`,
    { token: tokens.admin },
  )).status, 404);
  assert.equal((await req('GET',
    `/api/admin/statements?entryId=${reentered.data.entry.id}&reference=CANX-REF-2`,
    { token: tokens.admin },
  )).status, 200);
  assert.equal((await req('GET', '/api/admin/statements?reference=CANX-REF-2', {
    token: tokens.admin,
  })).status, 200);

  // Invoice backfill audits only the actual insert, not repeat reads.
  const invoiceAudits = async () => {
    const result = await req('GET', '/api/admin/audit?eventCode=CANX&action=invoice-created&limit=5000', {
      token: tokens.admin,
    });
    return result.data.audit.filter((row) => row.after?.entryId === reentered.data.entry.id).length;
  };
  const auditsBefore = await invoiceAudits();
  await Invoice.deleteOne({ entry: reentered.data.entry.id });
  await statementOf('ccap', reentered.data.entry.id);
  await statementOf('ccap', reentered.data.entry.id);
  assert.equal(await invoiceAudits(), auditsBefore + 1);
});

test('seed provides configured festival, two organizers, both formats, all states', async () => {
  process.env.SEED_PARTICIPANT_EMAIL = 'seeded-participant@test.local';
  process.env.SEED_PARTICIPANT_PASSWORD = 'seeded-participant-password';
  process.env.SEED_PARTICIPANT_NAME = 'Seeded Participant';
  for (const n of [1, 2, 3]) {
    process.env[`SEED_JUDGE${n}_EMAIL`] = `seeded-judge${n}@test.local`;
    process.env[`SEED_JUDGE${n}_PASSWORD`] = 'seeded-judge-password';
    process.env[`SEED_JUDGE${n}_NAME`] = `Seeded Judge ${n}`;
  }
  const result = await seedDatabase({ reset: true });
  const seededJudges = await User.find({ role: 'judge' });
  assert.equal(seededJudges.length, 3);
  for (const n of [1, 2, 3]) {
    delete process.env[`SEED_JUDGE${n}_EMAIL`];
    delete process.env[`SEED_JUDGE${n}_PASSWORD`];
    delete process.env[`SEED_JUDGE${n}_NAME`];
  }
  const seededParticipant = await User.findOne({ email: 'seeded-participant@test.local' });
  assert.equal(seededParticipant.role, 'participant');
  assert.equal(seededParticipant.academicDivision, 'B');
  delete process.env.SEED_PARTICIPANT_EMAIL;
  delete process.env.SEED_PARTICIPANT_PASSWORD;
  delete process.env.SEED_PARTICIPANT_NAME;
  assert.equal(result.seeded, true);
  const festival = await Festival.findOne({ key: 'festival' });
  const organizers = await User.find({ role: 'organizer' });
  assert.equal(organizers.length, 2);
  const events = await Event.find({ status: 'published' });
  assert.ok(events.length >= 7);
  assert.deepEqual([...new Set(events.map((e) => e.format))].sort(), ['Competition', 'Workshop']);
  const states = new Set(events.map((e) => (festival.clock < e.opening ? 'Upcoming' : festival.clock < e.closing ? 'Open' : 'Closed')));
  assert.deepEqual([...states].sort(), ['Closed', 'Open', 'Upcoming']);
  // Clock at least seven days before the festival.
  const festivalStart = new Date(`${festival.firstDate}T00:00:00+05:00`);
  assert.ok(festivalStart - festival.clock >= 7 * 24 * 60 * 60 * 1000);
  // Every closing strictly before the festival start.
  for (const event of events) assert.ok(event.closing < festivalStart, event.code);
  const home = await req('GET', '/api/home');
  assert.equal(home.data.totalPublishedEvents, events.length);
  assert.equal(home.data.nextDeadlines.length, 3);
});
