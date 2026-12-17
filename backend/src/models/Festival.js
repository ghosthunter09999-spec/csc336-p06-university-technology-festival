import mongoose from 'mongoose';

// Singleton document holding the festival configuration and stored clock.
const festivalSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'festival', unique: true },
    title: { type: String, required: true, trim: true },
    firstDate: { type: String, required: true }, // YYYY-MM-DD, Pakistan date
    clock: { type: Date, required: true },
    datesLocked: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export default mongoose.model('Festival', festivalSchema);
