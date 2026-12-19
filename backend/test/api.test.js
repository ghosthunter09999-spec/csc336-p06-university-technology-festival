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

test('seed provides configured festival, two organizers, both formats, all states', async () => {
  process.env.SEED_PARTICIPANT_EMAIL = 'seeded-participant@test.local';
  process.env.SEED_PARTICIPANT_PASSWORD = 'seeded-participant-password';
  process.env.SEED_PARTICIPANT_NAME = 'Seeded Participant';
  const result = await seedDatabase({ reset: true });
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
