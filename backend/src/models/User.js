import mongoose from 'mongoose';

export const ROLES = ['participant', 'organizer', 'admin', 'judge'];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Stored trimmed and lower-cased, so uniqueness ignores case/spaces.
    email: { type: String, required: true, unique: true, trim: true, lowercase: true },
    passwordHash: { type: String, required: true },
    role: { type: String, required: true, enum: ROLES },
    university: { type: String, trim: true, default: '' },
    academicDivision: { type: String, enum: ['A', 'B', 'C', ''], default: '' },
  },
  { timestamps: true }
);

export function publicUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    university: user.university || '',
    academicDivision: user.academicDivision || '',
  };
}

export default mongoose.model('User', userSchema);
