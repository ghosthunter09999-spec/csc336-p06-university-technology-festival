import bcrypt from 'bcryptjs';
import Festival from '../models/Festival.js';
import User from '../models/User.js';
import { HttpError } from './festivalLogic.js';

export async function getFestival() {
  return Festival.findOne({ key: 'festival' });
}

export function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function validateEmail(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Email must be a valid email address.');
  }
}

export async function createUserAccount({ name, email, password, role, university = '', academicDivision = '' }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName) throw new HttpError(400, 'Name must not be blank.');
  const cleanEmail = normalizeEmail(email);
  validateEmail(cleanEmail);
  if (typeof password !== 'string' || !password) {
    throw new HttpError(400, 'Password must not be blank.');
  }
  const existing = await User.findOne({ email: cleanEmail });
  if (existing) throw new HttpError(409, 'An account with this email already exists.');
  const passwordHash = await bcrypt.hash(password, 10);
  try {
    return await User.create({
      name: cleanName,
      email: cleanEmail,
      passwordHash,
      role,
      university: typeof university === 'string' ? university.trim() : '',
      academicDivision,
    });
  } catch (err) {
    if (err.code === 11000) throw new HttpError(409, 'An account with this email already exists.');
    throw err;
  }
}

export function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
