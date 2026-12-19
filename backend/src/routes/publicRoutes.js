import { Router } from 'express';
import Event from '../models/Event.js';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth.js';
import {
  HttpError, serializeEvent, serializeFestival, eventState, compareCode,
} from '../utils/festivalLogic.js';
import { asyncRoute, getFestival } from '../utils/helpers.js';
import { registrationSummary, enrichEvents } from '../utils/registration.js';
import { allocationForEvent, serializeAllocation } from '../utils/program.js';

const router = Router();
const PAGE_SIZE = 6;
const STATE_ORDER = { Closed: 0, Upcoming: 1, Open: 2 };

router.get('/home', optionalAuth, asyncRoute(async (req, res) => {
  const festival = await getFestival();
  if (!festival) {
    return res.json({ festival: null, totalPublishedEvents: 0, nextDeadlines: [] });
  }
  const published = await Event.find({ status: 'published', cancelled: { $ne: true } }).populate('organizer', 'name');
  const deadlineEvents = published
    .filter((event) => event.closing > festival.clock)
    .sort((a, b) => a.closing - b.closing || compareCode(a, b))
    .slice(0, 3);
  const nextDeadlines = await enrichEvents(deadlineEvents, festival.clock, req.user, serializeEvent);
  res.json({
    festival: serializeFestival(festival),
    totalPublishedEvents: published.length,
    nextDeadlines,
  });
}));

router.get('/events', optionalAuth, asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const format = req.query.format || '';
  const state = req.query.state || '';
  const sort = req.query.sort || 'default';
  if (format && !['Workshop', 'Competition'].includes(format)) {
    throw new HttpError(400, 'Format filter must be Workshop or Competition.');
  }
  if (state && !['Upcoming', 'Open', 'Closed'].includes(state)) {
    throw new HttpError(400, 'State filter must be Upcoming, Open or Closed.');
  }
  if (!['default', 'feeAsc', 'feeDesc', 'closingAsc', 'closingDesc'].includes(sort)) {
    throw new HttpError(400, 'Sort option is not recognised.');
  }
  let events = await Event.find({ status: 'published', cancelled: { $ne: true } }).populate('organizer', 'name');
  events = events.filter((event) => {
    if (search && !event.title.toLowerCase().includes(search)) return false;
    if (format && event.format !== format) return false;
    if (state && eventState(event, clock) !== state) return false;
    return true;
  });
  const byClosingThenCode = (a, b) => a.closing - b.closing || compareCode(a, b);
  if (sort === 'feeAsc') events.sort((a, b) => a.fee - b.fee || compareCode(a, b));
  else if (sort === 'feeDesc') events.sort((a, b) => b.fee - a.fee || compareCode(a, b));
  else if (sort === 'closingAsc') events.sort(byClosingThenCode);
  else if (sort === 'closingDesc') events.sort((a, b) => b.closing - a.closing || compareCode(a, b));
  else {
    events.sort((a, b) =>
      STATE_ORDER[eventState(a, clock)] - STATE_ORDER[eventState(b, clock)] ||
      byClosingThenCode(a, b));
  }
  const total = events.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  let page = parseInt(req.query.page, 10);
  if (!Number.isInteger(page) || page < 1) page = 1;
  if (page > totalPages) page = totalPages;
  const pageEvents = events.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  res.json({
    festival: serializeFestival(festival),
    events: await enrichEvents(pageEvents, clock, req.user, serializeEvent),
    total,
    page,
    totalPages,
    pageSize: PAGE_SIZE,
  });
}));

router.get('/events/:code', optionalAuth, asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const event = await Event.findOne({ code: req.params.code }).populate('organizer', 'name');
  if (!event) throw new HttpError(404, `No event with code ${req.params.code} was found.`);
  if (event.status === 'draft') {
    const isOwner = req.user && req.user._id.equals(event.organizer._id);
    const isAdmin = req.user && req.user.role === 'admin';
    if (!isOwner && !isAdmin) {
      throw new HttpError(403, 'Draft events are visible only to their owner and the administrator.');
    }
  }
  const registration = await registrationSummary(event, req.user);
  const allocation = event.cancelled ? null : await allocationForEvent(event._id);
  res.json({
    festival: serializeFestival(festival),
    event: {
      ...serializeEvent(event, clock),
      registration,
      remainingPlaces: registration.remainingPlaces,
      allocation: await serializeAllocation(allocation, event),
      unscheduled: !allocation && !event.cancelled && event.status === 'published',
      cancellation: event.cancelled ? {
        eventCode: event.code,
        cancelledAt: event.cancelledAt ? event.cancelledAt.toISOString() : null,
        reason: event.cancellationReason || '',
        cancelledByName: event.cancelledByName || '',
      } : null,
    },
  });
}));

export default router;
