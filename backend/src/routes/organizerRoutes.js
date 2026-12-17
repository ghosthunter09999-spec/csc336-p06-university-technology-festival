import { Router } from 'express';
import Event from '../models/Event.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  HttpError, serializeEvent, serializeFestival, eventState,
  validateEventFields, violatesP06, compareCode,
} from '../utils/festivalLogic.js';
import { asyncRoute, getFestival } from '../utils/helpers.js';

const router = Router();
router.use(requireAuth, requireRole('organizer'));

async function ownEvent(req) {
  const event = await Event.findOne({ code: req.params.code }).populate('organizer', 'name');
  if (!event) throw new HttpError(404, `No event with code ${req.params.code} was found.`);
  if (!event.organizer._id.equals(req.user._id)) {
    throw new HttpError(403, 'Only the owner may edit, publish or unpublish this event.');
  }
  return event;
}

async function assertP06(organizerId, candidate, excludeEventId = null) {
  if (candidate.format !== 'Competition') return; // Workshops are exempt.
  const others = await Event.find({
    organizer: organizerId,
    status: 'published',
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
  const counts = { Draft: 0, Upcoming: 0, Open: 0, Closed: 0 };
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
  res.json({
    festival: serializeFestival(festival),
    events: events.map((event) => serializeEvent(event, clock)),
  });
}));

router.post('/events', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const fields = validateEventFields(req.body || {}, festival);
  const existing = await Event.findOne({ code: fields.code });
  if (existing) throw new HttpError(409, `An event with code ${fields.code} already exists.`);
  const event = await Event.create({ ...fields, organizer: req.user._id, status: 'draft' });
  await event.populate('organizer', 'name');
  res.status(201).json({ event: serializeEvent(event, festival.clock) });
}));

router.put('/events/:code', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req);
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
  Object.assign(event, fields);
  await event.save();
  res.json({ event: serializeEvent(event, festival.clock) });
}));

router.post('/events/:code/publish', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req);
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
  res.json({ event: serializeEvent(event, festival.clock) });
}));

router.post('/events/:code/unpublish', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  const event = await ownEvent(req);
  if (event.status !== 'published') throw new HttpError(409, 'This event is not published.');
  if (!(festival.clock < event.opening)) {
    throw new HttpError(409, 'Unpublication is permitted only before opening.');
  }
  event.status = 'draft'; // Immediately releases its P06 place.
  await event.save();
  res.json({ event: serializeEvent(event, festival.clock) });
}));

export default router;
