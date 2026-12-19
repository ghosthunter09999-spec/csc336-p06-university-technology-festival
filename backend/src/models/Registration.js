import mongoose from 'mongoose';

// Task 2 (P06) registration records: teams, invitations, entries, notices.
// All activity times (submission, confirmation, invitation, notice dates)
// are recorded on the stored festival clock, not wall-clock time; a
// monotonic sequence preserves the true order of same-minute actions.

const teamSchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    captain: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    members: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    // Locked while the team holds an active (confirmed or waiting) entry.
    locked: { type: Boolean, default: false },
    formedAt: { type: Date, required: true }, // festival clock
  },
  { timestamps: true }
);

const invitationSchema = new mongoose.Schema(
  {
    team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true, index: true },
    teamName: { type: String, required: true },
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    senderName: { type: String, required: true },
    senderEmail: { type: String, default: '' },
    recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    recipientName: { type: String, required: true },
    recipientEmail: { type: String, required: true },
    status: {
      type: String,
      enum: ['outstanding', 'accepted', 'declined', 'revoked', 'expired'],
      default: 'outstanding',
      index: true,
    },
    sentAt: { type: Date, required: true }, // festival clock
    resolvedAt: { type: Date, default: null }, // festival clock
    sequence: { type: Number, required: true },
  },
  { timestamps: true }
);

const rosterMemberSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true },
    email: { type: String, required: true },
    academicDivision: { type: String, default: '' },
  },
  { _id: false }
);

const entrySchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    format: { type: String, enum: ['Workshop', 'Competition'], required: true },
    team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', default: null, index: true },
    teamName: { type: String, default: '' },
    // Captain recorded at submission (the entrant for a workshop).
    captain: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    captainName: { type: String, required: true },
    // Original roster snapshot; never rewritten after submission.
    roster: [rosterMemberSchema],
    memberIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true }],
    // Priority division: the entrant's, or the captain's at submission.
    division: { type: String, enum: ['A', 'B', 'C'], required: true },
    status: {
      type: String,
      enum: ['confirmed', 'waiting', 'withdrawn', 'expired'],
      required: true,
      index: true,
    },
    submittedAt: { type: Date, required: true }, // festival clock
    confirmedAt: { type: Date, default: null }, // festival clock
    withdrawnAt: { type: Date, default: null },
    withdrawReason: { type: String, default: '' },
    withdrawnBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    expiredAt: { type: Date, default: null },
    sequence: { type: Number, required: true, unique: true },
  },
  { timestamps: true }
);

const noticeSchema = new mongoose.Schema(
  {
    recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    eventCode: { type: String, default: '' },
    action: { type: String, required: true },
    message: { type: String, required: true },
    teamName: { type: String, default: '' },
    reason: { type: String, default: '' },
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', default: null },
    date: { type: Date, required: true }, // festival clock
    read: { type: Boolean, default: false },
    sequence: { type: Number, required: true },
  },
  { timestamps: true }
);

const counterSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: Number, default: 0 },
});

// Distributed lock: one document serializes registration mutations across
// every server instance (PDF: rules apply equally to simultaneous
// requests). holder is a unique token per acquisition; expiresAt lets a
// dead holder's lock be taken over instead of deadlocking the festival.
const lockSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  holder: { type: String, default: null },
  expiresAt: { type: Date, default: () => new Date(0) },
});

// Belt-and-braces uniqueness, enforced by MongoDB itself even if two
// instances ever raced past the lock: one outstanding invitation per
// team+recipient, and one active entry per event+team.
invitationSchema.index(
  { team: 1, recipient: 1 },
  { unique: true, partialFilterExpression: { status: 'outstanding' } }
);
entrySchema.index(
  { event: 1, team: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ['confirmed', 'waiting'] },
      team: { $type: 'objectId' },
    },
  }
);

export const Team = mongoose.model('Team', teamSchema);
export const Invitation = mongoose.model('Invitation', invitationSchema);
export const Entry = mongoose.model('Entry', entrySchema);
export const Notice = mongoose.model('Notice', noticeSchema);
export const Counter = mongoose.model('Counter', counterSchema);
export const Lock = mongoose.model('Lock', lockSchema);
