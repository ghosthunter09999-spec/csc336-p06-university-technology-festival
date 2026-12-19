import { Router } from 'express';
import Event from '../models/Event.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  HttpError, serializeEvent, serializeFestival, eventState,
  validateEventFields, violatesP06, compareCode,
} from '../utils/festivalLogic.js';
import { asyncRoute, getFestival } from '../utils/helpers.js';
import { Entry } from '../models/Registration.js';
import {
  withRegistrationLock, registrationSummary, serializeEntry,
  comparePriority, blockingMembers, withdrawEntry,
} from '../utils/registration.js';
import {
  allocationForEvent, seatNeed, scheduleConflictsForEntry, statementFor,
} from '../utils/program.js';
import { Venue, Evaluation } from '../models/Program.js';

const router = Router();
router.use(requireAuth, requireRole('organizer'));

async function ownEvent(req, action = 'edit, publish or unpublish') {
  const event = await Event.findOne({ code: req.params.code }).populate('organizer', 'name');
  if (!event) throw new HttpError(404, `No event with code ${req.params.code} was found.`);
  if (!event.organizer._id.equals(req.user._id)) {
    throw new HttpError(403, `Only the owner may ${action} this event.`);
  }
  return event;
}

async function assertP06(organizerId, candidate, excludeEventId = null) {
  if (candidate.format !== 'Competition') return; // Workshops are exempt.
  const others = await Event.find({
    organizer: organizerId,
    status: 'published',
    cancelled: { $ne: true },
    format: 'Competition',
    ...(excludeEventId ? { _id: { $ne: excludeEventId } } : {}),
  });
  if (violatesP06(candidate, others)) {
    throw new HttpError(
      409,
      'P06 rule: at most two published Competitions of the same organizer may have registration windows open at any one time.'
    );
  }
}

router.get('/dashboard', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const owned = await Event.find({ organizer: req.user._id });
  const counts = { Draft: 0, Upcoming: 0, Open: 0, Closed: 0, Cancelled: 0 };
  for (const event of owned) counts[eventState(event, clock)] += 1;
  res.json({ festival: serializeFestival(festival), counts, total: owned.length });
}));

router.get('/events', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  let events = await Event.find({ organizer: req.user._id }).populate('organizer', 'name');
  if (search) {
    events = events.filter((event) =>
      event.title.toLowerCase().includes(search) || event.code.toLowerCase().includes(search));
  }
  events.sort(compareCode);
  const enriched = [];
  for (const event of events) {
    enriched.push({
      ...serializeEvent(event, clock),
      registration: await registrationSummary(event, null),
    });
  }
  res.json({
    festival: serializeFestival(festival),
    events: enriched,
  });
}));

router.post('/events', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
  const festival = await getFestival();
  const fields = validateEventFields(req.body || {}, festival);
  const existing = await Event.findOne({ code: fields.code });
  if (existing) throw new HttpError(409, `An event with code ${fields.code} already exists.`);
  const event = await Event.create({ ...fields, organizer: req.user._id, status: 'draft' });
  await event.populate('organizer', 'name');
  return { event: serializeEvent(event, festival.clock) };
  });
  res.status(201).json(result);
}));

router.put('/events/:code', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req);
  if (event.cancelled) {
    throw new HttpError(409, `${event.code} has been cancelled and cannot be reopened or edited.`);
  }
  const body = req.body || {};
  if (body.code !== undefined && body.code !== event.code) {
    throw new HttpError(400, 'Code is immutable and cannot be changed.');
  }
  const fields = validateEventFields({ ...body, code: event.code }, festival);
  const opened = event.status === 'published' && festival.clock >= event.opening;
  if (opened) {
    const unchanged =
      fields.format === event.format &&
      fields.capacity === event.capacity &&
      fields.fee === event.fee &&
      fields.opening.getTime() === event.opening.getTime() &&
      fields.closing.getTime() === event.closing.getTime();
    if (!unchanged) {
      throw new HttpError(409, 'After a published event opens, only title and description remain editable.');
    }
  }
  if (event.status === 'published') {
    // Reject edits that would violate P06, preserving the published record.
    await assertP06(req.user._id, fields, event._id);
  }
  const allocation = await allocationForEvent(event._id);
  // Format cannot change once judges are assigned or evaluations exist:
  // a workshop records attendance without competitive scores, so turning
  // a judged competition into a workshop (or vice versa) is rejected.
  if (fields.format !== event.format) {
    const evaluations = await Evaluation.countDocuments({ event: event._id });
    if ((allocation && allocation.judges.length > 0) || evaluations > 0) {
      throw new HttpError(409, 'Format cannot be changed after judges have been assigned or evaluations submitted; a workshop records attendance without competitive scores.');
    }
  }
  // A capacity (or format) increase that breaks an existing allocation's
  // seat need is rejected; a reduction preserves the allocation.
  if (allocation) {
    const venue = await Venue.findById(allocation.venue);
    const need = seatNeed({ format: fields.format, capacity: fields.capacity });
    if (venue && need > venue.seats) {
      throw new HttpError(409, `This change would need ${need} seats, but ${event.code} is allocated to ${venue.code} with ${venue.seats} seats. Move the session first.`);
    }
  }
  Object.assign(event, fields);
  await event.save();
  return { event: serializeEvent(event, festival.clock) };
  });
  res.json(result);
}));

router.post('/events/:code/publish', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req);
  if (event.cancelled) throw new HttpError(409, `${event.code} has been cancelled and cannot be reopened.`);
  if (event.status === 'published') throw new HttpError(409, 'This event is already published.');
  if (!(festival.clock < event.opening)) {
    throw new HttpError(409, 'Publication is permitted only before opening.');
  }
  // Re-validate against the current festival configuration.
  validateEventFields({
    code: event.code, title: event.title, description: event.description,
    format: event.format, capacity: event.capacity, fee: event.fee,
    opening: event.opening.toISOString(), closing: event.closing.toISOString(),
  }, festival);
  await assertP06(req.user._id, event, event._id);
  event.status = 'published';
  await event.save();
  if (!festival.datesLocked) {
    festival.datesLocked = true; // First publication locks the festival dates.
    await festival.save();
  }
  return { event: serializeEvent(event, festival.clock) };
  });
  res.json(result);
}));

router.post('/events/:code/unpublish', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req);
  if (event.cancelled) throw new HttpError(409, `${event.code} has been cancelled and cannot be reopened.`);
  if (event.status !== 'published') throw new HttpError(409, 'This event is not published.');
  if (!(festival.clock < event.opening)) {
    throw new HttpError(409, 'Unpublication is permitted only before opening.');
  }
  // An allocated event keeps its venue/session commitment: it cannot be
  // unpublished while an allocation exists.
  const allocation = await allocationForEvent(event._id);
  if (allocation) {
    throw new HttpError(409, `${event.code} is allocated to ${allocation.venueCode} on ${allocation.day}; an allocated event cannot be unpublished while its allocation exists.`);
  }
  event.status = 'draft'; // Immediately releases its P06 place.
  await event.save();
  return { event: serializeEvent(event, festival.clock) };
  });
  res.json(result);
}));


// Inspect own event: capacity, occupancy, vacancies, queue size, ordered
// claims, rosters, entry status and every member blocking a claim.
router.get('/events/:code/claims', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req, 'inspect claims for');
  const summary = await registrationSummary(event, null);
  const entries = await Entry.find({ event: event._id });
  const waiting = entries.filter((e) => e.status === 'waiting').sort(comparePriority);
  const confirmed = entries.filter((e) => e.status === 'confirmed').sort((a, b) => a.sequence - b.sequence);
  const history = entries
    .filter((e) => e.status === 'withdrawn' || e.status === 'expired')
    .sort((a, b) => a.sequence - b.sequence);
  const withBlockers = async (entry, position = null) => ({
    ...serializeEntry(entry),
    position,
    blockingMembers: entry.status === 'waiting' ? await blockingMembers(entry.roster) : [],
    scheduleConflicts: entry.status === 'waiting'
      ? await scheduleConflictsForEntry(entry, event) : [],
  });
  const waitingClaims = [];
  for (let i = 0; i < waiting.length; i += 1) waitingClaims.push(await withBlockers(waiting[i], i + 1));
  const confirmedClaims = [];
  for (const entry of confirmed) confirmedClaims.push(await withBlockers(entry));
  const historyClaims = [];
  for (const entry of history) historyClaims.push(await withBlockers(entry));
  res.json({
    festival: serializeFestival(festival),
    event: { ...serializeEvent(event, festival.clock), registration: summary },
    capacity: summary.capacity,
    occupancy: summary.occupancy,
    vacancies: summary.vacancies,
    queueSize: summary.queueSize,
    // Eligible waiting entries precede new applicants; waiting claims are
    // listed first, in P06 priority order.
    claims: [...waitingClaims, ...confirmedClaims, ...historyClaims],
    waiting: waitingClaims,
    confirmed: confirmedClaims,
    history: historyClaims,
  });
}));

// Event owner withdraws an active entry; a reason is required.
router.post('/events/:code/entries/:entryId/withdraw', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
    const festival = await getFestival();
    if (!festival) throw new HttpError(400, 'The festival must be configured first.');
    const event = await ownEvent(req, 'withdraw entries from');
    const entry = await Entry.findById(req.params.entryId).catch(() => null);
    if (!entry || !entry.event.equals(event._id)) throw new HttpError(404, 'Entry not found for this event.');
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (entry.status !== 'withdrawn' && !reason) {
      throw new HttpError(400, 'The event owner must give a reason to withdraw an entry.');
    }
    return withdrawEntry({ festival, entry, actor: req.user, reason, kind: 'organizer' });
  });
  res.json({
    entry: serializeEntry(result.entry),
    repeated: result.repeated,
    statement: result.entry.confirmedAt ? await statementFor(result.entry) : null,
  });
}));

export default router;
