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

test('seed provides configured festival, two organizers, both formats, all states', async () => {
  const result = await seedDatabase({ reset: true });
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
