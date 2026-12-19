import mongoose from 'mongoose';

const eventSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, trim: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    format: { type: String, required: true, enum: ['Workshop', 'Competition'] },
    capacity: { type: Number, required: true },
    fee: { type: Number, required: true },
    opening: { type: Date, required: true },
    closing: { type: Date, required: true },
    organizer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ['draft', 'published'], default: 'draft' },
    // Task 3: administrator cancellation. A cancelled event keeps its
    // public cancellation record but leaves the catalog, home deadlines,
    // program and registration, and can never be reopened.
    cancelled: { type: Boolean, default: false },
    cancelledAt: { type: Date, default: null }, // festival clock
    cancellationReason: { type: String, default: '' },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledByName: { type: String, default: '' },
  },
  { timestamps: true }
);

export default mongoose.model('Event', eventSchema);
