import Event from '../models/Event.js';
import User from '../models/User.js';
import { randomUUID } from 'node:crypto';
import { Team, Invitation, Entry, Notice, Counter, Lock } from '../models/Registration.js';
import { HttpError, eventState, compareCode } from './festivalLogic.js';
import { getFestival } from './helpers.js';
import {
  ensureInvoice, scheduleConflictsForEntry, applyWithdrawalFinance, audit,
  allocationForEvent, serializeAllocation,
} from './program.js';

// Task 2 (P06) registration engine.
//
// Every mutation runs through one lock so simultaneous requests are
// decided one at a time under exactly the same rules (PDF: "These rules
// apply equally to simultaneous requests"); a duplicate submission can
// therefore never create a second active entry. The lock is a MongoDB
// document acquired atomically, so it serializes across every server
// instance, not just within one process; the in-process chain in front
// of it only reduces contention. All recorded times are the stored
// festival clock.

export const ALLOWANCE_LIMIT = 5;
export const TEAM_MIN = 3;
export const TEAM_MAX = 5;
const DIVISION_RANK = { C: 0, B: 1, A: 2 };

const LOCK_KEY = 'registration';
const LOCK_TTL_MS = 30000; // safely above any single mutation
const LOCK_HEARTBEAT_MS = 10000;
const LOCK_ACQUIRE_TIMEOUT_MS = 20000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Atomically take the distributed lock. Returns the holder token.
// Contenders retry with jittered backoff; an expired lock (holder died
// mid-mutation) is taken over. Throws 503 after the timeout, before any
// record has been touched.
export async function acquireRegistrationLock({ timeoutMs = LOCK_ACQUIRE_TIMEOUT_MS } = {}) {
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  for (;;) {
    const now = new Date();
    const taken = await Lock.findOneAndUpdate(
      { key: LOCK_KEY, $or: [{ holder: null }, { expiresAt: { $lte: now } }] },
      { $set: { holder: token, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) } },
      { new: true }
    );
    if (taken) return token;
    try {
      await Lock.create({
        key: LOCK_KEY, holder: token, expiresAt: new Date(Date.now() + LOCK_TTL_MS),
      });
      return token;
    } catch (err) {
      if (err.code !== 11000) throw err; // lock document exists and is held
    }
    if (Date.now() >= deadline) {
      throw new HttpError(503, 'The festival is busy processing another registration change. Please try again in a moment.');
    }
    attempt += 1;
    await sleep(Math.min(25 * attempt, 150) + Math.random() * 50);
  }
}

// Release only our own lock; a token that already expired and was taken
// over must not release the new holder's lock.
export async function releaseRegistrationLock(token) {
  await Lock.updateOne(
    { key: LOCK_KEY, holder: token },
    { $set: { holder: null, expiresAt: new Date(0) } }
  );
}

let lockChain = Promise.resolve();
export function withRegistrationLock(fn, options = {}) {
  const run = lockChain.then(async () => {
    const token = await acquireRegistrationLock(options);
    // Heartbeat: a mutation running past the TTL keeps its lock instead
    // of letting another instance take over mid-change.
    const heartbeat = setInterval(() => {
      Lock.updateOne(
        { key: LOCK_KEY, holder: token },
        { $set: { expiresAt: new Date(Date.now() + LOCK_TTL_MS) } }
      ).catch(() => {});
    }, LOCK_HEARTBEAT_MS);
    heartbeat.unref?.();
    try {
      return await fn();
    } finally {
      clearInterval(heartbeat);
      await releaseRegistrationLock(token).catch(() => {});
    }
  });
  lockChain = run.then(() => undefined, () => undefined);
  return run;
}

async function nextSequence(key) {
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { value: 1 } },
    { upsert: true, new: true }
  );
  return counter.value;
}

export async function requireFestival() {
  const festival = await getFestival();
  if (!festival) throw new HttpError(400, 'The festival must be configured first.');
  return festival;
}

export function isOpen(event, clock) {
  return eventState(event, clock) === 'Open';
}

export async function confirmedCountFor(userId) {
  return Entry.countDocuments({ status: 'confirmed', memberIds: userId });
}

export async function allowanceFor(userId) {
  const confirmed = await confirmedCountFor(userId);
  return {
    limit: ALLOWANCE_LIMIT,
    confirmed,
    remaining: Math.max(0, ALLOWANCE_LIMIT - confirmed),
  };
}

// Members of a roster who have reached the confirmed-entry limit and so
// block confirmation. Returns [{id, name, email, confirmed}].
export async function blockingMembers(roster) {
  const blockers = [];
  for (const member of roster) {
    const confirmed = await confirmedCountFor(member.user);
    if (confirmed >= ALLOWANCE_LIMIT) {
      blockers.push({
        id: member.user.toString(),
        name: member.name,
        email: member.email,
        confirmed,
        limit: ALLOWANCE_LIMIT,
        remaining: Math.max(0, ALLOWANCE_LIMIT - confirmed),
      });
    }
  }
  return blockers;
}

export function comparePriority(a, b) {
  return (
    DIVISION_RANK[a.division] - DIVISION_RANK[b.division] ||
    a.sequence - b.sequence
  );
}

export async function notify(recipientIds, { eventCode = '', action, message, teamName = '', reason = '', entry = null, date }) {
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

export function serializeEntry(entry, extra = {}) {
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
    expiredAt: entry.expiredAt ? entry.expiredAt.toISOString() : null,
    sequence: entry.sequence,
    ...extra,
  };
}

export function serializeInvitation(invitation, viewerId, directionOverride = null) {
  return {
    id: invitation._id.toString(),
    direction: directionOverride
      || (viewerId && invitation.recipient.equals(viewerId) ? 'received' : 'sent'),
    eventCode: invitation.eventCode,
    competitionCode: invitation.eventCode,
    teamId: invitation.team.toString(),
    teamName: invitation.teamName,
    sender: { id: invitation.sender.toString(), name: invitation.senderName, email: invitation.senderEmail || '' },
    recipient: {
      id: invitation.recipient.toString(),
      name: invitation.recipientName,
      email: invitation.recipientEmail,
    },
    status: invitation.status,
    outcome: invitation.status,
    sentAt: invitation.sentAt.toISOString(),
    time: invitation.sentAt.toISOString(),
    resolvedAt: invitation.resolvedAt ? invitation.resolvedAt.toISOString() : null,
  };
}

export async function serializeTeam(team, viewerId = null) {
  const [captain, members, outstanding, activeEntry, latestEntry, event] = await Promise.all([
    User.findById(team.captain),
    User.find({ _id: { $in: team.members } }),
    Invitation.find({ team: team._id, status: 'outstanding' }).sort({ sequence: 1 }),
    Entry.findOne({ team: team._id, status: { $in: ['confirmed', 'waiting'] } }),
    Entry.findOne({ team: team._id }).sort({ sequence: -1 }),
    Event.findById(team.event),
  ]);
  const festival = await getFestival().catch(() => null);
  const memberById = new Map(members.map((member) => [member._id.toString(), member]));
  const roster = team.members
    .map((id) => memberById.get(id.toString()))
    .filter(Boolean)
    .map((member) => ({
      id: member._id.toString(),
      name: member.name,
      email: member.email,
      academicDivision: member.academicDivision || '',
      isCaptain: member._id.equals(team.captain),
    }));
  return {
    id: team._id.toString(),
    name: team.name,
    eventCode: team.eventCode,
    competitionCode: team.eventCode,
    captain: captain
      ? { id: captain._id.toString(), name: captain.name, email: captain.email }
      : { id: team.captain.toString(), name: '', email: '' },
    roster,
    members: roster,
    outstandingInvitations: outstanding.map((inv) => serializeInvitation(inv, viewerId)),
    locked: team.locked,
    eventState: event && festival ? eventState(event, festival.clock) : null,
    registrationOpen: event && festival ? isOpen(event, festival.clock) : false,
    closing: event ? event.closing.toISOString() : null,
    isCaptain: viewerId ? team.captain.equals(viewerId) : false,
    registrationStatus: activeEntry
      ? activeEntry.status
      : latestEntry
        ? latestEntry.status
        : 'not entered',
    activeEntryId: activeEntry ? activeEntry._id.toString() : null,
  };
}

export function serializeNotice(notice) {
  return {
    id: notice._id.toString(),
    eventCode: notice.eventCode,
    action: notice.action,
    message: notice.message,
    teamName: notice.teamName || '',
    reason: notice.reason || '',
    entryId: notice.entry ? notice.entry.toString() : null,
    date: notice.date.toISOString(),
    read: notice.read,
  };
}

// Vacancies / queue / the viewer's own status for one event.
export async function registrationSummary(event, viewer = null) {
  const [occupancy, queueSize] = await Promise.all([
    Entry.countDocuments({ event: event._id, status: 'confirmed' }),
    Entry.countDocuments({ event: event._id, status: 'waiting' }),
  ]);
  const summary = {
    capacity: event.capacity,
    occupancy,
    vacancies: Math.max(0, event.capacity - occupancy),
    remainingPlaces: Math.max(0, event.capacity - occupancy),
    queueSize,
    myStatus: null,
    myEntryId: null,
  };
  if (viewer && viewer.role === 'participant') {
    const active = await Entry.findOne({
      event: event._id,
      memberIds: viewer._id,
      status: { $in: ['confirmed', 'waiting'] },
    });
    if (active) {
      summary.myStatus = active.status;
      summary.myEntryId = active._id.toString();
    } else {
      const latest = await Entry.findOne({ event: event._id, memberIds: viewer._id })
        .sort({ sequence: -1 });
      summary.myStatus = latest ? latest.status : 'not entered';
      summary.myEntryId = latest ? latest._id.toString() : null;
    }
  }
  return summary;
}

export async function enrichEvents(events, clock, viewer, serializeEvent) {
  const enriched = [];
  for (const event of events) {
    const registration = await registrationSummary(event, viewer);
    const allocation = event.cancelled ? null : await allocationForEvent(event._id);
    enriched.push({
      ...serializeEvent(event, clock),
      registration,
      remainingPlaces: registration.remainingPlaces,
      allocation: await serializeAllocation(allocation, event),
      unscheduled: !allocation && !event.cancelled && event.status === 'published',
    });
  }
  return enriched;
}

async function expireInvitations(invitations, date) {
  // Expiry is recorded on the invitation itself; the PDF provides no
  // notice for invitation expiry, so none is generated.
  for (const invitation of invitations) {
    if (invitation.status !== 'outstanding') continue;
    invitation.status = 'expired';
    invitation.resolvedAt = date;
    await invitation.save();
  }
}

// Expire a participant's other outstanding invitations for a competition
// when they form or join a team in it.
export async function expireOtherInvitations(userId, eventId, exceptTeamId, date) {
  const invitations = await Invitation.find({
    recipient: userId,
    event: eventId,
    status: 'outstanding',
    ...(exceptTeamId ? { team: { $ne: exceptTeamId } } : {}),
  });
  await expireInvitations(invitations, date);
}

// Promote eligible waiting entries while vacancies exist. Open events
// with vacancies take precedence in ascending event-code (text) order;
// inside an event, division C before B before A, earlier waiting first.
// A blocked entry keeps its position and is skipped, never displaced
// ahead of an eligible one, and no place stays vacant while an eligible
// claim exists. Confirmations are never displaced.
export async function settle(festival) {
  const clock = festival.clock;
  for (;;) {
    const events = (await Event.find({ status: 'published', cancelled: { $ne: true } }))
      .filter((event) => isOpen(event, clock))
      .sort((a, b) => compareCode(a, b));
    let promoted = false;
    for (const event of events) {
      const occupancy = await Entry.countDocuments({ event: event._id, status: 'confirmed' });
      if (occupancy >= event.capacity) continue;
      const waiting = (await Entry.find({ event: event._id, status: 'waiting' }))
        .sort(comparePriority);
      let candidate = null;
      for (const entry of waiting) {
        // Allowance and schedule conflicts both prevent confirmation;
        // skipped claims retain their places.
        if ((await blockingMembers(entry.roster)).length === 0
          && (await scheduleConflictsForEntry(entry, event)).length === 0) {
          candidate = entry;
          break;
        }
      }
      if (!candidate) continue;
      candidate.status = 'confirmed';
      candidate.confirmedAt = clock;
      await candidate.save();
      await ensureInvoice(candidate, event, clock);
      await audit({
        eventCode: candidate.eventCode, action: 'entry-promoted', actor: null, at: clock,
        before: { entryId: candidate._id.toString(), status: 'waiting' },
        after: { entryId: candidate._id.toString(), status: 'confirmed' },
      });
      await notify(candidate.memberIds, {
        eventCode: candidate.eventCode,
        action: 'promoted',
        message: candidate.teamName
          ? `Team ${candidate.teamName} has been promoted from the waiting list and confirmed for ${candidate.eventCode}.`
          : `You have been promoted from the waiting list and confirmed for ${candidate.eventCode}.`,
        teamName: candidate.teamName,
        entry: candidate,
        date: clock,
      });
      promoted = true;
      break; // Restart: allowances and vacancies have changed.
    }
    if (!promoted) return;
  }
}

// Submit one entry (workshop solo or a captain's team). Caller must hold
// the registration lock and have validated role/format/team rules that
// need request context; this enforces openness, duplicates, the
// allowance decline and the waiting-list decision.
export async function submitEntry({ festival, event, team = null, captain, rosterUsers }) {
  const clock = festival.clock;
  if (!isOpen(event, clock)) {
    throw new HttpError(409, `Registration for ${event.code} is not open.`);
  }
  if (!['A', 'B', 'C'].includes(captain.academicDivision)) {
    throw new HttpError(409, 'Your account has no academic division (A, B or C), so you cannot enter an event. Please contact the administrator.');
  }

  const roster = rosterUsers.map((user) => ({
    user: user._id,
    name: user.name,
    email: user.email,
    academicDivision: user.academicDivision || '',
  }));
  const memberIds = rosterUsers.map((user) => user._id);

  // Pre-validate BEFORE settling: a rejected submission must leave all
  // records unchanged, promote nobody and generate no notices.
  // Duplicate submission: the same team (or workshop entrant) already
  // holds an active entry — return it, create nothing, send no notice.
  const duplicate = await Entry.findOne({
    event: event._id,
    status: { $in: ['confirmed', 'waiting'] },
    ...(team ? { team: team._id } : { memberIds: captain._id }),
  });
  if (duplicate) return { entry: duplicate, duplicate: true };

  const clash = await Entry.findOne({
    event: event._id,
    status: { $in: ['confirmed', 'waiting'] },
    memberIds: { $in: memberIds },
  });
  if (clash) {
    throw new HttpError(409, 'A member of this entry already has an active entry for this event.');
  }

  const declineIfBlocked = async () => {
    const occupancy = await Entry.countDocuments({ event: event._id, status: 'confirmed' });
    const vacancies = event.capacity - occupancy;
    if (vacancies <= 0) return vacancies;
    const blockers = await blockingMembers(roster);
    if (blockers.length > 0) {
      // A place is available but someone on the entry has reached the
      // limit: declined with a reason; no entry and no notice.
      throw new HttpError(
        409,
        `Entry declined: ${blockers.map((b) => b.name).join(', ')} has reached the limit of ${ALLOWANCE_LIMIT} confirmed entries.`
      );
    }
    return vacancies;
  };

  // If a place would still remain after every eligible waiting claim is
  // settled, a blocked entry is declined up front, before settlement.
  {
    const occupancy = await Entry.countDocuments({ event: event._id, status: 'confirmed' });
    const vacancies = event.capacity - occupancy;
    if (vacancies > 0) {
      const waiting = await Entry.find({ event: event._id, status: 'waiting' });
      let eligibleWaiting = 0;
      for (const entry of waiting) {
        if ((await blockingMembers(entry.roster)).length === 0
          && (await scheduleConflictsForEntry(entry, event)).length === 0) eligibleWaiting += 1;
      }
      if (eligibleWaiting < vacancies) await declineIfBlocked();
    }
  }

  // Eligible waiting entries precede new applicants.
  await settle(festival);
  const vacancies = await declineIfBlocked();
  // A schedule conflict prevents confirmation but not joining the queue:
  // with a vacancy the entry waits instead of being declined.
  const scheduleConflicts = vacancies > 0
    ? await scheduleConflictsForEntry({ roster, memberIds }, event)
    : [];
  const status = vacancies > 0 && scheduleConflicts.length === 0 ? 'confirmed' : 'waiting';
  const entry = await Entry.create({
    event: event._id,
    eventCode: event.code,
    format: event.format,
    team: team ? team._id : null,
    teamName: team ? team.name : '',
    captain: captain._id,
    captainName: captain.name,
    roster,
    memberIds,
    division: captain.academicDivision,
    status,
    submittedAt: clock,
    confirmedAt: status === 'confirmed' ? clock : null,
    sequence: await nextSequence('entry'),
  });

  if (status === 'confirmed') await ensureInvoice(entry, event, clock);

  if (team) {
    // Confirmation or waiting placement locks roster and captaincy and
    // expires the team's outstanding invitations.
    team.locked = true;
    await team.save();
    const outstanding = await Invitation.find({ team: team._id, status: 'outstanding' });
    await expireInvitations(outstanding, clock);
  }

  await notify(memberIds, {
    eventCode: event.code,
    action: status,
    message: status === 'confirmed'
      ? (team
        ? `Team ${team.name} is confirmed for ${event.code}.`
        : `You are confirmed for ${event.code}.`)
      : (team
        ? `Team ${team.name} is on the waiting list for ${event.code}.`
        : `You are on the waiting list for ${event.code}.`),
    teamName: team ? team.name : '',
    entry,
    date: clock,
  });
  return { entry, duplicate: false };
}

// Withdraw an active entry. Caller validates the actor; repeating a
// withdrawal has no further effect and generates no notice.
export async function withdrawEntry({ festival, entry, actor, reason = '', kind = null }) {
  if (entry.status === 'withdrawn') return { entry, repeated: true };
  if (entry.status === 'expired') {
    throw new HttpError(409, 'This entry has expired and cannot be withdrawn.');
  }
  const event = await Event.findById(entry.event);
  if (!(festival.clock < event.closing)) {
    throw new HttpError(409, 'Entries may be withdrawn only before registration closes.');
  }
  const wasConfirmed = entry.status === 'confirmed';
  entry.status = 'withdrawn';
  entry.withdrawnAt = festival.clock;
  entry.withdrawReason = reason || '';
  entry.withdrawnBy = actor._id;
  await entry.save();
  if (entry.team) {
    await Team.updateOne({ _id: entry.team }, { locked: false });
  }
  // Task 3 finance: voluntary withdrawal refunds 80% of the verified
  // payment, an organizer withdrawal 100%; outstanding balance and any
  // pending submission are voided.
  const withdrawalKind = kind || (actor._id.equals(entry.captain) ? 'voluntary' : 'organizer');
  const invoice = wasConfirmed
    ? await applyWithdrawalFinance(entry, withdrawalKind, festival.clock, actor)
    : null;
  const refundNote = invoice
    ? ` Refund entitlement: PKR ${invoice.refundEntitlement} of PKR ${invoice.verifiedAmount} verified; outstanding balance voided.`
    : '';
  await notify(entry.memberIds, {
    eventCode: entry.eventCode,
    action: 'withdrawn',
    message: `The entry for ${entry.eventCode}${entry.teamName ? ` (team ${entry.teamName})` : ''} has been withdrawn.${reason ? ` Reason: ${reason}` : ''}${refundNote}`,
    teamName: entry.teamName,
    reason: reason || '',
    entry,
    date: festival.clock,
  });
  // Settle eligible waiting claims across all open events.
  await settle(festival);
  return { entry, repeated: false, invoice };
}

// Apply every closing time crossed by a clock advance: outstanding
// invitations and waiting entries expire, waiting teams unlock, and
// confirmations stand.
export async function applyClosings(oldClock, newClock) {
  const events = (await Event.find({
    status: 'published',
    cancelled: { $ne: true },
    closing: { $gt: oldClock, $lte: newClock },
  })).sort((a, b) => a.closing - b.closing || compareCode(a, b));
  for (const event of events) {
    const invitations = await Invitation.find({ event: event._id, status: 'outstanding' });
    await expireInvitations(invitations, event.closing);
    const waiting = (await Entry.find({ event: event._id, status: 'waiting' }))
      .sort(comparePriority);
    for (const entry of waiting) {
      entry.status = 'expired';
      entry.expiredAt = event.closing;
      await entry.save();
      await audit({
        eventCode: entry.eventCode, action: 'waiting-expired', actor: null, at: event.closing,
        before: { entryId: entry._id.toString(), status: 'waiting' },
        after: { entryId: entry._id.toString(), status: 'expired' },
      });
      if (entry.team) await Team.updateOne({ _id: entry.team }, { locked: false });
      await notify(entry.memberIds, {
        eventCode: entry.eventCode,
        action: 'waiting-expired',
        message: `The waiting-list entry for ${entry.eventCode}${entry.teamName ? ` (team ${entry.teamName})` : ''} has expired because registration has closed.`,
        teamName: entry.teamName,
        entry,
        date: event.closing,
      });
    }
  }
}

export { expireInvitations };
