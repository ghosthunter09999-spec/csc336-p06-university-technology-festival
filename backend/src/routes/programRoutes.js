import { Router } from 'express';
import Event from '../models/Event.js';
import User, { publicUser } from '../models/User.js';
import { Team, Invitation, Entry } from '../models/Registration.js';
import {
  Venue, Allocation, Invoice, Payment, RefundInstallment,
  Evaluation, RankingVersion, Appeal, AuditLog,
} from '../models/Program.js';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth.js';
import {
  HttpError, serializeEvent, serializeFestival, compareCode,
} from '../utils/festivalLogic.js';
import { asyncRoute, getFestival } from '../utils/helpers.js';
import {
  withRegistrationLock, requireFestival, registrationSummary, enrichEvents,
  settle, serializeEntry, notify,
} from '../utils/registration.js';
import {
  CRITERIA, CRITERION_LABEL, audit, serializeAudit, notifyUsers,
  ensureInvoice, backfillInvoices, invoiceBalance, refundDue, normalizeReference,
  serializeInvoice, serializePayment, serializeRefund, statementFor,
  seatNeed, serializeVenue, parseSessionTime, validateSession, minutesToTime,
  allocationForEvent, serializeAllocation, allocationConflicts, remainingPlaces,
  qualificationFor, serializeQualification, currentScores, evaluationsComplete,
  createRankingVersion, latestRanking, serializeRanking, serializeAppeal,
  checkIdempotency, saveIdempotency, idempotencyKeyOf,
} from '../utils/program.js';

// Task 3 (P06) routes. Every mutation runs inside the registration lock so
// simultaneous decisions respect balances, capacities and venue bookings.

function conflictError(message, data) {
  const err = new HttpError(409, message);
  err.data = data;
  return err;
}

// Numeric fields must arrive as JSON numbers: "80", true and null are
// rejected rather than coerced (Number(true) === 1, Number("80") === 80).
function strictInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) ? value : NaN;
}

async function loadEvent(code) {
  const event = await Event.findOne({ code }).populate('organizer', 'name');
  if (!event) throw new HttpError(404, `No event with code ${code} was found.`);
  return event;
}

async function loadOwnEvent(req, action = 'manage') {
  const event = await loadEvent(req.params.code);
  if (!event.organizer._id.equals(req.user._id)) {
    throw new HttpError(403, `Only the owner may ${action} this event.`);
  }
  return event;
}

function assertNotCancelled(event) {
  if (event.cancelled) {
    throw new HttpError(409, `${event.code} has been cancelled and cannot be reopened.`);
  }
}

async function eventWithProgram(event, clock, viewer) {
  const registration = await registrationSummary(event, viewer);
  const allocation = event.cancelled ? null : await allocationForEvent(event._id);
  return {
    ...serializeEvent(event, clock),
    registration,
    remainingPlaces: registration.remainingPlaces,
    allocation: await serializeAllocation(allocation, event),
    unscheduled: !allocation && !event.cancelled && event.status === 'published',
  };
}

async function findVenue(body) {
  const code = typeof body?.venueCode === 'string' ? body.venueCode.trim() : '';
  const id = body?.venueId || body?.venue;
  let venue = null;
  if (id) venue = await Venue.findById(id).catch(() => null);
  if (!venue && code) venue = await Venue.findOne({ codeNormalized: code.toUpperCase() });
  if (!venue) throw new HttpError(404, 'Venue not found.');
  return venue;
}

// --- Public: program, venues, cancellations, results -------------------------

export const programPublicRoutes = Router();

programPublicRoutes.get('/venues', asyncRoute(async (req, res) => {
  const venues = await Venue.find().sort({ code: 1 });
  res.json({ venues: venues.map((v) => serializeVenue(v)) });
}));

programPublicRoutes.get('/program', optionalAuth, asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const day = typeof req.query.day === 'string' ? req.query.day.trim() : '';
  const venueCode = typeof req.query.venue === 'string' ? req.query.venue.trim() : '';
  const events = (await Event.find({ status: 'published', cancelled: { $ne: true } })
    .populate('organizer', 'name')).sort(compareCode);
  const items = [];
  for (const event of events) {
    const item = await eventWithProgram(event, clock, req.user);
    if (day && (!item.allocation || item.allocation.day !== day)) continue;
    if (venueCode && (!item.allocation
      || item.allocation.venueCode.toUpperCase() !== venueCode.toUpperCase())) continue;
    items.push(item);
  }
  items.sort((a, b) => {
    if (a.allocation && b.allocation) {
      return a.allocation.day.localeCompare(b.allocation.day)
        || a.allocation.startMinutes - b.allocation.startMinutes
        || a.code.localeCompare(b.code);
    }
    if (a.allocation) return -1;
    if (b.allocation) return 1;
    return a.code.localeCompare(b.code);
  });
  const venues = await Venue.find().sort({ code: 1 });
  res.json({
    festival: serializeFestival(festival),
    days: festival ? serializeFestival(festival).dates : [],
    venues: venues.map((v) => serializeVenue(v)),
    events: items,
    program: items,
    scheduled: items.filter((i) => i.allocation),
    unscheduled: items.filter((i) => !i.allocation),
  });
}));

programPublicRoutes.get('/cancellations', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const events = (await Event.find({ cancelled: true }).populate('organizer', 'name'))
    .sort(compareCode);
  res.json({
    festival: serializeFestival(festival),
    cancellations: events.map((event) => ({
      ...serializeEvent(event, clock),
      cancelledByName: event.cancelledByName || '',
    })),
  });
}));

async function resultsPayload(event, versionParam) {
  const versions = await RankingVersion.find({ event: event._id }).sort({ version: 1 });
  let ranking = null;
  if (versions.length) {
    if (versionParam !== undefined && versionParam !== '') {
      const wanted = Number(versionParam);
      ranking = versions.find((v) => v.version === wanted) || null;
      if (!ranking) throw new HttpError(404, `No publication version ${versionParam} for ${event.code}.`);
    } else {
      ranking = versions[versions.length - 1];
    }
  }
  return {
    eventCode: event.code,
    title: event.title,
    format: event.format,
    published: versions.length > 0,
    versions: versions.map((v) => ({
      version: v.version,
      publishedAt: v.publishedAt.toISOString(),
      source: v.source,
    })),
    latestVersion: versions.length ? versions[versions.length - 1].version : null,
    firstPublishedAt: versions.length ? versions[0].publishedAt.toISOString() : null,
    ranking: serializeRanking(ranking),
    rows: ranking ? serializeRanking(ranking).rows : [],
  };
}

programPublicRoutes.get('/results', asyncRoute(async (req, res) => {
  const competitions = (await Event.find({
    status: 'published', cancelled: { $ne: true }, format: 'Competition',
  }).populate('organizer', 'name')).sort(compareCode);
  const list = [];
  for (const event of competitions) {
    const payload = await resultsPayload(event);
    list.push({
      code: event.code, title: event.title,
      published: payload.published, versions: payload.versions,
      latestVersion: payload.latestVersion,
    });
  }
  res.json({ competitions: list });
}));

programPublicRoutes.get('/results/:code', asyncRoute(async (req, res) => {
  const event = await loadEvent(req.params.code);
  if (event.status === 'draft') throw new HttpError(404, `No event with code ${req.params.code} was found.`);
  res.json(await resultsPayload(event, req.query.version));
}));

programPublicRoutes.get('/events/:code/results', asyncRoute(async (req, res) => {
  const event = await loadEvent(req.params.code);
  if (event.status === 'draft') throw new HttpError(404, `No event with code ${req.params.code} was found.`);
  res.json(await resultsPayload(event, req.query.version));
}));

// --- Participant: schedule, statements, payments, appeals --------------------

export const programParticipantRoutes = Router();
programParticipantRoutes.use(requireAuth, requireRole('participant'));

programParticipantRoutes.get('/schedule', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const entries = await Entry.find({
    memberIds: req.user._id, status: { $in: ['confirmed', 'waiting'] },
  }).sort({ sequence: 1 });
  const confirmedSessions = [];
  const waiting = [];
  const unscheduled = [];
  for (const entry of entries) {
    const event = await Event.findById(entry.event).populate('organizer', 'name');
    if (!event || event.cancelled) continue;
    const item = {
      entry: serializeEntry(entry),
      event: await eventWithProgram(event, festival.clock, req.user),
    };
    item.allocation = item.event.allocation;
    if (entry.status === 'waiting') waiting.push(item);
    else if (item.allocation) confirmedSessions.push(item);
    else unscheduled.push(item);
  }
  confirmedSessions.sort((a, b) =>
    a.allocation.day.localeCompare(b.allocation.day)
    || a.allocation.startMinutes - b.allocation.startMinutes
    || a.event.code.localeCompare(b.event.code));
  res.json({
    festival: serializeFestival(festival),
    confirmedSessions,
    sessions: confirmedSessions,
    waiting,
    waitingEntries: waiting,
    unscheduled,
    unscheduledCommitments: unscheduled,
  });
}));

async function loadMemberEntry(req, id) {
  const entry = await Entry.findById(id).catch(() => null);
  if (!entry) throw new HttpError(404, 'Entry not found.');
  if (!entry.memberIds.some((memberId) => memberId.equals(req.user._id))) {
    throw new HttpError(403, 'Only members of the submitted roster may view this statement.');
  }
  return entry;
}

programParticipantRoutes.get('/statements', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const entries = await Entry.find({ memberIds: req.user._id, confirmedAt: { $ne: null } })
    .sort({ sequence: -1 });
  const statements = [];
  for (const entry of entries) statements.push(await statementFor(entry, festival.clock));
  res.json({ festival: serializeFestival(festival), statements });
}));

programParticipantRoutes.get('/entries/:id/statement', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const entry = await loadMemberEntry(req, req.params.id);
  res.json({ festival: serializeFestival(festival), statement: await statementFor(entry, festival.clock) });
}));

// Simulated payment of the entire outstanding balance by the workshop
// entrant / captain recorded at confirmation.
programParticipantRoutes.post('/entries/:id/payments', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const entry = await Entry.findById(req.params.id).catch(() => null);
    if (!entry) throw new HttpError(404, 'Entry not found.');
    if (!entry.captain.equals(req.user._id)) {
      throw new HttpError(403, entry.format === 'Competition'
        ? 'Only the captain recorded at confirmation may submit a payment.'
        : 'Only the workshop entrant may submit a payment.');
    }
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!reference) throw new HttpError(400, 'A payment reference is required.');
    const amount = strictInteger(body.amount);
    if (Number.isNaN(amount)) {
      throw new HttpError(400, 'Payment amount must be a whole number of rupees sent as a number.');
    }
    const key = idempotencyKeyOf(body);
    const fingerprint = JSON.stringify({ entryId: entry._id.toString(), reference: normalizeReference(reference), amount });
    const prior = await checkIdempotency(key, 'payment-submit', fingerprint);
    if (prior) return { ...prior.result, repeated: true, statusCode: prior.statusCode };

    // Identical retry after a lost response: same reference, entry, amount
    // and submitter returns the recorded payment, creating nothing.
    const sameReference = await Payment.findOne({ referenceNormalized: normalizeReference(reference) });
    if (sameReference) {
      if (sameReference.entry.equals(entry._id)
        && sameReference.amount === amount
        && sameReference.submittedBy.equals(req.user._id)
        && sameReference.status !== 'rejected' && sameReference.status !== 'void') {
        return { payment: serializePayment(sameReference), repeated: true, statusCode: 200 };
      }
      throw new HttpError(409, 'This payment reference has already been used; a fresh reference is required.');
    }

    // A payment reference cannot reuse a refund transaction ID either.
    const reusedTransaction = await RefundInstallment.findOne({
      transactionIdNormalized: normalizeReference(reference),
    });
    if (reusedTransaction) {
      throw new HttpError(409, 'This payment reference was already used for a different operation; a fresh reference is required.');
    }
    if (entry.status !== 'confirmed') {
      throw new HttpError(409, 'Payments may be submitted only for a confirmed entry.');
    }
    const invoice = await ensureInvoice(entry, null, festival.clock);
    if (!invoice) throw new HttpError(409, 'This entry is not confirmed, so it has no invoice.');
    if (invoice.status === 'void') {
      throw new HttpError(409, 'This invoice is void and cannot accept payments.');
    }
    const balance = invoiceBalance(invoice);
    if (balance === 0 || invoice.status === 'settled') {
      throw new HttpError(409, 'This invoice is settled and cannot accept further payments.');
    }
    if (!Number.isInteger(amount) || amount !== balance) {
      throw new HttpError(400, `Payment must be for the entire outstanding balance of PKR ${balance}.`);
    }
    const pending = await Payment.findOne({ entry: entry._id, status: 'pending' });
    if (pending) {
      throw new HttpError(409, 'A payment submission is already pending for this entry.');
    }
    let payment;
    try {
      payment = await Payment.create({
        invoice: invoice._id,
        entry: entry._id,
        event: entry.event,
        eventCode: entry.eventCode,
        reference,
        referenceNormalized: normalizeReference(reference),
        amount,
        status: 'pending',
        submittedBy: req.user._id,
        submittedByName: req.user.name,
        submittedAt: festival.clock,
      });
    } catch (err) {
      if (err.code === 11000) {
        throw new HttpError(409, 'This payment reference has already been used; a fresh reference is required.');
      }
      throw err;
    }
    await audit({
      eventCode: entry.eventCode, action: 'payment-submitted', actor: req.user, at: festival.clock,
      before: serializeInvoice(invoice),
      after: serializePayment(payment),
    });
    const payload = {
      payment: serializePayment(payment),
      statement: await statementFor(entry, festival.clock),
    };
    await saveIdempotency(key, 'payment-submit', fingerprint, payload, 201);
    return { ...payload, repeated: false, statusCode: 201 };
  });
  res.status(result.statusCode || 201).json(result);
}));

// Member view of results: own averages/rank/score, or exclusion reason.
programParticipantRoutes.get('/results/:code', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const event = await loadEvent(req.params.code);
  const entry = await Entry.findOne({
    event: event._id, memberIds: req.user._id, status: 'confirmed',
  }).sort({ sequence: -1 });
  const payload = await resultsPayload(event, req.query.version);
  let mine = null;
  let qualification = null;
  let attendanceFinal = false;
  if (entry) {
    const q = await qualificationFor(event);
    attendanceFinal = q.final;
    const found = q.entries.find((item) => item.entry._id.equals(entry._id));
    if (found) qualification = serializeQualification(found);
    if (payload.ranking) {
      mine = payload.ranking.rows.find((row) => row.entryId === entry._id.toString()) || null;
    }
  }
  res.json({
    festival: serializeFestival(festival),
    ...payload,
    entryId: entry ? entry._id.toString() : null,
    mine,
    myResult: mine,
    qualification,
    attendanceFinal,
    // Excluded only after attendance is final; before that the team is
    // neither eligible nor excluded.
    excluded: qualification && qualification.excluded ? qualification : null,
  });
}));

programParticipantRoutes.get('/appeals', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const appeals = await Appeal.find({ captain: req.user._id }).sort({ createdAtClock: -1 });
  res.json({ festival: serializeFestival(festival), appeals: appeals.map(serializeAppeal) });
}));

programParticipantRoutes.post('/appeals', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const clock = festival.clock;
    let entry = null;
    if (body.entryId) entry = await Entry.findById(body.entryId).catch(() => null);
    const eventCode = typeof body.eventCode === 'string' ? body.eventCode.trim() : '';
    if (!entry && eventCode) {
      const event = await Event.findOne({ code: eventCode });
      if (event) {
        entry = await Entry.findOne({
          event: event._id, captain: req.user._id, status: 'confirmed',
        });
      }
    }
    if (!entry) throw new HttpError(404, 'Entry not found.');
    const event = await Event.findById(entry.event);
    if (!event || event.format !== 'Competition') {
      throw new HttpError(409, 'Appeals apply to competitions only.');
    }
    if (!entry.captain.equals(req.user._id)) {
      throw new HttpError(403, 'Only the recorded captain may challenge a criterion.');
    }
    const criterion = typeof body.criterion === 'string'
      ? body.criterion.trim().toLowerCase() : '';
    if (!CRITERIA.includes(criterion)) {
      throw new HttpError(400, 'Criterion must be Design, Execution or Impact.');
    }
    const grounds = typeof body.grounds === 'string' ? body.grounds.trim() : '';
    if (!grounds) throw new HttpError(400, 'Written grounds are required for an appeal.');

    const existing = await Appeal.findOne({ event: event._id, entry: entry._id });
    if (existing) {
      if (existing.criterion === criterion && existing.grounds === grounds
        && existing.captain.equals(req.user._id)) {
        return { appeal: serializeAppeal(existing), repeated: true, statusCode: 200 };
      }
      throw new HttpError(409, 'This team has already challenged one criterion in this competition.');
    }

    const versions = await RankingVersion.find({ event: event._id }).sort({ version: 1 });
    if (versions.length === 0) {
      throw new HttpError(409, 'Results have not been published for this competition.');
    }
    const firstPublishedAt = versions[0].publishedAt;
    const closesAt = new Date(firstPublishedAt.getTime() + 24 * 60 * 60 * 1000);
    if (!(clock >= firstPublishedAt && clock < closesAt)) {
      throw new HttpError(409, 'The appeal window (24 festival hours from first publication) has closed.');
    }
    const latest = versions[versions.length - 1];
    const ranked = latest.rows.some((row) => row.entry.equals(entry._id));
    if (!ranked) {
      throw new HttpError(409, 'Only a ranked team may challenge a criterion.');
    }
    const appeal = await Appeal.create({
      event: event._id,
      eventCode: event.code,
      entry: entry._id,
      teamName: entry.teamName || '',
      captain: req.user._id,
      captainName: req.user.name,
      criterion,
      grounds,
      status: 'pending',
      rankingVersionAtAppeal: latest.version,
      createdAtClock: clock,
    });
    await audit({
      eventCode: event.code, action: 'appeal-submitted', actor: req.user, at: clock,
      after: serializeAppeal(appeal),
    });
    return { appeal: serializeAppeal(appeal), repeated: false, statusCode: 201 };
  });
  res.status(result.statusCode).json(result);
}));

// --- Organizer: allocation, judges, attendance, results ----------------------

export const programOrganizerRoutes = Router();
programOrganizerRoutes.use(requireAuth, requireRole('organizer'));

programOrganizerRoutes.get('/venues', asyncRoute(async (req, res) => {
  const venues = await Venue.find().sort({ code: 1 });
  res.json({ venues: venues.map((v) => serializeVenue(v)) });
}));

programOrganizerRoutes.get('/judges', asyncRoute(async (req, res) => {
  const judges = await User.find({ role: 'judge' }).sort({ name: 1 });
  res.json({ judges: judges.map(publicUser) });
}));

programOrganizerRoutes.get('/events/:code/allocation', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const event = await loadOwnEvent(req, 'view the allocation of');
  const allocation = await allocationForEvent(event._id);
  res.json({
    festival: serializeFestival(festival),
    event: await eventWithProgram(event, festival.clock, null),
    allocation: await serializeAllocation(allocation, event),
    unscheduled: !allocation && !event.cancelled,
    seatNeed: seatNeed(event),
  });
}));

// First allocation or a move. Never reverts to unscheduled.
programOrganizerRoutes.put('/events/:code/allocation', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await loadOwnEvent(req, 'allocate');
    assertNotCancelled(event);
    if (event.status !== 'published') {
      throw new HttpError(409, 'Only a published event can be allocated to a venue.');
    }
    const venue = await findVenue(body);
    const day = typeof body.day === 'string' ? body.day.trim() : '';
    const startMinutes = parseSessionTime(body.start ?? body.startMinutes);
    const endMinutes = parseSessionTime(body.end ?? body.endMinutes);
    validateSession(day, startMinutes, endMinutes, festival);

    const existing = await allocationForEvent(event._id);
    const key = idempotencyKeyOf(body);
    const fingerprint = JSON.stringify({
      eventCode: event.code, venueCode: venue.code, day, startMinutes, endMinutes,
      expectedVersion: body.expectedVersion ?? null,
    });
    const prior = await checkIdempotency(key, 'allocation', fingerprint);
    if (prior) return { ...prior.result, repeated: true };

    // Identical-target retry is a no-op success returning the current
    // allocation, even when based on an old version: no version bump,
    // no notices, no repeated effects.
    if (existing && existing.venue.equals(venue._id) && existing.day === day
      && existing.startMinutes === startMinutes && existing.endMinutes === endMinutes) {
      return {
        allocation: await serializeAllocation(existing, event),
        repeated: true,
      };
    }
    if (existing && existing.attendanceStatus !== 'not-open') {
      throw new HttpError(409, 'Attendance has opened, so the venue and session are fixed.');
    }
    if (existing && existing.resultsPublishedAt) {
      throw new HttpError(409, 'Results are published, so the session is locked.');
    }
    // Optimistic concurrency: moving an existing allocation requires the
    // current expectedVersion; a change based on an obsolete (or missing)
    // version is rejected even when the requested time is otherwise
    // available. First allocation needs no version (0 when sent).
    const currentVersion = existing ? existing.version : 0;
    if (existing && (body.expectedVersion === undefined || body.expectedVersion === null)) {
      throw conflictError(
        'Moving an existing allocation requires expectedVersion matching the current allocation version. Retrieve the current allocation and try again.',
        {
          obsolete: true,
          currentVersion,
          allocation: await serializeAllocation(existing, event),
        }
      );
    }
    if (body.expectedVersion !== undefined && body.expectedVersion !== null) {
      const expected = strictInteger(body.expectedVersion);
      if (!Number.isInteger(expected) || expected !== currentVersion) {
        throw conflictError(
          'This change is based on an obsolete version of the session. Retrieve the current allocation and try again.',
          {
            obsolete: true,
            currentVersion,
            allocation: await serializeAllocation(existing, event),
          }
        );
      }
    }
    const conflicts = await allocationConflicts({
      event, venue, day, startMinutes, endMinutes,
      judgeIds: existing ? existing.judges : [],
    });
    if (conflicts.length) {
      throw conflictError(
        'This allocation conflicts with an existing commitment; the original program is unchanged.',
        {
          conflicts,
          allocation: await serializeAllocation(existing, event),
        }
      );
    }
    const before = await serializeAllocation(existing, event);
    let allocation;
    if (existing) {
      existing.venue = venue._id;
      existing.venueCode = venue.code;
      existing.day = day;
      existing.startMinutes = startMinutes;
      existing.endMinutes = endMinutes;
      existing.version += 1;
      await existing.save();
      allocation = existing;
    } else {
      allocation = await Allocation.create({
        event: event._id,
        eventCode: event.code,
        venue: venue._id,
        venueCode: venue.code,
        day,
        startMinutes,
        endMinutes,
        version: 1,
        judges: [],
      });
    }
    const serialized = await serializeAllocation(allocation, event);
    await audit({
      eventCode: event.code,
      action: before ? 'allocation-moved' : 'allocation-created',
      actor: req.user,
      at: festival.clock,
      before,
      after: serialized,
    });
    // First allocation and each successful move notify confirmed participants.
    const confirmed = await Entry.find({ event: event._id, status: 'confirmed' });
    await notifyUsers(confirmed.flatMap((entry) => entry.memberIds), {
      eventCode: event.code,
      action: before ? 'session-moved' : 'session-scheduled',
      message: `${event.code} ${before ? 'has moved to' : 'is scheduled at'} ${venue.name} (${venue.code}) on ${day}, ${minutesToTime(startMinutes)}-${minutesToTime(endMinutes)} Pakistan time.`,
      date: festival.clock,
    });
    // A schedule change can free or block waiting claims elsewhere.
    await settle(festival);
    const payload = { allocation: serialized, repeated: false };
    await saveIdempotency(key, 'allocation', fingerprint, payload, 200);
    return payload;
  });
  res.json(result);
}));

programOrganizerRoutes.put('/events/:code/judges', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await loadOwnEvent(req, 'assign judges to');
    assertNotCancelled(event);
    if (event.format !== 'Competition') {
      throw new HttpError(409, 'Judges are assigned to competitions; a workshop records attendance without competitive scores.');
    }
    const allocation = await allocationForEvent(event._id);
    if (!allocation) {
      throw new HttpError(409, 'Allocate the competition to a venue and session before assigning judges.');
    }
    // Assignments become fixed only when the first evaluation is
    // submitted, so judges may be assigned or changed after attendance
    // opens (and even after it is final) until then.
    const submitted = await Evaluation.findOne({ event: event._id, 'versions.0': { $exists: true } });
    if (submitted) {
      throw new HttpError(409, 'Assignments became fixed when the first evaluation was submitted.');
    }
    const judgeIds = Array.isArray(body.judgeIds) ? body.judgeIds.map(String) : [];
    if (judgeIds.length !== 3 || new Set(judgeIds).size !== 3) {
      throw new HttpError(400, 'Exactly three distinct judges are required.');
    }
    const judges = await User.find({ _id: { $in: judgeIds } });
    if (judges.length !== 3 || judges.some((judge) => judge.role !== 'judge')) {
      throw new HttpError(400, 'Every assigned judge must be a judge account.');
    }
    const current = allocation.judges.map((id) => id.toString()).sort().join(',');
    if (current === [...judgeIds].sort().join(',')) {
      return { allocation: await serializeAllocation(allocation, event), repeated: true };
    }
    const venue = await Venue.findById(allocation.venue);
    const conflicts = (await allocationConflicts({
      event,
      venue,
      day: allocation.day,
      startMinutes: allocation.startMinutes,
      endMinutes: allocation.endMinutes,
      judgeIds,
    })).filter((conflict) => conflict.type === 'judge');
    if (conflicts.length) {
      throw conflictError(
        'A judge cannot be booked for overlapping sessions.',
        { conflicts, allocation: await serializeAllocation(allocation, event) }
      );
    }
    const before = await serializeAllocation(allocation, event);
    allocation.judges = judgeIds;
    await allocation.save();
    const serialized = await serializeAllocation(allocation, event);
    await audit({
      eventCode: event.code, action: 'judges-assigned', actor: req.user,
      at: festival.clock, before, after: serialized,
    });
    return { allocation: serialized, repeated: false };
  });
  res.json(result);
}));

// --- Attendance ---------------------------------------------------------------

async function attendancePayload(event, festival) {
  const allocation = await allocationForEvent(event._id);
  const confirmed = await Entry.find({ event: event._id, status: 'confirmed' })
    .sort({ sequence: 1 });
  const decisions = new Map();
  if (allocation) {
    for (const d of allocation.attendanceDecisions) {
      decisions.set(`${d.entry.toString()}:${d.user.toString()}`, d.present);
    }
  }
  const entries = [];
  for (const entry of confirmed) {
    const invoice = await ensureInvoice(entry, event, festival.clock);
    const settled = Boolean(invoice && invoiceBalance(invoice) === 0 && invoice.status !== 'void');
    entries.push({
      entry: serializeEntry(entry),
      entryId: entry._id.toString(),
      teamName: entry.teamName || '',
      settled,
      invoice: serializeInvoice(invoice),
      members: entry.roster.map((member) => ({
        id: member.user.toString(),
        name: member.name,
        email: member.email,
        isCaptain: member.user.equals(entry.captain),
        present: decisions.has(`${entry._id.toString()}:${member.user.toString()}`)
          ? decisions.get(`${entry._id.toString()}:${member.user.toString()}`)
          : null,
      })),
    });
  }
  const qualification = await qualificationFor(event);
  return {
    festival: serializeFestival(festival),
    event: await eventWithProgram(event, festival.clock, null),
    allocation: await serializeAllocation(allocation, event),
    attendance: {
      status: allocation ? allocation.attendanceStatus : 'not-open',
      openedAt: allocation?.attendanceOpenedAt ? allocation.attendanceOpenedAt.toISOString() : null,
      finalizedAt: allocation?.attendanceFinalizedAt ? allocation.attendanceFinalizedAt.toISOString() : null,
    },
    entries,
    qualification: qualification.entries.map(serializeQualification),
  };
}

programOrganizerRoutes.get('/events/:code/attendance', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const event = await loadOwnEvent(req, 'view attendance for');
  res.json(await attendancePayload(event, festival));
}));

programOrganizerRoutes.post('/events/:code/attendance/open', asyncRoute(async (req, res) => {
  const payload = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await loadOwnEvent(req, 'open attendance for');
    assertNotCancelled(event);
    const allocation = await allocationForEvent(event._id);
    if (!allocation) {
      throw new HttpError(409, 'Attendance can be opened only for a scheduled event.');
    }
    if (allocation.attendanceStatus !== 'not-open') {
      return attendancePayload(event, festival); // Repeated open: no effect.
    }
    if (!(festival.clock >= event.closing)) {
      throw new HttpError(409, 'Attendance may be opened only after registration closes.');
    }
    allocation.attendanceStatus = 'open';
    allocation.attendanceOpenedAt = festival.clock;
    await allocation.save();
    await audit({
      eventCode: event.code, action: 'attendance-opened', actor: req.user,
      at: festival.clock,
      before: { status: 'not-open' },
      after: { status: 'open', allocation: await serializeAllocation(allocation, event) },
    });
    return attendancePayload(event, festival);
  });
  res.json(payload);
}));

programOrganizerRoutes.put('/events/:code/attendance', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const payload = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await loadOwnEvent(req, 'record attendance for');
    assertNotCancelled(event);
    const allocation = await allocationForEvent(event._id);
    if (!allocation || allocation.attendanceStatus === 'not-open') {
      throw new HttpError(409, 'Attendance has not been opened for this event.');
    }
    if (allocation.attendanceStatus === 'final') {
      throw new HttpError(409, 'Final attendance cannot be revised.');
    }
    const decisions = Array.isArray(body.decisions) ? body.decisions : null;
    if (!decisions) throw new HttpError(400, 'Decisions must be a list of {entryId, userId, present}.');
    const confirmed = await Entry.find({ event: event._id, status: 'confirmed' });
    const byId = new Map(confirmed.map((entry) => [entry._id.toString(), entry]));
    // Validate everything before changing anything. Two conflicting
    // decisions for the same member in one request are rejected outright;
    // there is no last-one-wins.
    const seenDecisions = new Map();
    for (const decision of decisions) {
      const key = `${String(decision?.entryId || '')}:${String(decision?.userId || '')}`;
      if (seenDecisions.has(key) && seenDecisions.get(key) !== decision?.present) {
        throw new HttpError(400, 'Conflicting attendance decisions for the same member in one request are not allowed.');
      }
      seenDecisions.set(key, decision?.present);
    }
    const cleaned = [];
    for (const decision of decisions) {
      const entry = byId.get(String(decision?.entryId || ''));
      if (!entry) throw new HttpError(400, 'Every decision must name a confirmed entry of this event.');
      const member = entry.roster.find((m) => m.user.toString() === String(decision?.userId || ''));
      if (!member) throw new HttpError(400, 'Every decision must name a member of the entry roster.');
      if (typeof decision.present !== 'boolean') {
        throw new HttpError(400, 'Each decision must be present (true) or absent (false).');
      }
      if (decision.present) {
        const invoice = await ensureInvoice(entry, event, festival.clock);
        if (!invoice || invoiceBalance(invoice) !== 0 || invoice.status === 'void') {
          throw new HttpError(409, `Only members of fully settled entries may be marked present; ${entry.teamName || entry.captainName} has an outstanding balance.`);
        }
      }
      cleaned.push({ entry: entry._id, user: member.user, present: decision.present });
    }
    const map = new Map(allocation.attendanceDecisions.map(
      (d) => [`${d.entry.toString()}:${d.user.toString()}`, d]
    ));
    for (const decision of cleaned) {
      map.set(`${decision.entry.toString()}:${decision.user.toString()}`, decision);
    }
    allocation.attendanceDecisions = [...map.values()];
    await allocation.save();
    return attendancePayload(event, festival);
  });
  res.json(payload);
}));

programOrganizerRoutes.post('/events/:code/attendance/finalize', asyncRoute(async (req, res) => {
  const payload = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await loadOwnEvent(req, 'finalize attendance for');
    assertNotCancelled(event);
    const allocation = await allocationForEvent(event._id);
    if (!allocation || allocation.attendanceStatus === 'not-open') {
      throw new HttpError(409, 'Attendance has not been opened for this event.');
    }
    if (allocation.attendanceStatus === 'final') {
      return attendancePayload(event, festival); // Repeated: no effect.
    }
    const confirmed = await Entry.find({ event: event._id, status: 'confirmed' });
    const decided = new Set(allocation.attendanceDecisions.map(
      (d) => `${d.entry.toString()}:${d.user.toString()}`
    ));
    const missing = [];
    for (const entry of confirmed) {
      for (const member of entry.roster) {
        if (!decided.has(`${entry._id.toString()}:${member.user.toString()}`)) {
          missing.push(member.name);
        }
      }
    }
    if (missing.length) {
      throw new HttpError(409, `Every confirmed member needs a present or absent decision before attendance becomes final. Missing: ${missing.join(', ')}.`);
    }
    allocation.attendanceStatus = 'final';
    allocation.attendanceFinalizedAt = festival.clock;
    await allocation.save();
    const qualification = await qualificationFor(event);
    await audit({
      eventCode: event.code, action: 'attendance-finalized', actor: req.user,
      at: festival.clock,
      before: { status: 'open' },
      after: {
        status: 'final',
        qualification: qualification.entries.map(serializeQualification),
      },
    });
    return attendancePayload(event, festival);
  });
  res.json(payload);
}));

// Evaluation progress counts only; unpublished scores stay private.
programOrganizerRoutes.get('/events/:code/evaluation-progress', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const event = await loadOwnEvent(req, 'view evaluation progress for');
  const allocation = await allocationForEvent(event._id);
  const qualification = await qualificationFor(event);
  const eligible = qualification.eligible.map((q) => q.entry);
  const { progress, complete } = allocation
    ? await evaluationsComplete(event, eligible, allocation.judges)
    : { progress: [], complete: false };
  res.json({
    festival: serializeFestival(festival),
    eventCode: event.code,
    attendanceStatus: qualification.attendanceStatus,
    judgesAssigned: allocation ? allocation.judges.length : 0,
    eligibleTeams: eligible.length,
    excluded: qualification.excluded.map(serializeQualification),
    progress: progress.map((p) => ({
      entryId: p.entry._id.toString(),
      teamName: p.entry.teamName || '',
      submittedCount: p.submittedCount,
      requiredCount: p.requiredCount,
    })),
    complete,
    published: Boolean(allocation?.resultsPublishedAt),
  });
}));

programOrganizerRoutes.post('/events/:code/publish-results', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await loadOwnEvent(req, 'publish results for');
    assertNotCancelled(event);
    if (event.format !== 'Competition') {
      throw new HttpError(409, 'A workshop records attendance without competitive scores.');
    }
    const existing = await latestRanking(event._id);
    if (existing) {
      // Repeating publication repeats no effects and creates no version.
      return { ranking: serializeRanking(existing), repeated: true };
    }
    const qualification = await qualificationFor(event);
    if (!qualification.final) {
      throw new HttpError(409, 'Attendance must be final before results can be published.');
    }
    const { ranking, rows } = await createRankingVersion(event, {
      actor: req.user, clock: festival.clock, source: 'publication',
    });
    const eligibleIds = rows.flatMap((row) => row._entry.memberIds);
    await notifyUsers(eligibleIds, {
      eventCode: event.code,
      action: 'results-published',
      message: `Results for ${event.code} have been published (version ${ranking.version}).`,
      date: festival.clock,
    });
    return { ranking: serializeRanking(ranking), repeated: false };
  });
  res.json(result);
}));

programOrganizerRoutes.get('/events/:code/results', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const event = await loadOwnEvent(req, 'view results for');
  const payload = await resultsPayload(event, req.query.version);
  const qualification = await qualificationFor(event);
  res.json({
    festival: serializeFestival(festival),
    ...payload,
    qualification: qualification.entries.map(serializeQualification),
    excluded: qualification.excluded.map(serializeQualification),
  });
}));

// --- Administrator: venues, payments, cancellation, refunds, reports --------

export const programAdminRoutes = Router();
programAdminRoutes.use(requireAuth, requireRole('admin'));

function validateVenueFields(body, { requireCode = true } = {}) {
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  if (requireCode && !code) throw new HttpError(400, 'Venue code must not be blank.');
  if (code && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(code)) {
    throw new HttpError(400, 'Venue code may contain only letters, digits, hyphens and underscores.');
  }
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name) throw new HttpError(400, 'Venue name must not be blank.');
  const seats = strictInteger(body?.seats);
  if (Number.isNaN(seats) || seats < 1) {
    throw new HttpError(400, 'Venue seats must be a positive whole number sent as a number.');
  }
  return { code, name, seats };
}

function normalizeVenueName(name) {
  return name.trim().toLowerCase();
}

// Venue names are unique trimmed + case-insensitive. Compared against
// every venue's stored name so venues predating nameNormalized are
// protected too.
async function assertVenueNameAvailable(name, excludeVenueId = null) {
  const normalized = normalizeVenueName(name);
  const venues = await Venue.find();
  const clash = venues.find((venue) =>
    (!excludeVenueId || !venue._id.equals(excludeVenueId))
    && normalizeVenueName(venue.name) === normalized);
  if (clash) {
    throw new HttpError(409, `A venue named "${clash.name}" already exists.`);
  }
}

programAdminRoutes.get('/venues', asyncRoute(async (req, res) => {
  const venues = await Venue.find().sort({ code: 1 });
  const result = [];
  for (const venue of venues) {
    const allocations = await Allocation.find({ venue: venue._id });
    result.push(serializeVenue(venue, {
      allocationCount: allocations.length,
      allocatedEventCodes: allocations.map((a) => a.eventCode),
    }));
  }
  res.json({ venues: result });
}));

programAdminRoutes.post('/venues', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const fields = validateVenueFields(body);
    const key = idempotencyKeyOf(body);
    const fingerprint = JSON.stringify(fields);
    const prior = await checkIdempotency(key, 'venue-create', fingerprint);
    if (prior) return { ...prior.result, repeated: true, statusCode: prior.statusCode };
    const existing = await Venue.findOne({ codeNormalized: fields.code.toUpperCase() });
    if (existing) throw new HttpError(409, `A venue with code ${existing.code} already exists.`);
    await assertVenueNameAvailable(fields.name);
    let venue;
    try {
      venue = await Venue.create({
        ...fields,
        codeNormalized: fields.code.toUpperCase(),
        nameNormalized: normalizeVenueName(fields.name),
      });
    } catch (err) {
      if (err.code === 11000) throw new HttpError(409, `A venue with code ${fields.code} or name "${fields.name}" already exists.`);
      throw err;
    }
    await audit({
      action: 'venue-created', actor: req.user, at: festival.clock,
      after: serializeVenue(venue),
    });
    const payload = { venue: serializeVenue(venue) };
    await saveIdempotency(key, 'venue-create', fingerprint, payload, 201);
    return { ...payload, repeated: false, statusCode: 201 };
  });
  res.status(result.statusCode || 201).json(result);
}));

programAdminRoutes.put('/venues/:code', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const venue = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const found = await Venue.findOne({ codeNormalized: req.params.code.trim().toUpperCase() });
    if (!found) throw new HttpError(404, `No venue with code ${req.params.code} was found.`);
    if (body.code !== undefined
      && String(body.code).trim().toUpperCase() !== found.codeNormalized) {
      throw new HttpError(400, 'Venue code is immutable and cannot be changed.');
    }
    const fields = validateVenueFields({ ...body, code: found.code });
    await assertVenueNameAvailable(fields.name, found._id);
    if (fields.seats < found.seats) {
      // A seat reduction must preserve every existing allocation.
      const allocations = await Allocation.find({ venue: found._id });
      for (const allocation of allocations) {
        const event = await Event.findById(allocation.event);
        if (event && seatNeed(event) > fields.seats) {
          throw conflictError(
            `Seats cannot be reduced to ${fields.seats}: ${event.code} is allocated here and needs ${seatNeed(event)} seats.`,
            { conflicts: [{ type: 'seats', eventCode: event.code, venueCode: found.code, seatNeed: seatNeed(event), seats: fields.seats }] }
          );
        }
      }
    }
    const before = serializeVenue(found);
    found.name = fields.name;
    found.nameNormalized = normalizeVenueName(fields.name);
    found.seats = fields.seats;
    try {
      await found.save();
    } catch (err) {
      if (err.code === 11000) throw new HttpError(409, `A venue named "${fields.name}" already exists.`);
      throw err;
    }
    await audit({
      action: 'venue-updated', actor: req.user, at: festival.clock,
      before, after: serializeVenue(found),
    });
    return found;
  });
  res.json({ venue: serializeVenue(venue) });
}));

programAdminRoutes.delete('/venues/:code', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const found = await Venue.findOne({ codeNormalized: req.params.code.trim().toUpperCase() });
    if (!found) throw new HttpError(404, `No venue with code ${req.params.code} was found.`);
    const allocations = await Allocation.find({ venue: found._id });
    if (allocations.length) {
      throw conflictError(
        `Venue ${found.code} cannot be deleted while events are allocated to it.`,
        { conflicts: allocations.map((a) => ({ type: 'venue', eventCode: a.eventCode, venueCode: found.code })) }
      );
    }
    await Venue.deleteOne({ _id: found._id });
    await audit({
      action: 'venue-deleted', actor: req.user, at: festival.clock,
      before: serializeVenue(found), after: null,
    });
    return { venue: serializeVenue(found), deleted: true };
  });
  res.json(result);
}));

programAdminRoutes.get('/payments', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  await backfillInvoices(festival.clock);
  const filter = {};
  if (req.query.status) {
    if (!['pending', 'verified', 'rejected', 'void'].includes(req.query.status)) {
      throw new HttpError(400, 'Payment status filter is not recognised.');
    }
    filter.status = req.query.status;
  }
  if (req.query.eventCode) filter.eventCode = req.query.eventCode;
  const payments = await Payment.find(filter).sort({ submittedAt: -1, createdAt: -1 });
  const result = [];
  for (const payment of payments) {
    const entry = await Entry.findById(payment.entry);
    const event = await Event.findById(payment.event);
    result.push({
      ...serializePayment(payment),
      teamName: entry?.teamName || '',
      payerName: entry?.captainName || '',
      eventCancelled: Boolean(event?.cancelled),
    });
  }
  res.json({ festival: serializeFestival(festival), payments: result });
}));

async function decidePayment(req, decision) {
  const body = req.body || {};
  return withRegistrationLock(async () => {
    const festival = await requireFestival();
    const payment = await Payment.findById(req.params.id).catch(() => null);
    if (!payment) throw new HttpError(404, 'Payment not found.');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    // Repeating a completed decision repeats no financial or notice effects.
    if (payment.status === 'verified' && decision === 'verified') {
      const entry = await Entry.findById(payment.entry);
      return { payment: serializePayment(payment), statement: await statementFor(entry, festival.clock), repeated: true };
    }
    if (payment.status === 'rejected' && decision === 'rejected') {
      const entry = await Entry.findById(payment.entry);
      return { payment: serializePayment(payment), statement: await statementFor(entry, festival.clock), repeated: true };
    }
    if (payment.status !== 'pending') {
      throw new HttpError(409, `This payment is already ${payment.status} and cannot be ${decision === 'verified' ? 'verified' : 'rejected'}.`);
    }
    if (decision === 'rejected' && !reason) {
      throw new HttpError(400, 'A reason is required to reject a payment.');
    }
    const entry = await Entry.findById(payment.entry);
    const invoice = await Invoice.findById(payment.invoice);
    const before = { payment: serializePayment(payment), invoice: serializeInvoice(invoice) };
    payment.status = decision;
    payment.decidedAt = festival.clock;
    payment.decidedBy = req.user._id;
    payment.decidedByName = req.user.name;
    if (decision === 'rejected') payment.rejectionReason = reason;
    await payment.save();
    if (decision === 'verified') {
      invoice.verifiedAmount += payment.amount;
      invoice.status = invoiceBalance(invoice) === 0 ? 'settled' : 'outstanding';
      await invoice.save();
    }
    await audit({
      eventCode: payment.eventCode,
      action: decision === 'verified' ? 'payment-verified' : 'payment-rejected',
      actor: req.user, at: festival.clock,
      before,
      after: { payment: serializePayment(payment), invoice: serializeInvoice(invoice) },
    });
    await notifyUsers([payment.submittedBy], {
      eventCode: payment.eventCode,
      action: decision === 'verified' ? 'payment-verified' : 'payment-rejected',
      message: decision === 'verified'
        ? `Your payment of PKR ${payment.amount} for ${payment.eventCode} (reference ${payment.reference}) has been verified. The invoice is settled.`
        : `Your payment of PKR ${payment.amount} for ${payment.eventCode} (reference ${payment.reference}) was rejected. Reason: ${reason} Please submit a replacement with a fresh reference.`,
      reason: decision === 'rejected' ? reason : '',
      entry,
      date: festival.clock,
    });
    return {
      payment: serializePayment(payment),
      statement: await statementFor(entry, festival.clock),
      repeated: false,
    };
  });
}

programAdminRoutes.post('/payments/:id/verify', asyncRoute(async (req, res) => {
  res.json(await decidePayment(req, 'verified'));
}));

programAdminRoutes.post('/payments/:id/reject', asyncRoute(async (req, res) => {
  res.json(await decidePayment(req, 'rejected'));
}));

// Cancel a published event until attendance opens.
programAdminRoutes.post('/events/:code/cancel', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const clock = festival.clock;
    const event = await loadEvent(req.params.code);
    if (event.cancelled) {
      // Repeating cancellation repeats no effects.
      return {
        event: serializeEvent(event, clock),
        cancellation: {
          eventCode: event.code,
          cancelledAt: event.cancelledAt.toISOString(),
          reason: event.cancellationReason,
          cancelledByName: event.cancelledByName || '',
        },
        repeated: true,
      };
    }
    if (event.status !== 'published') {
      throw new HttpError(409, 'Only a published event can be cancelled.');
    }
    const allocation = await allocationForEvent(event._id);
    if (allocation && allocation.attendanceStatus !== 'not-open') {
      throw new HttpError(409, 'An event cannot be cancelled once attendance has opened.');
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const before = {
      event: serializeEvent(event, clock),
      allocation: await serializeAllocation(allocation, event),
    };

    event.cancelled = true;
    event.cancelledAt = clock;
    event.cancellationReason = reason;
    event.cancelledBy = req.user._id;
    event.cancelledByName = req.user.name;
    await event.save();

    // Release venue and judges; remove the session from active schedules.
    if (allocation) await Allocation.deleteOne({ _id: allocation._id });

    const releasedAllocation = allocation ? {
      venueCode: allocation.venueCode,
      day: allocation.day,
      start: minutesToTime(allocation.startMinutes),
      end: minutesToTime(allocation.endMinutes),
      judgesReleased: allocation.judges.length,
      version: allocation.version,
    } : null;
    let entriesWithdrawn = 0;
    let invitationsExpired = 0;
    let pendingPaymentsVoided = 0;
    let verifiedRefundable = 0;
    // End all pending invitations.
    const invitations = await Invitation.find({ event: event._id, status: 'outstanding' });
    invitationsExpired = invitations.length;
    for (const invitation of invitations) {
      invitation.status = 'expired';
      invitation.resolvedAt = clock;
      await invitation.save();
    }

    // Active entries are recorded withdrawn; every verified payment for
    // the event (including previously withdrawn entries) becomes fully
    // refundable, replacing any earlier entitlement.
    const entries = await Entry.find({ event: event._id });
    // One merged cancellation notice per user, even when they appear in
    // several entries (and/or outstanding invitations) for this event:
    // entitlements are combined, with a per-entry breakdown.
    const affected = new Map(); // userId -> aggregate
    const affect = (userId) => {
      const key = userId.toString();
      if (!affected.has(key)) {
        affected.set(key, {
          entries: [], entitlement: 0, verified: 0,
          refundChanged: false, invitations: [],
        });
      }
      return affected.get(key);
    };
    for (const invitation of invitations) {
      // Both parties to an ended invitation are notified: the invitee
      // and the captain/sender who sent it.
      for (const partyId of [invitation.recipient, invitation.sender]) {
        affect(partyId).invitations.push(invitation);
      }
    }
    for (const entry of entries) {
      const wasActive = entry.status === 'confirmed' || entry.status === 'waiting';
      if (wasActive) entriesWithdrawn += 1;
      if (wasActive) {
        entry.status = 'withdrawn';
        entry.withdrawnAt = clock;
        entry.withdrawReason = reason ? `Event cancelled: ${reason}` : 'Event cancelled.';
        entry.withdrawnBy = req.user._id;
        await entry.save();
        if (entry.team) await Team.updateOne({ _id: entry.team }, { locked: false });
      }
      const invoice = await ensureInvoice(entry, event, clock);
      let refundChanged = false;
      if (invoice) {
        const payments = await Payment.find({ entry: entry._id });
        for (const payment of payments) {
          if (payment.status === 'verified') {
            payment.verifiedBeforeCancellation = true;
            await payment.save();
          } else if (payment.status === 'pending') {
            pendingPaymentsVoided += 1;
            payment.status = 'void';
            payment.pendingAtCancellation = true;
            payment.decidedAt = clock;
            await payment.save();
            await audit({
              eventCode: event.code, action: 'payment-voided', actor: req.user, at: clock,
              before: { paymentId: payment._id.toString(), reference: payment.reference, status: 'pending' },
              after: { paymentId: payment._id.toString(), reference: payment.reference, status: 'void', pendingAtCancellation: true },
            });
          }
        }
        const previousEntitlement = invoice.refundEntitlement;
        verifiedRefundable += invoice.verifiedAmount;
        invoice.refundEntitlement = invoice.verifiedAmount;
        invoice.status = 'void';
        await invoice.save();
        refundChanged = invoice.refundEntitlement !== previousEntitlement;
      }
      if (wasActive || refundChanged || (invoice && invoice.verifiedAmount > 0)) {
        for (const memberId of entry.memberIds) {
          const info = affect(memberId);
          info.entries.push({
            entry,
            entitlement: invoice ? invoice.refundEntitlement : 0,
            verified: invoice ? invoice.verifiedAmount : 0,
          });
          info.entitlement += invoice ? invoice.refundEntitlement : 0;
          info.verified += invoice ? invoice.verifiedAmount : 0;
          info.refundChanged = info.refundChanged || refundChanged;
        }
      }
    }

    for (const [userId, info] of affected) {
      const breakdown = info.entries.length > 1
        ? ` Combined across ${info.entries.length} entries (${info.entries
          .map((item) => `${item.entry.teamName || item.entry.captainName}: PKR ${item.entitlement}`)
          .join('; ')}).`
        : '';
      const invitationNote = info.invitations.length
        ? ` ${info.invitations.length === 1 ? 'An outstanding invitation' : `${info.invitations.length} outstanding invitations`} for this event ${info.invitations.length === 1 ? 'has' : 'have'} ended.`
        : '';
      await notifyUsers([userId], {
        eventCode: event.code,
        action: 'event-cancelled',
        message: `${event.code} has been cancelled${reason ? `: ${reason}` : ''}.`
          + (info.verified > 0
            ? ` Every verified payment is fully refundable; your refund entitlement is PKR ${info.entitlement}.${breakdown}`
            : ' Any outstanding balance and pending payment are void.')
          + invitationNote,
        reason,
        teamName: info.entries.map((item) => item.entry.teamName).filter(Boolean).join(', '),
        entry: info.entries.length === 1 ? info.entries[0].entry : null,
        date: clock,
      });
    }

    await audit({
      eventCode: event.code, action: 'event-cancelled', actor: req.user, at: clock,
      before,
      after: {
        event: serializeEvent(event, clock),
        allocation: null,
        releasedAllocation,
        cancelledAt: clock.toISOString(),
        reason,
        affectedEntrants: affected.size,
        entriesWithdrawn,
        invitationsExpired,
        pendingPaymentsVoided,
        verifiedRefundable,
      },
    });

    // Settle eligible claims elsewhere; nobody is admitted to the
    // cancelled event (settlement excludes it).
    await settle(festival);

    return {
      event: serializeEvent(event, clock),
      cancellation: {
        eventCode: event.code,
        cancelledAt: clock.toISOString(),
        reason,
        cancelledByName: req.user.name,
      },
      repeated: false,
    };
  });
  res.json(result);
}));

// Refund installment against an invoice (by invoice id or entry id).
async function refundInstallment(req, lookup) {
  const body = req.body || {};
  return withRegistrationLock(async () => {
    const festival = await requireFestival();
    let invoice = null;
    if (lookup === 'invoice') invoice = await Invoice.findById(req.params.id).catch(() => null);
    else {
      const entry = await Entry.findById(req.params.id).catch(() => null);
      if (entry) invoice = await ensureInvoice(entry, null, festival.clock);
    }
    if (!invoice) throw new HttpError(404, 'Invoice not found.');
    const entry = await Entry.findById(invoice.entry);
    const transactionId = typeof body.transactionId === 'string' ? body.transactionId.trim() : '';
    if (!transactionId) throw new HttpError(400, 'A transaction ID is required.');
    const amount = strictInteger(body.amount);
    if (Number.isNaN(amount)) {
      throw new HttpError(400, 'Installment amount must be a whole number of rupees sent as a number.');
    }
    const key = idempotencyKeyOf(body);
    const fingerprint = JSON.stringify({
      invoiceId: invoice._id.toString(),
      transactionId: normalizeReference(transactionId),
      amount,
    });
    const prior = await checkIdempotency(key, 'refund-installment', fingerprint);
    if (prior) return { ...prior.result, repeated: true, statusCode: prior.statusCode };

    const sameTransaction = await RefundInstallment.findOne({
      transactionIdNormalized: normalizeReference(transactionId),
    });
    if (sameTransaction) {
      if (sameTransaction.invoice.equals(invoice._id) && sameTransaction.amount === amount) {
        return {
          refund: serializeRefund(sameTransaction),
          statement: await statementFor(entry, festival.clock),
          repeated: true,
          statusCode: 200,
        };
      }
      throw new HttpError(409, 'This transaction ID was already used for a different operation.');
    }
    // A payment reference cannot be reused as a refund transaction either.
    const reusedReference = await Payment.findOne({
      referenceNormalized: normalizeReference(transactionId),
    });
    if (reusedReference) {
      throw new HttpError(409, 'This transaction ID was already used for a different operation.');
    }
    if (!Number.isInteger(amount) || amount < 1) {
      throw new HttpError(400, 'Installment amount must be a positive whole number of rupees.');
    }
    const due = refundDue(invoice);
    if (amount > due) {
      throw new HttpError(409, `Installment exceeds the unpaid refund entitlement of PKR ${due}.`);
    }
    const before = serializeInvoice(invoice);
    let refund;
    try {
      refund = await RefundInstallment.create({
        invoice: invoice._id,
        entry: invoice.entry,
        event: invoice.event,
        eventCode: invoice.eventCode,
        transactionId,
        transactionIdNormalized: normalizeReference(transactionId),
        amount,
        actor: req.user._id,
        actorName: req.user.name,
        at: festival.clock,
      });
    } catch (err) {
      if (err.code === 11000) {
        throw new HttpError(409, 'This transaction ID was already used for a different operation.');
      }
      throw err;
    }
    invoice.refundedAmount += amount;
    await invoice.save();
    await audit({
      eventCode: invoice.eventCode, action: 'refund-installment', actor: req.user,
      at: festival.clock, before,
      after: { refund: serializeRefund(refund), invoice: serializeInvoice(invoice) },
    });
    await notifyUsers([invoice.payer], {
      eventCode: invoice.eventCode,
      action: 'refund-installment',
      message: `A refund installment of PKR ${amount} for ${invoice.eventCode} has been paid (transaction ${transactionId}). Refund still due: PKR ${refundDue(invoice)}.`,
      entry,
      date: festival.clock,
    });
    const payload = {
      refund: serializeRefund(refund),
      statement: await statementFor(entry, festival.clock),
    };
    await saveIdempotency(key, 'refund-installment', fingerprint, payload, 201);
    return { ...payload, repeated: false, statusCode: 201 };
  });
}

programAdminRoutes.post('/invoices/:id/refunds', asyncRoute(async (req, res) => {
  const result = await refundInstallment(req, 'invoice');
  res.status(result.statusCode || 201).json(result);
}));

programAdminRoutes.post('/entries/:id/refunds', asyncRoute(async (req, res) => {
  const result = await refundInstallment(req, 'entry');
  res.status(result.statusCode || 201).json(result);
}));

programAdminRoutes.get('/statements', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const entryId = typeof req.query.entryId === 'string' ? req.query.entryId.trim() : '';
  const reference = typeof req.query.reference === 'string' ? req.query.reference.trim() : '';
  if (!entryId && !reference) {
    throw new HttpError(400, 'Provide an entry ID or a payment reference.');
  }
  let entry = null;
  if (entryId) entry = await Entry.findById(entryId).catch(() => null);
  let referenceEntry = null;
  if (reference) {
    const payment = await Payment.findOne({ referenceNormalized: normalizeReference(reference) });
    if (payment) referenceEntry = await Entry.findById(payment.entry);
  }
  // When both are given they must identify the same entry; a mismatched
  // pair finds nothing rather than silently preferring one of them.
  if (entryId && reference) {
    if (!entry || !referenceEntry || !entry._id.equals(referenceEntry._id)) {
      throw new HttpError(404, 'No statement matches that entry ID and payment reference together.');
    }
  } else {
    entry = entry || referenceEntry;
  }
  if (!entry) throw new HttpError(404, 'No statement was found for that entry ID or payment reference.');
  res.json({ festival: serializeFestival(festival), statement: await statementFor(entry, festival.clock) });
}));

programAdminRoutes.get('/reports', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  await backfillInvoices(festival.clock);
  const organizerId = typeof req.query.organizerId === 'string' ? req.query.organizerId.trim() : '';
  const eventCode = typeof req.query.eventCode === 'string' ? req.query.eventCode.trim() : '';
  let events = await Event.find().populate('organizer', 'name');
  if (organizerId) {
    events = events.filter((event) => (event.organizer?._id || event.organizer).toString() === organizerId);
  }
  if (eventCode) events = events.filter((event) => event.code === eventCode);
  events.sort(compareCode);
  const summarize = async (eventList) => {
    const ids = eventList.map((event) => event._id);
    const entries = await Entry.find({ event: { $in: ids } });
    const counts = { confirmed: 0, waiting: 0, withdrawn: 0, expired: 0, total: entries.length };
    for (const entry of entries) counts[entry.status] += 1;
    const invoices = await Invoice.find({ event: { $in: ids } });
    const verifiedReceipts = invoices.reduce((acc, inv) => acc + inv.verifiedAmount, 0);
    const refundsPaid = invoices.reduce((acc, inv) => acc + inv.refundedAmount, 0);
    const refundsOutstanding = invoices.reduce((acc, inv) => acc + refundDue(inv), 0);
    return {
      entryCounts: counts,
      countsByStatus: counts,
      verifiedReceipts,
      refundsPaid,
      refundsOutstanding,
      netCashRetained: verifiedReceipts - refundsPaid,
    };
  };
  const byEvent = [];
  for (const event of events) {
    byEvent.push({
      eventCode: event.code,
      title: event.title,
      format: event.format,
      organizerId: (event.organizer?._id || event.organizer).toString(),
      organizerName: event.organizer?.name || '',
      cancelled: Boolean(event.cancelled),
      ...(await summarize([event])),
    });
  }
  const organizers = await User.find({ role: 'organizer' }).sort({ name: 1 });
  res.json({
    festival: serializeFestival(festival),
    filters: { organizerId: organizerId || null, eventCode: eventCode || null },
    organizers: organizers.map(publicUser),
    events: byEvent,
    totals: await summarize(events),
    ...(await summarize(events)),
  });
}));

programAdminRoutes.get('/audit', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const filter = {};
  if (req.query.eventCode) filter.eventCode = req.query.eventCode;
  if (req.query.action) filter.action = req.query.action;
  const limitParam = req.query.limit === undefined ? 1000 : Number(req.query.limit);
  const offsetParam = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isInteger(limitParam) || limitParam < 1 || limitParam > 5000) {
    throw new HttpError(400, 'Audit limit must be a whole number from 1 to 5000.');
  }
  if (!Number.isInteger(offsetParam) || offsetParam < 0) {
    throw new HttpError(400, 'Audit offset must be a whole number of 0 or more.');
  }
  const total = await AuditLog.countDocuments(filter);
  const logs = await AuditLog.find(filter).sort({ sequence: -1 })
    .skip(offsetParam).limit(limitParam);
  const actions = await AuditLog.distinct('action');
  res.json({
    festival: serializeFestival(festival),
    actions: actions.sort(),
    audit: logs.map(serializeAudit),
    entries: logs.map(serializeAudit),
    total,
    limit: limitParam,
    offset: offsetParam,
    hasMore: offsetParam + logs.length < total,
  });
}));

programAdminRoutes.get('/appeals', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const filter = {};
  if (req.query.eventCode) filter.eventCode = req.query.eventCode;
  if (req.query.status) filter.status = req.query.status;
  const appeals = await Appeal.find(filter).sort({ createdAtClock: -1 });
  const result = [];
  for (const appeal of appeals) {
    const latest = await latestRanking(appeal.event);
    result.push({
      ...serializeAppeal(appeal),
      latestRankingVersion: latest ? latest.version : null,
      superseded: latest ? latest.version > appeal.rankingVersionAtAppeal : false,
      ranking: serializeRanking(latest),
    });
  }
  res.json({ festival: serializeFestival(festival), appeals: result });
}));

programAdminRoutes.post('/appeals/:id/rule', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const clock = festival.clock;
    const appeal = await Appeal.findById(req.params.id).catch(() => null);
    if (!appeal) throw new HttpError(404, 'Appeal not found.');
    const decision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
    if (!['accepted', 'rejected', 'accept', 'reject'].includes(decision)) {
      throw new HttpError(400, 'Decision must be accepted or rejected.');
    }
    const accepted = decision.startsWith('accept');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const certifiedScore = body.certifiedScore === undefined || body.certifiedScore === null
      ? null : strictInteger(body.certifiedScore);
    if (certifiedScore !== null && Number.isNaN(certifiedScore)) {
      throw new HttpError(400, 'Certified score must be a whole number from 0 to 100 sent as a number.');
    }
    const currentVersionReviewed = body.currentVersionReviewed === undefined
      || body.currentVersionReviewed === null
      ? null : strictInteger(body.currentVersionReviewed);

    if (appeal.status !== 'pending') {
      const same = (appeal.status === 'accepted') === accepted
        && appeal.rulingReason === reason
        && (appeal.certifiedScore ?? null) === (accepted ? certifiedScore : null);
      if (same) {
        const ranking = await latestRanking(appeal.event);
        return { appeal: serializeAppeal(appeal), ranking: serializeRanking(ranking), repeated: true };
      }
      throw new HttpError(409, 'This appeal has already been ruled on.');
    }
    if (!reason) throw new HttpError(400, 'The administrator must give reasons for the ruling.');

    const event = await Event.findById(appeal.event);
    const latest = await latestRanking(appeal.event);
    if (!latest) throw new HttpError(409, 'Results have not been published for this competition.');
    // A decision based on a superseded ranking requires fresh review of
    // the current version.
    if (latest.version > appeal.rankingVersionAtAppeal
      && currentVersionReviewed !== latest.version) {
      throw conflictError(
        'The ranking has been superseded since this appeal; review the current version before ruling.',
        {
          superseded: true,
          currentVersion: latest.version,
          ranking: serializeRanking(latest),
        }
      );
    }
    if (currentVersionReviewed !== null
      && currentVersionReviewed !== latest.version) {
      throw conflictError(
        'The reviewed version is not the current ranking version.',
        { superseded: true, currentVersion: latest.version, ranking: serializeRanking(latest) }
      );
    }

    const before = { appeal: serializeAppeal(appeal), rankingVersion: latest.version };
    let newRanking = null;
    if (accepted) {
      if (!Number.isInteger(certifiedScore) || certifiedScore < 0 || certifiedScore > 100) {
        throw new HttpError(400, 'Certified score must be a whole number from 0 to 100.');
      }
      const row = latest.rows.find((r) => r.entry.equals(appeal.entry));
      if (!row) throw new HttpError(409, 'The appealing team is not ranked in the current version.');
      if (certifiedScore === row.averages[appeal.criterion]) {
        throw new HttpError(400, `Certified score must differ from the disputed ${CRITERION_LABEL[appeal.criterion]} average of ${row.averages[appeal.criterion]}.`);
      }
      appeal.status = 'accepted';
      appeal.certifiedScore = certifiedScore;
    } else {
      appeal.status = 'rejected';
      appeal.certifiedScore = null;
    }
    appeal.rulingReason = reason;
    appeal.ruledAt = clock;
    appeal.ruledBy = req.user._id;
    appeal.ruledByName = req.user.name;
    await appeal.save();

    if (accepted) {
      const created = await createRankingVersion(event, {
        actor: req.user, clock, source: 'appeal', appeal,
      });
      newRanking = created.ranking;
      appeal.resultingRankingVersion = newRanking.version;
      await appeal.save();
      // Notify the appellant and every member whose rank or displayed
      // score changed.
      const oldByEntry = new Map(latest.rows.map((row) => [row.entry.toString(), row]));
      const notifyIds = new Set([appeal.captain.toString()]);
      for (const row of newRanking.rows) {
        const old = oldByEntry.get(row.entry.toString());
        if (!old || old.rank !== row.rank || old.displayTotal !== row.displayTotal) {
          const entry = await Entry.findById(row.entry);
          if (entry) for (const memberId of entry.memberIds) notifyIds.add(memberId.toString());
        }
      }
      const appellantEntry = await Entry.findById(appeal.entry);
      if (appellantEntry) {
        for (const memberId of appellantEntry.memberIds) notifyIds.add(memberId.toString());
      }
      await notifyUsers([...notifyIds], {
        eventCode: event.code,
        action: 'appeal-accepted',
        message: `An appeal in ${event.code} was accepted. A new ranking (version ${newRanking.version}) has been published. Reason: ${reason}`,
        reason,
        entry: appellantEntry,
        date: clock,
      });
    } else {
      await notifyUsers([appeal.captain], {
        eventCode: event.code,
        action: 'appeal-rejected',
        message: `Your appeal in ${event.code} was rejected. Reason: ${reason} The ranking is unchanged.`,
        reason,
        date: clock,
      });
    }

    await audit({
      eventCode: event.code, action: 'appeal-ruled', actor: req.user, at: clock,
      before,
      after: {
        appeal: serializeAppeal(appeal),
        rankingVersion: newRanking ? newRanking.version : latest.version,
      },
    });
    return {
      appeal: serializeAppeal(appeal),
      ranking: serializeRanking(newRanking || latest),
      repeated: false,
    };
  });
  res.json(result);
}));

// --- Judge: assigned competitions, drafts, submissions ------------------------

export const programJudgeRoutes = Router();
programJudgeRoutes.use(requireAuth, requireRole('judge'));

async function judgeCompetition(req) {
  const event = await loadEvent(req.params.code);
  // A workshop records attendance without competitive scores: judge
  // evaluation routes reject non-competition events outright, even if
  // judges were somehow assigned before a format change.
  if (event.format !== 'Competition') {
    throw new HttpError(409, 'A workshop records attendance without competitive scores; judges evaluate competitions only.');
  }
  const allocation = await allocationForEvent(event._id);
  if (!allocation || !allocation.judges.some((id) => id.equals(req.user._id))) {
    throw new HttpError(403, 'You are not assigned to this competition.');
  }
  return { event, allocation };
}

async function judgePayload(req, event, allocation, festival) {
  const qualification = await qualificationFor(event);
  const evaluations = await Evaluation.find({ event: event._id, judge: req.user._id });
  const byEntry = new Map(evaluations.map((e) => [e.entry.toString(), e]));
  // A judge sees only eligible teams: no excluded rosters or reasons.
  const teams = qualification.eligible.map((q) => {
    const evaluation = byEntry.get(q.entry._id.toString());
    const submitted = currentScores(evaluation);
    return {
      entryId: q.entry._id.toString(),
      teamName: q.entry.teamName || '',
      captain: { id: q.entry.captain.toString(), name: q.entry.captainName },
      roster: q.entry.roster.map((member) => ({
        id: member.user.toString(), name: member.name,
      })),
      eligible: q.eligible,
      reasons: q.reasons,
      reason: q.reasons.join(' '),
      draft: evaluation?.draft
        ? {
          design: evaluation.draft.design,
          execution: evaluation.draft.execution,
          impact: evaluation.draft.impact,
        }
        : null,
      submitted: submitted
        ? { design: submitted.design, execution: submitted.execution, impact: submitted.impact }
        : null,
      versions: evaluation
        ? evaluation.versions.map((version) => ({
          scores: {
            design: version.scores.design,
            execution: version.scores.execution,
            impact: version.scores.impact,
          },
          author: version.authorName,
          at: version.at.toISOString(),
        }))
        : [],
    };
  });
  const eligibleTeams = teams.filter((team) => team.eligible);
  return {
    festival: serializeFestival(festival),
    event: await eventWithProgram(event, festival.clock, null),
    allocation: await serializeAllocation(allocation, event),
    attendanceStatus: qualification.attendanceStatus,
    attendanceFinal: qualification.final,
    published: Boolean(allocation.resultsPublishedAt),
    teams,
    eligibleTeams,
    progress: {
      eligible: eligibleTeams.length,
      submitted: eligibleTeams.filter((team) => team.submitted).length,
      drafts: eligibleTeams.filter((team) => team.draft && !team.submitted).length,
    },
  };
}

programJudgeRoutes.get('/competitions', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const allocations = await Allocation.find({ judges: req.user._id });
  const competitions = [];
  for (const allocation of allocations) {
    const event = await Event.findById(allocation.event).populate('organizer', 'name');
    if (!event || event.cancelled || event.format !== 'Competition') continue;
    const payload = await judgePayload(req, event, allocation, festival);
    competitions.push({
      event: payload.event,
      allocation: payload.allocation,
      attendanceStatus: payload.attendanceStatus,
      published: payload.published,
      progress: payload.progress,
    });
  }
  competitions.sort((a, b) => a.event.code.localeCompare(b.event.code));
  res.json({ festival: serializeFestival(festival), competitions });
}));

programJudgeRoutes.get('/competitions/:code', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const { event, allocation } = await judgeCompetition(req);
  res.json(await judgePayload(req, event, allocation, festival));
}));

function parseScores(body, { partial = false } = {}) {
  const source = body?.scores && typeof body.scores === 'object' ? body.scores : body || {};
  const scores = {};
  for (const criterion of CRITERIA) {
    const raw = source[criterion] ?? source[CRITERION_LABEL[criterion]];
    if (raw === undefined || raw === null || raw === '') {
      if (!partial) {
        throw new HttpError(400, `A submission requires all three scores; ${CRITERION_LABEL[criterion]} is missing.`);
      }
      scores[criterion] = null;
      continue;
    }
    const value = strictInteger(raw);
    if (Number.isNaN(value) || value < 0 || value > 100) {
      throw new HttpError(400, `${CRITERION_LABEL[criterion]} score must be a whole number from 0 to 100 sent as a number.`);
    }
    scores[criterion] = value;
  }
  return scores;
}

async function judgeEntry(req, event, allocation) {
  const entryId = req.body?.entryId;
  const entry = entryId ? await Entry.findById(entryId).catch(() => null) : null;
  if (!entry || !entry.event.equals(event._id)) {
    throw new HttpError(404, 'Team entry not found for this competition.');
  }
  if (allocation.resultsPublishedAt) {
    throw new HttpError(409, 'Results are published, so evaluations are locked.');
  }
  const qualification = await qualificationFor(event);
  if (!qualification.final) {
    throw new HttpError(409, 'Scores may be submitted only after attendance is final.');
  }
  const found = qualification.entries.find((q) => q.entry._id.equals(entry._id));
  if (!found || !found.eligible) {
    throw new HttpError(409, `This team is not eligible for evaluation.${found ? ` ${found.reasons.join(' ')}` : ''}`);
  }
  return entry;
}

programJudgeRoutes.put('/competitions/:code/draft', asyncRoute(async (req, res) => {
  const payload = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const { event, allocation } = await judgeCompetition(req);
    const entry = await judgeEntry(req, event, allocation);
    const scores = parseScores(req.body, { partial: true });
    let evaluation = await Evaluation.findOne({
      event: event._id, entry: entry._id, judge: req.user._id,
    });
    if (!evaluation) {
      evaluation = await Evaluation.create({
        event: event._id, eventCode: event.code, entry: entry._id,
        judge: req.user._id, draft: scores, draftUpdatedAt: festival.clock, versions: [],
      });
    } else {
      const merged = {
        design: evaluation.draft?.design ?? null,
        execution: evaluation.draft?.execution ?? null,
        impact: evaluation.draft?.impact ?? null,
      };
      for (const criterion of CRITERIA) {
        if (scores[criterion] !== null) merged[criterion] = scores[criterion];
      }
      evaluation.draft = merged;
      evaluation.draftUpdatedAt = festival.clock;
      await evaluation.save();
    }
    return judgePayload(req, event, allocation, festival);
  });
  res.json(payload);
}));

programJudgeRoutes.post('/competitions/:code/evaluations', asyncRoute(async (req, res) => {
  const payload = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const { event, allocation } = await judgeCompetition(req);
    const entry = await judgeEntry(req, event, allocation);
    const scores = parseScores(req.body);
    let evaluation = await Evaluation.findOne({
      event: event._id, entry: entry._id, judge: req.user._id,
    });
    const before = evaluation ? currentScores(evaluation) : null;
    // Identical resubmission is a no-op: no new version, no audit entry.
    if (before && CRITERIA.every((criterion) => before[criterion] === scores[criterion])) {
      if (evaluation.draft) {
        evaluation.draft = null;
        evaluation.draftUpdatedAt = null;
        await evaluation.save();
      }
      return judgePayload(req, event, allocation, festival);
    }
    if (!evaluation) {
      evaluation = await Evaluation.create({
        event: event._id, eventCode: event.code, entry: entry._id,
        judge: req.user._id, draft: null, versions: [],
      });
    }
    evaluation.versions.push({
      scores, author: req.user._id, authorName: req.user.name, at: festival.clock,
    });
    evaluation.draft = null;
    evaluation.draftUpdatedAt = null;
    await evaluation.save();
    // Unpublished scores stay private to their author, audit included.
    await audit({
      eventCode: event.code, action: 'evaluation-submitted', actor: req.user,
      at: festival.clock,
      before: before
        ? { entryId: entry._id.toString(), scores: 'redacted', version: evaluation.versions.length - 1 }
        : null,
      after: { entryId: entry._id.toString(), scores: 'redacted', version: evaluation.versions.length },
    });
    return judgePayload(req, event, allocation, festival);
  });
  res.json(payload);
}));
