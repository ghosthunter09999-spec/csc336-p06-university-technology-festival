// Pakistan time is UTC+05:00 year-round (no daylight saving).
export const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;

// Parse a date-time value. A bare "YYYY-MM-DDTHH:MM" value (from a
// datetime-local input) is interpreted as Pakistan wall-clock time.
// Values carrying an explicit offset/Z are honoured as instants.
// Returns a Date, or null when invalid / not at one-minute precision.
export function parseDateTime(value) {
  if (value instanceof Date) return isNaN(value) ? null : value;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const bare = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (bare) {
    const [, y, mo, d, h, mi, s] = bare;
    if (s && s !== '00') return null;
    const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi) - PKT_OFFSET_MS;
    const date = new Date(utc);
    // Reject overflowed components such as month 13 or hour 25.
    const back = new Date(utc + PKT_OFFSET_MS);
    if (
      back.getUTCFullYear() !== +y || back.getUTCMonth() !== +mo - 1 ||
      back.getUTCDate() !== +d || back.getUTCHours() !== +h ||
      back.getUTCMinutes() !== +mi
    ) return null;
    return date;
  }
  const date = new Date(text);
  if (isNaN(date)) return null;
  if (date.getUTCSeconds() !== 0 || date.getUTCMilliseconds() !== 0) return null;
  return date;
}

export function isValidDateString(value) {
  if (typeof value !== 'string') return false;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(+y, +mo - 1, +d));
  return date.getUTCFullYear() === +y && date.getUTCMonth() === +mo - 1 && date.getUTCDate() === +d;
}

// Instant of 00:00 Pakistan time on a YYYY-MM-DD date.
export function festivalStartInstant(firstDate) {
  const [y, mo, d] = firstDate.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d) - PKT_OFFSET_MS);
}

export function addDaysToDateString(dateString, days) {
  const [y, mo, d] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d + days));
  return date.toISOString().slice(0, 10);
}

// Pakistan wall-clock date (YYYY-MM-DD) for an instant.
export function pktDateString(instant) {
  return new Date(instant.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}
