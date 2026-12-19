import { Router } from 'express';
import Event from '../models/Event.js';
import Festival from '../models/Festival.js';
import User, { publicUser, ROLES } from '../models/User.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { HttpError, serializeFestival, serializeEvent, eventState, compareCode } from '../utils/festivalLogic.js';
import { asyncRoute, createUserAccount, getFestival } from '../utils/helpers.js';
import { parseDateTime, isValidDateString, festivalStartInstant } from '../utils/time.js';
import { withRegistrationLock, applyClosings } from '../utils/registration.js';

const router = Router();
router.use(requireAuth, requireRole('admin'));

router.get('/dashboard', asyncRoute(async (req, res) => {
  const festival = await getFestival();
  const clock = festival ? festival.clock : new Date(0);
  const users = await User.find();
  const accountTotals = { participant: 0, organizer: 0, admin: 0, judge: 0 };
  for (const user of users) accountTotals[user.role] += 1;
  const events = await Event.find().populate('organizer', 'name');
  const eventTotals = { Draft: 0, Upcoming: 0, Open: 0, Closed: 0, Cancelled: 0 };
  for (const event of events) eventTotals[eventState(event, clock)] += 1;
  const allEvents = events
    .slice()
    .sort((a, b) => compareCode(a, b))
    .map((event) => serializeEvent(event, clock));
  res.json({ festival: serializeFestival(festival), accountTotals, eventTotals, events: allEvents });
}));

// Configure the festival title, first date and (initially) the clock.
router.put('/festival', asyncRoute(async (req, res) => {
  const { title, firstDate, clock } = req.body || {};
  if (typeof title !== 'string' || !title.trim()) {
    throw new HttpError(400, 'Festival title must not be blank.');
  }
  if (!isValidDateString(firstDate)) {
    throw new HttpError(400, 'First date must be a valid date.');
  }
  let festival = await getFestival();
  let newClock = festival ? festival.clock : null;
  if (clock !== undefined && clock !== null && clock !== '') {
    const parsed = parseDateTime(clock);
    if (!parsed) {
      throw new HttpError(400, 'Festival clock must be a valid date and time with one-minute precision.');
    }
    if (festival && parsed.getTime() !== festival.clock.getTime()) {
      throw new HttpError(409, 'Use Advance Clock to move the stored clock to a later date and time.');
    }
    newClock = parsed;
  }
  if (!newClock) {
    throw new HttpError(400, 'An initial festival clock is required.');
  }
  if (festival && festival.datesLocked && firstDate !== festival.firstDate) {
    throw new HttpError(409, 'Festival dates are permanently locked after the first publication.');
  }
  if (!festival || firstDate !== festival.firstDate) {
    const start = festivalStartInstant(firstDate);
    const invalid = await Event.findOne({ closing: { $gte: start } });
    if (invalid) {
      throw new HttpError(
        409,
        `This change would invalidate event ${invalid.code}: closing must be strictly before 00:00 on the first festival date.`
      );
    }
  }
  if (!festival) {
    festival = await Festival.create({
      key: 'festival', title: title.trim(), firstDate, clock: newClock, datesLocked: false,
    });
  } else {
    festival.title = title.trim();
    festival.firstDate = firstDate;
    festival.clock = newClock;
    await festival.save();
  }
  res.json({ festival: serializeFestival(festival) });
}));

router.post('/advance-clock', asyncRoute(async (req, res) => {
  const parsed = parseDateTime(req.body?.clock);
  if (!parsed) {
    throw new HttpError(400, 'Clock must be a valid date and time with one-minute precision.');
  }
  // Read-check-save-apply all inside the registration lock, so a clock
  // advance can never interleave with an entry/team mutation on another
  // instance, and crossed closings are never skipped.
  const festival = await withRegistrationLock(async () => {
    const current = await getFestival();
    if (!current) throw new HttpError(400, 'The festival must be configured first.');
    if (!(parsed > current.clock)) {
      throw new HttpError(409, 'The stored clock advances only when a later date and time is selected.');
    }
    const oldClock = current.clock;
    current.clock = parsed;
    await current.save();
    // Every closing time crossed takes effect: outstanding invitations and
    // waiting entries expire, waiting teams unlock, confirmations stand.
    await applyClosings(oldClock, parsed);
    return current;
  });
  res.json({ festival: serializeFestival(festival) });
}));

router.get('/users', asyncRoute(async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const role = req.query.role || '';
  if (role && !ROLES.includes(role)) throw new HttpError(400, 'Role filter is not recognised.');
  let users = await User.find().sort({ name: 1 });
  users = users.filter((user) => {
    if (role && user.role !== role) return false;
    if (search && !user.name.toLowerCase().includes(search) && !user.email.includes(search)) return false;
    return true;
  });
  res.json({ users: users.map(publicUser) });
}));

// Admin creates organizer and judge accounts.
router.post('/users', asyncRoute(async (req, res) => {
  const { name, email, password, role } = req.body || {};
  if (!['organizer', 'judge'].includes(role)) {
    throw new HttpError(400, 'Role must be organizer or judge.');
  }
  const user = await createUserAccount({ name, email, password, role });
  res.status(201).json({ user: publicUser(user) });
}));

export default router;
