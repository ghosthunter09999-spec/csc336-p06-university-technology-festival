import { parseDateTime, festivalStartInstant, addDaysToDateString, pktDateString } from './time.js';

export const PROFILE_ID = 'P06';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function eventState(event, clock) {
  if (event.cancelled) return 'Cancelled';
  if (event.status === 'draft') return 'Draft';
  const now = clock.getTime();
  if (now < event.opening.getTime()) return 'Upcoming';
  if (now < event.closing.getTime()) return 'Open';
  return 'Closed';
}

export function serializeEvent(event, clock) {
  const organizer = event.organizer;
  return {
    id: event._id.toString(),
    code: event.code,
    title: event.title,
    description: event.description,
    format: event.format,
    capacity: event.capacity,
    fee: event.fee,
    opening: event.opening.toISOString(),
    closing: event.closing.toISOString(),
    status: event.status,
    state: eventState(event, clock),
    cancelled: Boolean(event.cancelled),
    cancelledAt: event.cancelledAt ? event.cancelledAt.toISOString() : null,
    cancellationReason: event.cancellationReason || '',
    organizerId: (organizer?._id || organizer).toString(),
    organizerName: organizer?.name || '',
  };
}

export function serializeFestival(festival) {
  if (!festival) return null;
  return {
    title: festival.title,
    firstDate: festival.firstDate,
    dates: [festival.firstDate, addDaysToDateString(festival.firstDate, 1), addDaysToDateString(festival.firstDate, 2)],
    clock: festival.clock.toISOString(),
    datesLocked: festival.datesLocked,
    profileId: PROFILE_ID,
  };
}

// Validate raw event fields. Returns cleaned values or throws HttpError.
export function validateEventFields(body, festival) {
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!/^[A-Z0-9]+$/.test(code)) {
    throw new HttpError(400, 'Code must contain only uppercase English letters and digits.');
  }
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title) throw new HttpError(400, 'Title must not be blank.');
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (!description) throw new HttpError(400, 'Description must not be blank.');
  if (!['Workshop', 'Competition'].includes(body.format)) {
    throw new HttpError(400, 'Format must be Workshop or Competition.');
  }
  const capacity = Number(body.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 30) {
    throw new HttpError(400, 'Capacity must be a whole number from 1 to 30 entries.');
  }
  const fee = Number(body.fee);
  if (body.fee === '' || body.fee === null || body.fee === undefined || !Number.isInteger(fee) || fee < 0 || fee > 4000) {
    throw new HttpError(400, 'Entry fee must be a whole number from PKR 0 to 4,000.');
  }
  const opening = parseDateTime(body.opening);
  if (!opening) throw new HttpError(400, 'Opening must be a valid date and time with one-minute precision.');
  const closing = parseDateTime(body.closing);
  if (!closing) throw new HttpError(400, 'Closing must be a valid date and time with one-minute precision.');
  if (!(opening < closing)) throw new HttpError(400, 'Opening must precede closing.');
  // An event runs for at most three calendar days: if registration opens
  // on the 18th it must close by the 20th (Pakistan time).
  const lastClosingDate = addDaysToDateString(pktDateString(opening), 2);
  if (pktDateString(closing) > lastClosingDate) {
    throw new HttpError(400, 'An event must not be longer than 3 days: closing must be within 3 calendar days of opening.');
  }
  if (!festival) throw new HttpError(400, 'The festival must be configured before events can be created.');
  if (!(closing < festivalStartInstant(festival.firstDate))) {
    throw new HttpError(400, 'Closing must be strictly before 00:00 on the first festival date.');
  }
  return { code, title, description, format: body.format, capacity, fee, opening, closing };
}

// P06 constraint: among published Competitions of one organizer, at most two
// registration windows [opening, closing) may be open at any one instant,
// across the full calendar. Windows meeting exactly at a closing time do
// not overlap, so at a shared instant closings are processed before openings.
export function violatesP06(candidate, otherPublishedCompetitions) {
  const points = [];
  for (const interval of [candidate, ...otherPublishedCompetitions]) {
    points.push({ time: interval.opening.getTime(), delta: 1 });
    points.push({ time: interval.closing.getTime(), delta: -1 });
  }
  points.sort((a, b) => a.time - b.time || a.delta - b.delta);
  let open = 0;
  for (const point of points) {
    open += point.delta;
    if (open > 2) return true;
  }
  return false;
}

export function compareCode(a, b) {
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}
