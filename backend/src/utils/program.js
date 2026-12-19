import Event from '../models/Event.js';
import User from '../models/User.js';
import { Entry, Notice, Counter } from '../models/Registration.js';
import {
  Venue, Allocation, Invoice, Payment, RefundInstallment,
  Evaluation, RankingVersion, Appeal, AuditLog, IdempotencyRecord,
} from '../models/Program.js';
import { HttpError } from './festivalLogic.js';

// Task 3 (P06) program engine: invoices/payments/refunds, venue allocation
// conflicts, attendance/qualification, evaluations, rankings, audit and
// idempotency. This module deliberately does not import registration.js
// (registration imports it); notice creation is duplicated in miniature.

export const CRITERIA = ['design', 'execution', 'impact'];
export const CRITERION_LABEL = { design: 'Design', execution: 'Execution', impact: 'Impact' };
export const WEIGHTS = { design: 0.2, execution: 0.35, impact: 0.45 };

async function nextSequence(key) {
  const counter = await Counter.findOneAndUpdate(
    { key }, { $inc: { value: 1 } }, { upsert: true, new: true }
  );
  return counter.value;
}

export async function notifyUsers(recipientIds, {
  eventCode = '', action, message, teamName = '', reason = '', entry = null, date,
}) {
  const unique = [...new Map(recipientIds.map((id) => [id.toString(), id])).values()];
  for (const recipient of unique) {
    await Notice.create({
      recipient,
      eventCode,
      action,
      message,
      teamName,
      reason: reason || '',
      entry: entry ? entry._id : null,
      date,
      read: false,
      sequence: await nextSequence('notice'),
    });
  }
}

// --- Money (whole rupees, halves rounded up, integer arithmetic) -----------

export function chargeFor(fee, confirmedAt, event) {
  const midpoint = (event.opening.getTime() + event.closing.getTime()) / 2;
  if (confirmedAt && confirmedAt.getTime() < midpoint) {
    // 15% discount: round(fee * 0.85) halves up.
    return Math.floor((fee * 85 + 50) / 100);
  }
  return fee;
}

export function refundEntitlementFor(verifiedAmount, fractionPercent) {
  return Math.floor((verifiedAmount * fractionPercent + 50) / 100);
}

export function display2(value) {
  return Math.floor(value * 100 + 0.5 + 1e-9) / 100;
}

export function normalizeReference(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// --- Audit ------------------------------------------------------------------

export async function audit({ eventCode = '', action, actor = null, at, before = null, after = null }) {
  return AuditLog.create({
    eventCode,
    action,
    actor: actor ? actor._id : null,
    actorName: actor ? actor.name : 'System',
    at,
    before,
    after,
    sequence: await nextSequence('audit'),
  });
}

// Unpublished evaluation scores are private to their author: audit
// before/after values for evaluation actions never expose score values
// (also redacts rows written before this rule).
function redactEvaluationScores(value) {
  if (Array.isArray(value)) return value.map(redactEvaluationScores);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = key === 'scores' ? 'redacted' : redactEvaluationScores(val);
    }
    return out;
  }
  return value;
}

export function serializeAudit(log) {
  const redact = typeof log.action === 'string' && log.action.startsWith('evaluation');
  return {
    id: log._id.toString(),
    eventCode: log.eventCode,
    action: log.action,
    actor: log.actorName,
    actorId: log.actor ? log.actor.toString() : null,
    at: log.at.toISOString(),
    before: redact ? redactEvaluationScores(log.before ?? null) : (log.before ?? null),
    after: redact ? redactEvaluationScores(log.after ?? null) : (log.after ?? null),
  };
}

// --- Idempotency ------------------------------------------------------------
// Identical retry (same key, operation and payload) returns the recorded
// outcome; reusing a key for a different operation/payload is rejected.

export async function checkIdempotency(key, operation, fingerprint) {
  if (!key) return null;
  const record = await IdempotencyRecord.findOne({ key });
  if (!record) return null;
  if (record.operation !== operation || record.fingerprint !== fingerprint) {
    throw new HttpError(409, 'This idempotency key was already used for a different operation.');
  }
  return record;
}

export async function saveIdempotency(key, operation, fingerprint, result, statusCode = 200) {
  if (!key) return;
  try {
    await IdempotencyRecord.create({ key, operation, fingerprint, result, statusCode });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
}

export function idempotencyKeyOf(body) {
  const key = body?.idempotencyKey;
  return typeof key === 'string' && key.trim() ? key.trim() : null;
}

// --- Invoices ---------------------------------------------------------------

export function invoiceBalance(invoice) {
  if (!invoice || invoice.status === 'void') return 0;
  return Math.max(0, invoice.charge - invoice.verifiedAmount);
}

export function refundDue(invoice) {
  if (!invoice) return 0;
  return Math.max(0, invoice.refundEntitlement - invoice.refundedAmount);
}

// One invoice per entry that has ever been confirmed, including entries
// confirmed before the program was released (lazy backfill). The discount
// is decided by the original confirmation time. The unique entry index
// means simultaneous backfills create exactly one invoice.
export async function ensureInvoice(entry, event = null, clock = null) {
  if (!entry.confirmedAt) return null;
  const ev = event || (await Event.findById(entry.event));
  if (!ev) return null;
  // A backfilled invoice for a withdrawn entry or a cancelled event is
  // void from the start: no balance is due and no payment may be taken.
  const voidEntry = entry.status !== 'confirmed' || Boolean(ev.cancelled);
  const existing = await Invoice.findOne({ entry: entry._id });
  if (existing) {
    if (voidEntry && existing.status !== 'void') {
      existing.status = 'void';
      await existing.save();
    }
    return existing;
  }
  const charge = chargeFor(ev.fee, entry.confirmedAt, ev);
  let invoice;
  try {
    invoice = await Invoice.create({
      entry: entry._id,
      event: ev._id,
      eventCode: ev.code,
      payer: entry.captain,
      payerName: entry.captainName,
      originalFee: ev.fee,
      discount: ev.fee - charge,
      charge,
      status: voidEntry ? 'void' : (charge === 0 ? 'settled' : 'outstanding'),
      verifiedAmount: 0,
      refundEntitlement: 0,
      refundedAmount: 0,
      createdAtClock: clock || entry.confirmedAt,
    });
  } catch (err) {
    // A simultaneous backfill won the unique-index race: return its
    // invoice and audit nothing, so invoice-created is never duplicated.
    if (err.code === 11000) {
      const raced = await Invoice.findOne({ entry: entry._id });
      if (raced) {
        if (voidEntry && raced.status !== 'void') {
          raced.status = 'void';
          await raced.save();
        }
        return raced;
      }
    }
    throw err;
  }
  // Audit only an actual insert (this branch).
  await audit({
    eventCode: ev.code,
    action: 'invoice-created',
    actor: null, // automated: System
    at: clock || entry.confirmedAt,
    after: {
      entryId: entry._id.toString(), originalFee: invoice.originalFee,
      discount: invoice.discount, charge: invoice.charge, status: invoice.status,
    },
  });
  return invoice;
}

export async function backfillInvoices(clock = null) {
  const entries = await Entry.find({ confirmedAt: { $ne: null } });
  let created = 0;
  for (const entry of entries) {
    const before = await Invoice.exists({ entry: entry._id });
    await ensureInvoice(entry, null, clock);
    if (!before) created += 1;
  }
  return created;
}

export function serializeInvoice(invoice) {
  if (!invoice) return null;
  return {
    id: invoice._id.toString(),
    entryId: invoice.entry.toString(),
    eventCode: invoice.eventCode,
    payerId: invoice.payer.toString(),
    payerName: invoice.payerName || '',
    originalFee: invoice.originalFee,
    discount: invoice.discount,
    charge: invoice.charge,
    verifiedAmount: invoice.verifiedAmount,
    balance: invoiceBalance(invoice),
    status: invoice.status,
    refundEntitlement: invoice.refundEntitlement,
    refundedAmount: invoice.refundedAmount,
    refundDue: refundDue(invoice),
  };
}

export function serializePayment(payment) {
  return {
    id: payment._id.toString(),
    entryId: payment.entry.toString(),
    invoiceId: payment.invoice.toString(),
    eventCode: payment.eventCode,
    reference: payment.reference,
    amount: payment.amount,
    status: payment.status,
    rejectionReason: payment.rejectionReason || '',
    submittedBy: payment.submittedBy.toString(),
    submittedByName: payment.submittedByName || '',
    submittedAt: payment.submittedAt.toISOString(),
    decidedAt: payment.decidedAt ? payment.decidedAt.toISOString() : null,
    decidedByName: payment.decidedByName || '',
    verifiedBeforeCancellation: Boolean(payment.verifiedBeforeCancellation),
    pendingAtCancellation: Boolean(payment.pendingAtCancellation),
  };
}

export function serializeRefund(refund) {
  return {
    id: refund._id.toString(),
    entryId: refund.entry.toString(),
    invoiceId: refund.invoice.toString(),
    eventCode: refund.eventCode,
    transactionId: refund.transactionId,
    amount: refund.amount,
    actorName: refund.actorName || '',
    at: refund.at.toISOString(),
  };
}

export function serializeEntryBrief(entry) {
  return {
    id: entry._id.toString(),
    entryId: entry._id.toString(),
    eventCode: entry.eventCode,
    format: entry.format,
    teamId: entry.team ? entry.team.toString() : null,
    teamName: entry.teamName || '',
    captain: { id: entry.captain.toString(), name: entry.captainName },
    roster: entry.roster.map((member) => ({
      id: member.user.toString(),
      name: member.name,
      email: member.email,
      academicDivision: member.academicDivision || '',
    })),
    division: entry.division,
    status: entry.status,
    submittedAt: entry.submittedAt.toISOString(),
    confirmedAt: entry.confirmedAt ? entry.confirmedAt.toISOString() : null,
    withdrawnAt: entry.withdrawnAt ? entry.withdrawnAt.toISOString() : null,
    withdrawReason: entry.withdrawReason || '',
    sequence: entry.sequence,
  };
}

// Full participant/admin statement for one entry (backfills the invoice).
export async function statementFor(entry, clock = null) {
  const event = await Event.findById(entry.event).populate('organizer', 'name');
  const invoice = await ensureInvoice(entry, event, clock);
  const [payments, refunds] = invoice
    ? await Promise.all([
      Payment.find({ entry: entry._id }).sort({ submittedAt: 1, createdAt: 1 }),
      RefundInstallment.find({ entry: entry._id }).sort({ at: 1, createdAt: 1 }),
    ])
    : [[], []];
  const inv = serializeInvoice(invoice);
  return {
    entry: serializeEntryBrief(entry),
    event: event ? {
      code: event.code, title: event.title, format: event.format, fee: event.fee,
      cancelled: Boolean(event.cancelled),
      organizerId: (event.organizer?._id || event.organizer).toString(),
      organizerName: event.organizer?.name || '',
    } : null,
    invoice: inv,
    // Flat aliases for convenience.
    originalFee: inv ? inv.originalFee : null,
    discount: inv ? inv.discount : null,
    charge: inv ? inv.charge : null,
    verifiedAmount: inv ? inv.verifiedAmount : 0,
    balance: inv ? inv.balance : 0,
    refundEntitlement: inv ? inv.refundEntitlement : 0,
    refundedAmount: inv ? inv.refundedAmount : 0,
    refundDue: inv ? inv.refundDue : 0,
    payments: payments.map(serializePayment),
    refundInstallments: refunds.map(serializeRefund),
    installments: refunds.map(serializeRefund),
  };
}

// Withdrawal finance: void outstanding balance + pending submission and set
// the refund entitlement (80% voluntary, 100% organizer, halves up).
export async function applyWithdrawalFinance(entry, kind, clock, actor) {
  // Capture the before-snapshot before anything voids the invoice:
  // ensureInvoice converts a withdrawn entry's invoice to void, so
  // reading it afterwards would record an already-void "before".
  const existing = await Invoice.findOne({ entry: entry._id });
  const before = existing ? serializeInvoice(existing) : null;
  const invoice = await ensureInvoice(entry, null, clock);
  if (!invoice) return null;
  const pending = await Payment.find({ entry: entry._id, status: 'pending' });
  for (const payment of pending) {
    payment.status = 'void';
    payment.decidedAt = clock;
    await payment.save();
    await audit({
      eventCode: entry.eventCode, action: 'payment-voided', actor, at: clock,
      before: { paymentId: payment._id.toString(), reference: payment.reference, status: 'pending' },
      after: { paymentId: payment._id.toString(), reference: payment.reference, status: 'void', reason: 'withdrawal' },
    });
  }
  invoice.refundEntitlement = refundEntitlementFor(
    invoice.verifiedAmount, kind === 'organizer' ? 100 : 80
  );
  invoice.status = 'void';
  await invoice.save();
  await audit({
    eventCode: entry.eventCode, action: 'entry-withdrawn', actor, at: clock,
    before,
    after: { ...serializeInvoice(invoice), withdrawalKind: kind },
  });
  return invoice;
}

// --- Venues and allocations -------------------------------------------------

export function seatNeed(event) {
  return event.format === 'Competition' ? 5 * event.capacity : event.capacity;
}

export function serializeVenue(venue, extra = {}) {
  return {
    id: venue._id.toString(),
    code: venue.code,
    name: venue.name,
    seats: venue.seats,
    ...extra,
  };
}

export function minutesToTime(minutes) {
  const h = String(Math.floor(minutes / 60)).padStart(2, '0');
  const m = String(minutes % 60).padStart(2, '0');
  return `${h}:${m}`;
}

// Accept strict "HH:MM" (two-digit hour and minute, minute 00-59) or
// whole minutes after midnight as a number. "16:90" or "9:00" is invalid;
// validateSession additionally requires :00/:30 within 09:00-18:00.
export function parseSessionTime(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string') {
    const m = value.trim().match(/^([0-9]{2}):([0-9]{2})$/);
    if (m && Number(m[1]) <= 23 && Number(m[2]) <= 59) {
      return Number(m[1]) * 60 + Number(m[2]);
    }
  }
  return null;
}

export function validateSession(day, start, end, festival) {
  const days = [festival.firstDate];
  // Festival runs three days.
  const [y, mo, d] = festival.firstDate.split('-').map(Number);
  for (let i = 1; i < 3; i += 1) {
    days.push(new Date(Date.UTC(y, mo - 1, d + i)).toISOString().slice(0, 10));
  }
  if (!days.includes(day)) {
    throw new HttpError(400, `Day must be one of the festival days: ${days.join(', ')}.`);
  }
  if (start === null || end === null) {
    throw new HttpError(400, 'Session start and end must be given as HH:MM times.');
  }
  for (const [label, value] of [['Start', start], ['End', end]]) {
    if (value < 9 * 60 || value > 18 * 60 || value % 30 !== 0) {
      throw new HttpError(400, `${label} must be on the hour or half hour between 09:00 and 18:00 Pakistan time.`);
    }
  }
  if (!(end > start)) {
    throw new HttpError(400, 'Session must have positive duration: end must be after start.');
  }
}

export async function allocationForEvent(eventId) {
  return Allocation.findOne({ event: eventId });
}

export async function serializeAllocation(allocation, event = null) {
  if (!allocation) return null;
  const [venue, judges] = await Promise.all([
    Venue.findById(allocation.venue),
    User.find({ _id: { $in: allocation.judges } }),
  ]);
  const judgeById = new Map(judges.map((j) => [j._id.toString(), j]));
  return {
    id: allocation._id.toString(),
    eventCode: allocation.eventCode,
    venue: venue ? serializeVenue(venue) : { id: allocation.venue.toString(), code: allocation.venueCode, name: '', seats: null },
    venueId: allocation.venue.toString(),
    venueCode: allocation.venueCode,
    day: allocation.day,
    start: minutesToTime(allocation.startMinutes),
    end: minutesToTime(allocation.endMinutes),
    startMinutes: allocation.startMinutes,
    endMinutes: allocation.endMinutes,
    version: allocation.version,
    seatNeed: event ? seatNeed(event) : null,
    // Judge names only: emails never appear in allocation/program payloads.
    judges: allocation.judges.map((id) => {
      const judge = judgeById.get(id.toString());
      return judge
        ? { id: judge._id.toString(), name: judge.name }
        : { id: id.toString(), name: '' };
    }),
    attendance: {
      status: allocation.attendanceStatus,
      openedAt: allocation.attendanceOpenedAt ? allocation.attendanceOpenedAt.toISOString() : null,
      finalizedAt: allocation.attendanceFinalizedAt ? allocation.attendanceFinalizedAt.toISOString() : null,
    },
    resultsPublishedAt: allocation.resultsPublishedAt
      ? allocation.resultsPublishedAt.toISOString() : null,
  };
}

export function sessionsOverlap(a, b) {
  return a.day === b.day && a.startMinutes < b.endMinutes && b.startMinutes < a.endMinutes;
}

async function overlappingAllocations(eventId, day, startMinutes, endMinutes) {
  const all = await Allocation.find({ event: { $ne: eventId }, day });
  return all.filter((alloc) => sessionsOverlap(
    { day, startMinutes, endMinutes }, alloc
  ));
}

// Conflicts for placing `event` at venue/day/time with `judgeIds` assigned.
// Identifies affected records without exposing another event's roster:
// a participant conflict names the member of THIS event + other event code.
export async function allocationConflicts({ event, venue, day, startMinutes, endMinutes, judgeIds = [] }) {
  const conflicts = [];
  if (venue && venue.seats < seatNeed(event)) {
    conflicts.push({
      type: 'seats',
      eventCode: event.code,
      venueCode: venue.code,
      seats: venue.seats,
      seatNeed: seatNeed(event),
      message: `Venue ${venue.code} has ${venue.seats} seats but ${event.code} needs ${seatNeed(event)}.`,
    });
  }
  const others = await overlappingAllocations(event._id, day, startMinutes, endMinutes);
  if (others.length === 0) return conflicts;
  const myConfirmed = await Entry.find({ event: event._id, status: 'confirmed' });
  const myMembers = new Map();
  for (const entry of myConfirmed) {
    for (const member of entry.roster) myMembers.set(member.user.toString(), member.name);
  }
  const judgeSet = new Set(judgeIds.map((id) => id.toString()));
  const judgeNames = new Map();
  if (judgeSet.size) {
    for (const judge of await User.find({ _id: { $in: [...judgeSet] } })) {
      judgeNames.set(judge._id.toString(), judge.name);
    }
  }
  for (const other of others) {
    const base = {
      eventCode: other.eventCode,
      venueCode: other.venueCode,
      day: other.day,
      start: minutesToTime(other.startMinutes),
      end: minutesToTime(other.endMinutes),
    };
    if (venue && other.venue.equals(venue._id)) {
      conflicts.push({
        type: 'venue', ...base,
        message: `Venue ${other.venueCode} is already booked by ${other.eventCode} on ${other.day} ${base.start}-${base.end}.`,
      });
    }
    if (myMembers.size) {
      const otherConfirmed = await Entry.find({ event: other.event, status: 'confirmed' });
      const reported = new Set();
      for (const entry of otherConfirmed) {
        for (const memberId of entry.memberIds) {
          const key = memberId.toString();
          if (myMembers.has(key) && !reported.has(key)) {
            reported.add(key);
            conflicts.push({
              type: 'participant', ...base,
              memberId: key,
              memberName: myMembers.get(key),
              message: `${myMembers.get(key)} is confirmed in ${other.eventCode}, which overlaps this session.`,
            });
          }
        }
      }
    }
    for (const judgeId of other.judges) {
      if (judgeSet.has(judgeId.toString())) {
        conflicts.push({
          type: 'judge', ...base,
          judgeId: judgeId.toString(),
          judgeName: judgeNames.get(judgeId.toString()) || '',
          message: `Judge ${judgeNames.get(judgeId.toString()) || ''} is assigned to ${other.eventCode}, which overlaps this session.`,
        });
      }
    }
  }
  return conflicts;
}

// Schedule conflicts that would prevent confirming `entry` in `event`:
// a roster member already confirmed in an overlapping scheduled event.
// Unscheduled events never conflict.
export async function scheduleConflictsForEntry(entry, event) {
  const allocation = await allocationForEvent(event._id);
  if (!allocation) return [];
  const conflicts = [];
  const others = await overlappingAllocations(
    event._id, allocation.day, allocation.startMinutes, allocation.endMinutes
  );
  if (others.length === 0) return conflicts;
  const rosterById = new Map(entry.roster.map((m) => [m.user.toString(), m.name]));
  for (const other of others) {
    const otherConfirmed = await Entry.find({
      event: other.event, status: 'confirmed', memberIds: { $in: entry.memberIds },
    });
    const reported = new Set();
    for (const otherEntry of otherConfirmed) {
      for (const memberId of otherEntry.memberIds) {
        const key = memberId.toString();
        if (rosterById.has(key) && !reported.has(key)) {
          reported.add(key);
          conflicts.push({
            type: 'participant',
            memberId: key,
            memberName: rosterById.get(key),
            eventCode: other.eventCode,
            day: other.day,
            start: minutesToTime(other.startMinutes),
            end: minutesToTime(other.endMinutes),
            message: `${rosterById.get(key)} is confirmed in ${other.eventCode}, which overlaps ${event.code}.`,
          });
        }
      }
    }
  }
  return conflicts;
}

export async function remainingPlaces(event) {
  const occupancy = await Entry.countDocuments({ event: event._id, status: 'confirmed' });
  return {
    capacity: event.capacity,
    occupancy,
    remainingPlaces: Math.max(0, event.capacity - occupancy),
    vacancies: Math.max(0, event.capacity - occupancy),
  };
}

// --- Attendance and qualification -------------------------------------------

// Qualification per confirmed entry once attendance is final: captain
// present and at least 75% of the roster present (headcount rounded up,
// captain counted once).
export async function qualificationFor(event) {
  const allocation = await allocationForEvent(event._id);
  const confirmed = await Entry.find({ event: event._id, status: 'confirmed' })
    .sort({ sequence: 1 });
  const decisions = new Map();
  if (allocation) {
    for (const d of allocation.attendanceDecisions) {
      decisions.set(`${d.entry.toString()}:${d.user.toString()}`, d.present);
    }
  }
  const final = Boolean(allocation && allocation.attendanceStatus === 'final');
  const entries = confirmed.map((entry) => {
    const rosterSize = entry.roster.length;
    const required = Math.ceil(0.75 * rosterSize);
    let presentCount = 0;
    for (const member of entry.roster) {
      if (decisions.get(`${entry._id.toString()}:${member.user.toString()}`) === true) {
        presentCount += 1;
      }
    }
    const captainPresent = decisions.get(
      `${entry._id.toString()}:${entry.captain.toString()}`
    ) === true;
    const reasons = [];
    if (!final) reasons.push('Attendance is not final yet.');
    else {
      if (!captainPresent) reasons.push('The captain was not present.');
      if (presentCount < required) {
        reasons.push(`Only ${presentCount} of ${rosterSize} roster members were present; at least ${required} (75%) are required.`);
      }
    }
    return {
      entry,
      rosterSize,
      presentCount,
      requiredPresent: required,
      captainPresent,
      eligible: final && captainPresent && presentCount >= required,
      // Excluded only once attendance is final; before that a team is
      // neither eligible nor excluded.
      excluded: final && !(captainPresent && presentCount >= required),
      reasons,
    };
  });
  return {
    allocation,
    attendanceStatus: allocation ? allocation.attendanceStatus : 'not-open',
    final,
    entries,
    eligible: entries.filter((e) => e.eligible),
    excluded: entries.filter((e) => final && !e.eligible),
  };
}

export function serializeQualification(q) {
  return {
    entryId: q.entry._id.toString(),
    teamName: q.entry.teamName || '',
    captain: { id: q.entry.captain.toString(), name: q.entry.captainName },
    rosterSize: q.rosterSize,
    presentCount: q.presentCount,
    requiredPresent: q.requiredPresent,
    captainPresent: q.captainPresent,
    eligible: q.eligible,
    excluded: Boolean(q.excluded),
    reasons: q.reasons,
    reason: q.reasons.join(' '),
  };
}

// --- Evaluations and rankings ------------------------------------------------

// Integer-exact ranking arithmetic. Each criterion average is sum/3 with
// an integer sum (a certified override score s counts as sum 3s), so the
// weighted total is (20*designSum + 35*executionSum + 45*impactSum) / 300
// exactly. Sorting compares integer numerators, never floats; display
// values are two decimals, halves rounded up, computed in integers.
export function rankingArithmetic(sums) {
  const totalNumerator = 20 * sums.design + 35 * sums.execution + 45 * sums.impact;
  const displayAverage = (sum) => Math.floor((200 * sum + 3) / 6) / 100;
  return {
    averages: {
      design: sums.design / 3,
      execution: sums.execution / 3,
      impact: sums.impact / 3,
    },
    displayAverages: {
      design: displayAverage(sums.design),
      execution: displayAverage(sums.execution),
      impact: displayAverage(sums.impact),
    },
    totalNumerator,
    total: totalNumerator / 300,
    displayTotal: Math.floor((2 * totalNumerator + 3) / 6) / 100,
  };
}

export function currentScores(evaluation) {
  if (!evaluation || evaluation.versions.length === 0) return null;
  return evaluation.versions[evaluation.versions.length - 1].scores;
}

export async function evaluationsComplete(event, eligibleEntries, judgeIds) {
  const evaluations = await Evaluation.find({ event: event._id });
  const byKey = new Map(evaluations.map((e) => [`${e.entry.toString()}:${e.judge.toString()}`, e]));
  const progress = eligibleEntries.map((entry) => {
    let submitted = 0;
    for (const judgeId of judgeIds) {
      const evaluation = byKey.get(`${entry._id.toString()}:${judgeId.toString()}`);
      if (evaluation && evaluation.versions.length > 0) submitted += 1;
    }
    return { entry, submittedCount: submitted, requiredCount: judgeIds.length };
  });
  return {
    progress,
    complete: judgeIds.length === 3
      && eligibleEntries.length > 0
      && progress.every((p) => p.submittedCount === 3),
  };
}

// Compute ranking rows from current submitted evaluations, applying
// certified-score overrides from accepted appeals. Throws 409 when any
// eligible team lacks three submitted evaluations.
export async function computeRankingRows(event) {
  const allocation = await allocationForEvent(event._id);
  const qualification = await qualificationFor(event);
  const eligible = qualification.eligible.map((q) => q.entry);
  if (!allocation || allocation.judges.length !== 3) {
    throw new HttpError(409, 'Three judges must be assigned before results can be computed.');
  }
  const { complete } = await evaluationsComplete(event, eligible, allocation.judges);
  if (eligible.length === 0) {
    throw new HttpError(409, 'At least one team must qualify before results can be published.');
  }
  if (!complete) {
    throw new HttpError(409, 'Every eligible team must have three submitted evaluations before results can be published.');
  }
  const evaluations = await Evaluation.find({ event: event._id });
  const byKey = new Map(evaluations.map((e) => [`${e.entry.toString()}:${e.judge.toString()}`, e]));
  const acceptedAppeals = await Appeal.find({ event: event._id, status: 'accepted' });
  const overrides = new Map(
    acceptedAppeals.map((a) => [`${a.entry.toString()}:${a.criterion}`, a.certifiedScore])
  );
  const rows = eligible.map((entry) => {
    const sums = {};
    for (const criterion of CRITERIA) {
      const override = overrides.get(`${entry._id.toString()}:${criterion}`);
      if (override !== undefined && override !== null) {
        sums[criterion] = override * 3;
      } else {
        let sum = 0;
        for (const judgeId of allocation.judges) {
          sum += currentScores(byKey.get(`${entry._id.toString()}:${judgeId.toString()}`))[criterion];
        }
        sums[criterion] = sum;
      }
    }
    const arithmetic = rankingArithmetic(sums);
    return {
      entry: entry._id,
      entrySequence: entry.sequence,
      teamName: entry.teamName || '',
      captain: entry.captain,
      captainName: entry.captainName,
      averages: arithmetic.averages,
      displayAverages: arithmetic.displayAverages,
      total: arithmetic.total,
      displayTotal: arithmetic.displayTotal,
      rank: 0,
      _totalNumerator: arithmetic.totalNumerator,
      _impactSum: sums.impact,
      _entry: entry,
    };
  });
  // Descending unrounded total (integer numerator), then higher Impact
  // average (integer sum), then earlier original entry submission order.
  rows.sort((a, b) =>
    b._totalNumerator - a._totalNumerator
    || b._impactSum - a._impactSum
    || a.entrySequence - b.entrySequence);
  rows.forEach((row, index) => { row.rank = index + 1; });
  return { rows, qualification, allocation };
}

export function serializeRankingRow(row) {
  return {
    entryId: row.entry.toString(),
    teamName: row.teamName || '',
    captain: { id: row.captain.toString(), name: row.captainName || '' },
    averages: {
      design: row.averages.design,
      execution: row.averages.execution,
      impact: row.averages.impact,
    },
    displayAverages: {
      design: row.displayAverages.design,
      execution: row.displayAverages.execution,
      impact: row.displayAverages.impact,
    },
    total: row.total,
    score: row.displayTotal,
    displayTotal: row.displayTotal,
    rank: row.rank,
  };
}

export function serializeRanking(ranking) {
  if (!ranking) return null;
  return {
    eventCode: ranking.eventCode,
    version: ranking.version,
    publishedAt: ranking.publishedAt.toISOString(),
    publishedByName: ranking.publishedByName || '',
    source: ranking.source,
    rows: ranking.rows.map(serializeRankingRow),
  };
}

export async function latestRanking(eventId) {
  return RankingVersion.findOne({ event: eventId }).sort({ version: -1 });
}

// Create the next immutable ranking version. Caller notifies.
export async function createRankingVersion(event, { actor, clock, source = 'publication', appeal = null }) {
  const { rows, allocation } = await computeRankingRows(event);
  const previous = await latestRanking(event._id);
  const version = previous ? previous.version + 1 : 1;
  const ranking = await RankingVersion.create({
    event: event._id,
    eventCode: event.code,
    version,
    rows: rows.map(({ _entry, _totalNumerator, _impactSum, ...row }) => row),
    publishedAt: clock,
    publishedBy: actor ? actor._id : null,
    publishedByName: actor ? actor.name : 'System',
    source,
    appeal: appeal ? appeal._id : null,
  });
  if (!allocation.resultsPublishedAt) {
    allocation.resultsPublishedAt = clock;
    await allocation.save();
  }
  await audit({
    eventCode: event.code,
    action: 'results-published',
    actor,
    at: clock,
    before: previous ? { version: previous.version } : null,
    after: { version, source, rows: ranking.rows.map(serializeRankingRow) },
  });
  return { ranking, previous, rows };
}

export function serializeAppeal(appeal) {
  return {
    id: appeal._id.toString(),
    eventCode: appeal.eventCode,
    entryId: appeal.entry.toString(),
    teamName: appeal.teamName || '',
    captain: { id: appeal.captain.toString(), name: appeal.captainName || '' },
    criterion: appeal.criterion,
    criterionLabel: CRITERION_LABEL[appeal.criterion],
    grounds: appeal.grounds,
    status: appeal.status,
    rulingReason: appeal.rulingReason || '',
    certifiedScore: appeal.certifiedScore,
    rankingVersionAtAppeal: appeal.rankingVersionAtAppeal,
    resultingRankingVersion: appeal.resultingRankingVersion,
    createdAt: appeal.createdAtClock.toISOString(),
    ruledAt: appeal.ruledAt ? appeal.ruledAt.toISOString() : null,
    ruledByName: appeal.ruledByName || '',
  };
}

export { Venue, Allocation, Invoice, Payment, RefundInstallment, Evaluation, RankingVersion, Appeal, AuditLog };
