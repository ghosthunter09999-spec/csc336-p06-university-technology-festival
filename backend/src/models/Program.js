import mongoose from 'mongoose';

// Task 3 (P06) program records: venues, allocations, invoices, payments,
// refunds, evaluations, rankings, appeals, audit and idempotency.
// All recorded activity times are the stored festival clock.

const venueSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true },
    // Trimmed + upper-cased copy enforcing case-insensitive uniqueness.
    codeNormalized: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    // Trimmed + lower-cased copy enforcing case-insensitive name
    // uniqueness. Sparse so venues created before this field existed
    // (which lack it) do not collide on a missing value; route checks
    // also compare normalized names against every venue.
    nameNormalized: { type: String, unique: true, sparse: true },
    seats: { type: Number, required: true },
  },
  { timestamps: true }
);

const attendanceDecisionSchema = new mongoose.Schema(
  {
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    present: { type: Boolean, required: true },
  },
  { _id: false }
);

const allocationSchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, unique: true },
    eventCode: { type: String, required: true, index: true },
    venue: { type: mongoose.Schema.Types.ObjectId, ref: 'Venue', required: true, index: true },
    venueCode: { type: String, required: true },
    day: { type: String, required: true }, // YYYY-MM-DD festival day (PKT)
    startMinutes: { type: Number, required: true }, // minutes after 00:00 PKT
    endMinutes: { type: Number, required: true },
    // Optimistic-concurrency version: 1 at first allocation, +1 per move.
    version: { type: Number, required: true, default: 1 },
    judges: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    attendanceStatus: {
      type: String,
      enum: ['not-open', 'open', 'final'],
      default: 'not-open',
    },
    attendanceOpenedAt: { type: Date, default: null }, // festival clock
    attendanceFinalizedAt: { type: Date, default: null }, // festival clock
    attendanceDecisions: [attendanceDecisionSchema],
    // First results publication (festival clock); appeal window anchor.
    resultsPublishedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const invoiceSchema = new mongoose.Schema(
  {
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true, unique: true },
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    // Workshop entrant / captain recorded at confirmation.
    payer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    payerName: { type: String, default: '' },
    originalFee: { type: Number, required: true },
    discount: { type: Number, required: true, default: 0 },
    charge: { type: Number, required: true },
    status: { type: String, enum: ['outstanding', 'settled', 'void'], required: true },
    verifiedAmount: { type: Number, required: true, default: 0 },
    refundEntitlement: { type: Number, required: true, default: 0 },
    refundedAmount: { type: Number, required: true, default: 0 },
    createdAtClock: { type: Date, default: null }, // festival clock
  },
  { timestamps: true }
);

const paymentSchema = new mongoose.Schema(
  {
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true, index: true },
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true, index: true },
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    reference: { type: String, required: true, trim: true },
    // Trimmed + lower-cased; unique forever, even after rejection/voiding.
    referenceNormalized: { type: String, required: true, unique: true },
    amount: { type: Number, required: true },
    status: {
      type: String,
      enum: ['pending', 'verified', 'rejected', 'void'],
      required: true,
      index: true,
    },
    rejectionReason: { type: String, default: '' },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    submittedByName: { type: String, default: '' },
    submittedAt: { type: Date, required: true }, // festival clock
    decidedAt: { type: Date, default: null }, // festival clock
    decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    decidedByName: { type: String, default: '' },
    // Cancellation bookkeeping: distinguish a payment verified before the
    // event was cancelled from one still pending at cancellation.
    verifiedBeforeCancellation: { type: Boolean, default: false },
    pendingAtCancellation: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const refundInstallmentSchema = new mongoose.Schema(
  {
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true, index: true },
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true, index: true },
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    transactionId: { type: String, required: true, trim: true },
    transactionIdNormalized: { type: String, required: true, unique: true },
    amount: { type: Number, required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    actorName: { type: String, default: '' },
    at: { type: Date, required: true }, // festival clock
  },
  { timestamps: true }
);

const scoreSetSchema = new mongoose.Schema(
  {
    design: { type: Number, default: null },
    execution: { type: Number, default: null },
    impact: { type: Number, default: null },
  },
  { _id: false }
);

const evaluationVersionSchema = new mongoose.Schema(
  {
    scores: { type: scoreSetSchema, required: true },
    author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    authorName: { type: String, default: '' },
    at: { type: Date, required: true }, // festival clock
  },
  { _id: false }
);

const evaluationSchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true, index: true },
    judge: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    // Private unfinished revision; never replaces the submitted score.
    draft: { type: scoreSetSchema, default: null },
    draftUpdatedAt: { type: Date, default: null },
    // Every submitted version, preserved with author + festival time.
    versions: [evaluationVersionSchema],
  },
  { timestamps: true }
);
evaluationSchema.index({ event: 1, entry: 1, judge: 1 }, { unique: true });

const rankingRowSchema = new mongoose.Schema(
  {
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true },
    entrySequence: { type: Number, required: true },
    teamName: { type: String, default: '' },
    captain: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    captainName: { type: String, default: '' },
    averages: {
      design: { type: Number, required: true },
      execution: { type: Number, required: true },
      impact: { type: Number, required: true },
    },
    // Display values: two decimals, halves rounded up.
    displayAverages: {
      design: { type: Number, required: true },
      execution: { type: Number, required: true },
      impact: { type: Number, required: true },
    },
    total: { type: Number, required: true }, // unrounded
    displayTotal: { type: Number, required: true },
    rank: { type: Number, required: true },
  },
  { _id: false }
);

const rankingVersionSchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    version: { type: Number, required: true },
    rows: [rankingRowSchema],
    publishedAt: { type: Date, required: true }, // festival clock
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    publishedByName: { type: String, default: '' },
    source: { type: String, enum: ['publication', 'appeal'], default: 'publication' },
    appeal: { type: mongoose.Schema.Types.ObjectId, ref: 'Appeal', default: null },
  },
  { timestamps: true }
);
rankingVersionSchema.index({ event: 1, version: 1 }, { unique: true });

const appealSchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
    eventCode: { type: String, required: true, index: true },
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Entry', required: true },
    teamName: { type: String, default: '' },
    captain: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    captainName: { type: String, default: '' },
    criterion: { type: String, enum: ['design', 'execution', 'impact'], required: true },
    grounds: { type: String, required: true, trim: true },
    status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending', index: true },
    rulingReason: { type: String, default: '' },
    certifiedScore: { type: Number, default: null },
    rankingVersionAtAppeal: { type: Number, required: true },
    resultingRankingVersion: { type: Number, default: null },
    createdAtClock: { type: Date, required: true }, // festival clock
    ruledAt: { type: Date, default: null }, // festival clock
    ruledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    ruledByName: { type: String, default: '' },
  },
  { timestamps: true }
);
// One appeal per team per competition.
appealSchema.index({ event: 1, entry: 1 }, { unique: true });

const auditLogSchema = new mongoose.Schema(
  {
    eventCode: { type: String, default: '', index: true },
    action: { type: String, required: true, index: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    actorName: { type: String, required: true }, // 'System' for automated actions
    at: { type: Date, required: true }, // festival clock
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    sequence: { type: Number, required: true },
  },
  { timestamps: true }
);

const idempotencySchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    operation: { type: String, required: true },
    fingerprint: { type: String, required: true },
    result: { type: mongoose.Schema.Types.Mixed, default: null },
    statusCode: { type: Number, default: 200 },
  },
  { timestamps: true }
);

export const Venue = mongoose.model('Venue', venueSchema);
export const Allocation = mongoose.model('Allocation', allocationSchema);
export const Invoice = mongoose.model('Invoice', invoiceSchema);
export const Payment = mongoose.model('Payment', paymentSchema);
export const RefundInstallment = mongoose.model('RefundInstallment', refundInstallmentSchema);
export const Evaluation = mongoose.model('Evaluation', evaluationSchema);
export const RankingVersion = mongoose.model('RankingVersion', rankingVersionSchema);
export const Appeal = mongoose.model('Appeal', appealSchema);
export const AuditLog = mongoose.model('AuditLog', auditLogSchema);
export const IdempotencyRecord = mongoose.model('IdempotencyRecord', idempotencySchema);
