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
  },
  { timestamps: true }
);

export default mongoose.model('Event', eventSchema);
