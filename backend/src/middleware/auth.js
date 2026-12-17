import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { HttpError } from '../utils/festivalLogic.js';

function jwtSecret() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET must be set.');
  return process.env.JWT_SECRET;
}

export function signToken(user) {
  return jwt.sign(
    { sub: user._id.toString(), role: user.role },
    jwtSecret(),
    { expiresIn: '7d' }
  );
}

async function userFromRequest(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  try {
    const payload = jwt.verify(header.slice(7), jwtSecret());
    return await User.findById(payload.sub);
  } catch {
    return null;
  }
}

// Attaches req.user when a valid token is present; never rejects.
export async function optionalAuth(req, res, next) {
  req.user = await userFromRequest(req);
  next();
}

export async function requireAuth(req, res, next) {
  req.user = await userFromRequest(req);
  if (!req.user) return next(new HttpError(401, 'Sign in is required for this action.'));
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new HttpError(401, 'Sign in is required for this action.'));
    if (!roles.includes(req.user.role)) {
      return next(new HttpError(403, `This action is not permitted for the ${req.user.role} role.`));
    }
    next();
  };
}
