import { Router } from 'express';
import Event from '../models/Event.js';
import User from '../models/User.js';
import { Team, Invitation, Entry, Notice } from '../models/Registration.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { HttpError, serializeFestival, serializeEvent, eventState, compareCode } from '../utils/festivalLogic.js';
import { asyncRoute, normalizeEmail, validateEmail } from '../utils/helpers.js';
import { statementFor } from '../utils/program.js';
import {
  withRegistrationLock, requireFestival, isOpen, allowanceFor,
  serializeEntry, serializeInvitation, serializeTeam, serializeNotice,
  registrationSummary, enrichEvents, submitEntry, withdrawEntry,
  expireOtherInvitations, notify, TEAM_MAX, TEAM_MIN,
} from '../utils/registration.js';

const router = Router();
router.use(requireAuth, requireRole('participant'));

// Participant Dashboard: open events, stored clock, confirmations and
// remaining allowance.
router.get('/dashboard', asyncRoute(async (req, res) => {
  const festival = await requireFestival().catch(() => null);
  const clock = festival ? festival.clock : new Date(0);
  const published = await Event.find({ status: 'published', cancelled: { $ne: true } }).populate('organizer', 'name');
  const open = published
    .filter((event) => eventState(event, clock) === 'Open')
    .sort((a, b) => a.closing - b.closing || compareCode(a, b));
  const entries = await Entry.find({ memberIds: req.user._id }).sort({ sequence: -1 });
  const unreadNotices = await Notice.countDocuments({ recipient: req.user._id, read: false });
  res.json({
    festival: serializeFestival(festival),
    openEvents: await enrichEvents(open, clock, req.user, serializeEvent),
    allowance: await allowanceFor(req.user._id),
    confirmations: entries.filter((e) => e.status === 'confirmed').map((e) => serializeEntry(e)),
    entries: entries.map((e) => serializeEntry(e)),
    unreadNotices,
  });
}));

// Full entry history for this participant.
router.get('/entries', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const entries = await Entry.find({ memberIds: req.user._id }).sort({ sequence: -1 });
  res.json({
    festival: serializeFestival(festival),
    allowance: await allowanceFor(req.user._id),
    entries: entries.map((e) => serializeEntry(e)),
    confirmations: entries.filter((e) => e.status === 'confirmed').map((e) => serializeEntry(e)),
  });
}));

// Request a place / join the waiting list of a workshop (individual).
router.post('/events/:code/enter', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const event = await Event.findOne({ code: req.params.code });
    if (!event || event.status !== 'published' || event.cancelled) {
      throw new HttpError(404, `No published event with code ${req.params.code} was found.`);
    }
    if (event.format !== 'Workshop') {
      throw new HttpError(409, 'Competitions are entered as a team by the captain.');
    }
    return submitEntry({ festival, event, captain: req.user, rosterUsers: [req.user] });
  });
  res.status(result.duplicate ? 200 : 201).json({
    entry: serializeEntry(result.entry),
    duplicate: result.duplicate,
    allowance: await allowanceFor(req.user._id),
  });
}));

// Withdraw own active entry (workshop entrant or recorded team captain).
router.post('/entries/:id/withdraw', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const entry = await Entry.findById(req.params.id).catch(() => null);
    if (!entry) throw new HttpError(404, 'Entry not found.');
    if (!entry.captain.equals(req.user._id)) {
      throw new HttpError(403, entry.format === 'Competition'
        ? 'Only the captain recorded on the team entry may withdraw it.'
        : 'Only the workshop entrant may withdraw this entry.');
    }
    return withdrawEntry({ festival, entry, actor: req.user, kind: 'voluntary' });
  });
  res.json({
    entry: serializeEntry(result.entry),
    repeated: result.repeated,
    allowance: await allowanceFor(req.user._id),
    statement: result.entry.confirmedAt ? await statementFor(result.entry) : null,
  });
}));

// --- Teams ---------------------------------------------------------------

router.get('/teams', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const teams = await Team.find({ members: req.user._id }).sort({ eventCode: 1, formedAt: 1 });
  res.json({
    festival: serializeFestival(festival),
    teams: await Promise.all(teams.map((team) => serializeTeam(team, req.user._id))),
  });
}));

// Form a named team while the published competition is open.
router.post('/teams', asyncRoute(async (req, res) => {
  const team = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const eventCode = typeof req.body?.eventCode === 'string' ? req.body.eventCode.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) throw new HttpError(400, 'Team name must not be blank.');
    if (!['A', 'B', 'C'].includes(req.user.academicDivision)) {
      throw new HttpError(409, 'Your account has no academic division (A, B or C), so you cannot form a team. Please contact the administrator.');
    }
    const event = await Event.findOne({ code: eventCode });
    if (!event || event.status !== 'published' || event.cancelled) {
      throw new HttpError(404, `No published event with code ${eventCode} was found.`);
    }
    if (event.format !== 'Competition') {
      throw new HttpError(409, 'Teams are formed for competitions; workshops are entered individually.');
    }
    if (!isOpen(event, festival.clock)) {
      throw new HttpError(409, `Registration for ${event.code} is not open.`);
    }
    const existing = await Team.findOne({ event: event._id, members: req.user._id });
    if (existing) {
      throw new HttpError(409, `You already belong to a team in ${event.code}.`);
    }
    const created = await Team.create({
      event: event._id,
      eventCode: event.code,
      name,
      captain: req.user._id,
      members: [req.user._id],
      locked: false,
      formedAt: festival.clock,
    });
    await expireOtherInvitations(req.user._id, event._id, created._id, festival.clock);
    return created;
  });
  res.status(201).json({ team: await serializeTeam(team, req.user._id) });
}));

async function loadTeam(id) {
  const team = await Team.findById(id).catch(() => null);
  if (!team) throw new HttpError(404, 'Team not found.');
  return team;
}

async function requireOpenTeamEvent(festival, team) {
  const event = await Event.findById(team.event);
  if (!event || !isOpen(event, festival.clock)) {
    throw new HttpError(409, `Registration for ${team.eventCode} is not open; membership changes are permitted only during open registration.`);
  }
  return event;
}

function requireUnlocked(team) {
  if (team.locked) {
    throw new HttpError(409, 'The roster and captaincy are locked while the team holds an active entry.');
  }
}

// Captain invites a registered participant by email.
router.post('/teams/:id/invitations', asyncRoute(async (req, res) => {
  const invitation = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const team = await loadTeam(req.params.id);
    if (!team.captain.equals(req.user._id)) {
      throw new HttpError(403, 'Only the captain may invite participants.');
    }
    requireUnlocked(team);
    await requireOpenTeamEvent(festival, team);
    const email = normalizeEmail(req.body?.email);
    validateEmail(email);
    const recipient = await User.findOne({ email });
    if (!recipient || recipient.role !== 'participant') {
      throw new HttpError(404, 'No registered participant with this email was found.');
    }
    if (team.members.some((id) => id.equals(recipient._id))) {
      throw new HttpError(409, 'This participant is already a member of the team.');
    }
    if (team.members.length >= TEAM_MAX) {
      throw new HttpError(409, `A team may have at most ${TEAM_MAX} members including the captain.`);
    }
    const duplicate = await Invitation.findOne({
      team: team._id, recipient: recipient._id, status: 'outstanding',
    });
    if (duplicate) {
      throw new HttpError(409, 'This team already has an outstanding invitation for this participant.');
    }
    const { Counter } = await import('../models/Registration.js');
    const counter = await Counter.findOneAndUpdate(
      { key: 'invitation' }, { $inc: { value: 1 } }, { upsert: true, new: true }
    );
    const created = await Invitation.create({
      team: team._id,
      teamName: team.name,
      event: team.event,
      eventCode: team.eventCode,
      sender: req.user._id,
      senderName: req.user.name,
      senderEmail: req.user.email,
      recipient: recipient._id,
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      status: 'outstanding',
      sentAt: festival.clock,
      sequence: counter.value,
    });
    await notify([recipient._id], {
      eventCode: team.eventCode,
      action: 'invitation',
      message: `You have been invited to join team ${team.name} for ${team.eventCode}.`,
      teamName: team.name,
      date: festival.clock,
    });
    return created;
  });
  res.status(201).json({ invitation: serializeInvitation(invitation, req.user._id) });
}));

// Captain revokes an outstanding invitation.
router.post('/invitations/:id/revoke', asyncRoute(async (req, res) => {
  const invitation = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const found = await Invitation.findById(req.params.id).catch(() => null);
    if (!found) throw new HttpError(404, 'Invitation not found.');
    const team = await loadTeam(found.team);
    if (!team.captain.equals(req.user._id)) {
      throw new HttpError(403, 'Only the captain may revoke an invitation.');
    }
    if (found.status === 'revoked') return found; // Repeated: no effect, no notice.
    if (found.status !== 'outstanding') {
      throw new HttpError(409, `This invitation is already ${found.status}.`);
    }
    requireUnlocked(team);
    await requireOpenTeamEvent(festival, team);
    found.status = 'revoked';
    found.resolvedAt = festival.clock;
    await found.save();
    await notify([found.recipient], {
      eventCode: found.eventCode,
      action: 'invitation-revoked',
      message: `Your invitation to team ${found.teamName} for ${found.eventCode} has been revoked.`,
      teamName: found.teamName,
      date: festival.clock,
    });
    return found;
  });
  res.json({ invitation: serializeInvitation(invitation, req.user._id) });
}));

// Recipient accepts an invitation (joining the team).
router.post('/invitations/:id/accept', asyncRoute(async (req, res) => {
  const team = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const invitation = await Invitation.findById(req.params.id).catch(() => null);
    if (!invitation) throw new HttpError(404, 'Invitation not found.');
    if (!invitation.recipient.equals(req.user._id)) {
      throw new HttpError(403, 'Only the recipient may accept this invitation.');
    }
    if (invitation.status !== 'outstanding') {
      throw new HttpError(409, `This invitation is already ${invitation.status}.`);
    }
    const found = await loadTeam(invitation.team);
    requireUnlocked(found);
    await requireOpenTeamEvent(festival, found);
    const existing = await Team.findOne({ event: found.event, members: req.user._id });
    if (existing) {
      throw new HttpError(409, `You already belong to a team in ${found.eventCode}.`);
    }
    if (found.members.length >= TEAM_MAX) {
      throw new HttpError(409, `A team may have at most ${TEAM_MAX} members including the captain.`);
    }
    found.members.push(req.user._id);
    await found.save();
    invitation.status = 'accepted';
    invitation.resolvedAt = festival.clock;
    await invitation.save();
    await expireOtherInvitations(req.user._id, found.event, found._id, festival.clock);
    await notify([invitation.sender], {
      eventCode: found.eventCode,
      action: 'invitation-accepted',
      message: `${req.user.name} has accepted the invitation to team ${found.name} for ${found.eventCode}.`,
      teamName: found.name,
      date: festival.clock,
    });
    return found;
  });
  res.json({ team: await serializeTeam(team, req.user._id) });
}));

// Recipient declines an invitation.
router.post('/invitations/:id/decline', asyncRoute(async (req, res) => {
  const invitation = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const found = await Invitation.findById(req.params.id).catch(() => null);
    if (!found) throw new HttpError(404, 'Invitation not found.');
    if (!found.recipient.equals(req.user._id)) {
      throw new HttpError(403, 'Only the recipient may decline this invitation.');
    }
    if (found.status === 'declined') return found; // Repeated: no effect, no notice.
    if (found.status !== 'outstanding') {
      throw new HttpError(409, `This invitation is already ${found.status}.`);
    }
    const team = await loadTeam(found.team);
    requireUnlocked(team);
    await requireOpenTeamEvent(festival, team);
    found.status = 'declined';
    found.resolvedAt = festival.clock;
    await found.save();
    await notify([found.sender], {
      eventCode: found.eventCode,
      action: 'invitation-declined',
      message: `${req.user.name} has declined the invitation to team ${found.teamName} for ${found.eventCode}.`,
      teamName: found.teamName,
      date: festival.clock,
    });
    return found;
  });
  res.json({ invitation: serializeInvitation(invitation, req.user._id) });
}));

// Invitation records, received and sent distinguished.
router.get('/invitations', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const myTeams = await Team.find({ members: req.user._id }).select('_id');
  const [received, sent] = await Promise.all([
    Invitation.find({ recipient: req.user._id }).sort({ sequence: -1 }),
    // Sent by the viewer or by any team the viewer belongs to, so a new
    // captain still sees invitations sent before the transfer.
    Invitation.find({
      $or: [{ sender: req.user._id }, { team: { $in: myTeams.map((team) => team._id) } }],
    }).sort({ sequence: -1 }),
  ]);
  res.json({
    festival: serializeFestival(festival),
    received: received.map((inv) => serializeInvitation(inv, req.user._id, 'received')),
    sent: sent.map((inv) => serializeInvitation(inv, req.user._id, 'sent')),
  });
}));

// Leave a team while the roster is unlocked. A captain must transfer
// leadership first.
router.post('/teams/:id/leave', asyncRoute(async (req, res) => {
  const team = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const found = await loadTeam(req.params.id);
    if (!found.members.some((id) => id.equals(req.user._id))) {
      throw new HttpError(403, 'You are not a member of this team.');
    }
    requireUnlocked(found);
    await requireOpenTeamEvent(festival, found);
    if (found.captain.equals(req.user._id)) {
      throw new HttpError(409, 'The captain must first transfer leadership to another accepted member before leaving.');
    }
    found.members = found.members.filter((id) => !id.equals(req.user._id));
    await found.save();
    return found;
  });
  res.json({ team: await serializeTeam(team, req.user._id) });
}));

// Captain transfers leadership to another accepted member.
router.post('/teams/:id/transfer', asyncRoute(async (req, res) => {
  const team = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const found = await loadTeam(req.params.id);
    if (!found.captain.equals(req.user._id)) {
      throw new HttpError(403, 'Only the captain may transfer leadership.');
    }
    requireUnlocked(found);
    await requireOpenTeamEvent(festival, found);
    const targetId = req.body?.memberId;
    const target = found.members.find((id) => id.toString() === String(targetId || ''));
    if (!target || target.equals(req.user._id)) {
      throw new HttpError(400, 'Leadership must be transferred to another accepted member of the team.');
    }
    found.captain = target;
    await found.save();
    // No notice: the PDF provides none for a captaincy transfer.
    return found;
  });
  res.json({ team: await serializeTeam(team, req.user._id) });
}));

// Captain enters the team, submitting all 3-5 accepted members together.
router.post('/teams/:id/enter', asyncRoute(async (req, res) => {
  const result = await withRegistrationLock(async () => {
    const festival = await requireFestival();
    const team = await loadTeam(req.params.id);
    if (!team.captain.equals(req.user._id)) {
      throw new HttpError(403, 'Only the captain may enter the team.');
    }
    const event = await Event.findById(team.event);
    if (!event || event.status !== 'published' || event.cancelled) throw new HttpError(404, 'Competition not found.');
    if (team.members.length < TEAM_MIN || team.members.length > TEAM_MAX) {
      throw new HttpError(409, `A team entry must submit ${TEAM_MIN} to ${TEAM_MAX} accepted members together; this team has ${team.members.length}.`);
    }
    const users = await User.find({ _id: { $in: team.members } });
    const byId = new Map(users.map((user) => [user._id.toString(), user]));
    const rosterUsers = team.members.map((id) => byId.get(id.toString())).filter(Boolean);
    return submitEntry({ festival, event, team, captain: req.user, rosterUsers });
  });
  res.status(result.duplicate ? 200 : 201).json({
    entry: serializeEntry(result.entry),
    duplicate: result.duplicate,
  });
}));

// --- Notices -------------------------------------------------------------

router.get('/notices', asyncRoute(async (req, res) => {
  const festival = await requireFestival();
  const notices = await Notice.find({ recipient: req.user._id }).sort({ sequence: -1 });
  res.json({
    festival: serializeFestival(festival),
    notices: notices.map(serializeNotice),
    unreadCount: notices.filter((notice) => !notice.read).length,
  });
}));

router.post('/notices/:id/read', asyncRoute(async (req, res) => {
  const notice = await Notice.findById(req.params.id).catch(() => null);
  if (!notice) throw new HttpError(404, 'Notice not found.');
  if (!notice.recipient.equals(req.user._id)) {
    throw new HttpError(403, 'Only the recipient may mark this notice as read.');
  }
  if (!notice.read) {
    notice.read = true;
    await notice.save();
  }
  const unreadCount = await Notice.countDocuments({ recipient: req.user._id, read: false });
  res.json({ notice: serializeNotice(notice), unreadCount });
}));

export default router;
