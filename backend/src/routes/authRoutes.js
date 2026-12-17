import { Router } from 'express';
import bcrypt from 'bcryptjs';
import User, { publicUser } from '../models/User.js';
import { requireAuth, signToken } from '../middleware/auth.js';
import { HttpError } from '../utils/festivalLogic.js';
import { asyncRoute, createUserAccount, normalizeEmail } from '../utils/helpers.js';

const router = Router();

// Public registration creates participants only.
router.post('/register', asyncRoute(async (req, res) => {
  const { name, email, password, university, academicDivision } = req.body || {};
  if (!['A', 'B', 'C'].includes(academicDivision)) {
    throw new HttpError(400, 'Academic division must be A, B or C.');
  }
  if (typeof university !== 'string' || !university.trim()) {
    throw new HttpError(400, 'University must not be blank.');
  }
  const user = await createUserAccount({
    name, email, password, role: 'participant', university, academicDivision,
  });
  res.status(201).json({ user: publicUser(user), token: signToken(user) });
}));

router.post('/sign-in', asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = req.body?.password;
  const user = await User.findOne({ email });
  if (!user || typeof password !== 'string' || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new HttpError(401, 'Email or password is incorrect.');
  }
  res.json({ user: publicUser(user), token: signToken(user) });
}));

router.get('/me', requireAuth, asyncRoute(async (req, res) => {
  res.json({ user: publicUser(req.user) });
}));

// My Profile: participants may change name and university only.
router.put('/profile', requireAuth, asyncRoute(async (req, res) => {
  if (req.user.role !== 'participant') {
    throw new HttpError(403, 'Only participants may change their profile details.');
  }
  const { name, university } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'Name must not be blank.');
  if (typeof university !== 'string' || !university.trim()) {
    throw new HttpError(400, 'University must not be blank.');
  }
  req.user.name = name.trim();
  req.user.university = university.trim();
  await req.user.save();
  res.json({ user: publicUser(req.user) });
}));

export default router;
