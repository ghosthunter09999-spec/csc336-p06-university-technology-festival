import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import Event from './models/Event.js';
import Festival from './models/Festival.js';
import User from './models/User.js';
import { Team, Invitation, Entry, Notice, Counter, Lock } from './models/Registration.js';
import {
  Venue, Allocation, Invoice, Payment, RefundInstallment,
  Evaluation, RankingVersion, Appeal, AuditLog, IdempotencyRecord,
} from './models/Program.js';
import { backfillInvoices } from './utils/program.js';
import { createUserAccount, normalizeEmail } from './utils/helpers.js';
import { parseDateTime, addDaysToDateString, pktDateString } from './utils/time.js';

function requiredSeedPassword(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set to seed accounts; no default password is used.`);
  return value;
}

async function getOrCreateSeedUser({ name, email, password, role, university = '', academicDivision = '' }) {
  const existing = await User.findOne({ email: normalizeEmail(email) });
  if (existing) return existing;
  return createUserAccount({ name, email, password, role, university, academicDivision });
}

// Dedicated participant for Task 2 assessment, created only when both
// SEED_PARTICIPANT_EMAIL and SEED_PARTICIPANT_PASSWORD are provided.
// Credentials come from the environment, never from code.
async function ensureSeedParticipant() {
  const email = process.env.SEED_PARTICIPANT_EMAIL;
  const password = process.env.SEED_PARTICIPANT_PASSWORD;
  if (!email && !password) return null;
  if (!email || !password) {
    throw new Error('SEED_PARTICIPANT_EMAIL and SEED_PARTICIPANT_PASSWORD must both be set to seed the participant.');
  }
  const existing = await User.findOne({ email: normalizeEmail(email) });
  if (existing) return existing.role === 'participant' ? existing : null;
  return createUserAccount({
    name: process.env.SEED_PARTICIPANT_NAME || 'Festival Participant',
    email,
    password,
    role: 'participant',
    university: process.env.SEED_PARTICIPANT_UNIVERSITY || 'University',
    academicDivision: 'B',
  });
}

// Dedicated Task 3 judges, created only when SEED_JUDGE1/2/3_EMAIL and
// matching SEED_JUDGE1/2/3_PASSWORD are provided (names optional).
// Credentials come from the environment, never from code.
async function ensureSeedJudges() {
  const judges = [];
  for (const i of [1, 2, 3]) {
    const email = process.env[`SEED_JUDGE${i}_EMAIL`];
    const password = process.env[`SEED_JUDGE${i}_PASSWORD`];
    if (!email && !password) continue;
    if (!email || !password) {
      throw new Error(`SEED_JUDGE${i}_EMAIL and SEED_JUDGE${i}_PASSWORD must both be set to seed judge ${i}.`);
    }
    const existing = await User.findOne({ email: normalizeEmail(email) });
    if (existing) {
      if (existing.role === 'judge') judges.push(existing);
      continue;
    }
    judges.push(await createUserAccount({
      name: process.env[`SEED_JUDGE${i}_NAME`] || `Festival Judge ${i}`,
      email,
      password,
      role: 'judge',
    }));
  }
  return judges;
}

// Seeds a configured festival, an admin, two organizers and eight published
// events covering both formats and all three states (Closed/Open/Upcoming).
// Dates are relative to the seed day: the stored clock is set 10 days before
// the first festival date (at least seven days, as required), and every
// closing time is strictly before 00:00 on the first festival date.
// Per organizer at most two published Competition windows overlap (P06).
export async function seedDatabase({ reset = false } = {}) {
  const existingFestival = await Festival.findOne({ key: 'festival' });
  if (existingFestival && !reset) {
    // Festival already configured; still ensure the dedicated Task 2
    // participant exists when its environment variables are provided.
    const participant = await ensureSeedParticipant();
    const judges = await ensureSeedJudges();
    // Entries confirmed before the program was released each get an invoice.
    await backfillInvoices(existingFestival.clock);
    return {
      seeded: false,
      reason: 'Festival already configured; set SEED_RESET=true to re-seed.',
      participant: participant ? participant.email : null,
      judges: judges.map((judge) => judge.email),
    };
  }
  if (reset) {
    await IdempotencyRecord.deleteMany({});
    await AuditLog.deleteMany({});
    await Appeal.deleteMany({});
    await RankingVersion.deleteMany({});
    await Evaluation.deleteMany({});
    await RefundInstallment.deleteMany({});
    await Payment.deleteMany({});
    await Invoice.deleteMany({});
    await Allocation.deleteMany({});
    await Venue.deleteMany({});
    await Entry.deleteMany({});
    await Invitation.deleteMany({});
    await Notice.deleteMany({});
    await Team.deleteMany({});
    await Counter.deleteMany({});
    await Lock.deleteMany({});
    await Event.deleteMany({});
    await Festival.deleteMany({});
    await User.deleteMany({});
  }

  const admin = await getOrCreateSeedUser({
    name: process.env.SEED_ADMIN_NAME || 'Festival Admin',
    email: process.env.SEED_ADMIN_EMAIL || 'admin@festival.local',
    password: requiredSeedPassword('SEED_ADMIN_PASSWORD'),
    role: 'admin',
  });
  const organizer1 = await getOrCreateSeedUser({
    name: process.env.SEED_ORGANIZER1_NAME || 'Organizer One',
    email: process.env.SEED_ORGANIZER1_EMAIL || 'organizer1@festival.local',
    password: requiredSeedPassword('SEED_ORGANIZER1_PASSWORD'),
    role: 'organizer',
  });
  const organizer2 = await getOrCreateSeedUser({
    name: process.env.SEED_ORGANIZER2_NAME || 'Organizer Two',
    email: process.env.SEED_ORGANIZER2_EMAIL || 'organizer2@festival.local',
    password: requiredSeedPassword('SEED_ORGANIZER2_PASSWORD'),
    role: 'organizer',
  });

  const clockDate = pktDateString(new Date());
  const firstDate = addDaysToDateString(clockDate, 10);
  const at = (offsetDays) => parseDateTime(`${addDaysToDateString(clockDate, offsetDays)}T09:00`);
  const clock = at(0);

  const festival = await Festival.create({
    key: 'festival',
    title: 'University Technology Festival',
    firstDate,
    clock,
    datesLocked: true, // Published events exist, so the dates are locked.
  });

  const events = [
    // Organizer One
    { code: 'COMP101', title: 'Speed Coding Challenge', description: 'Teams solve timed programming problems.', format: 'Competition', capacity: 30, fee: 1000, opening: at(-4), closing: at(-2), organizer: organizer1._id },
    { code: 'COMP102', title: 'Robotics Race', description: 'Teams race autonomous robots on the festival track.', format: 'Competition', capacity: 20, fee: 2000, opening: at(-1), closing: at(1), organizer: organizer1._id },
    { code: 'WORK101', title: 'Web Development Workshop', description: 'Hands-on introduction to building web applications.', format: 'Workshop', capacity: 30, fee: 500, opening: at(-1), closing: at(1), organizer: organizer1._id },
    { code: 'WORK102', title: 'Data Science Workshop', description: 'Practical data analysis with real datasets.', format: 'Workshop', capacity: 25, fee: 750, opening: at(2), closing: at(4), organizer: organizer1._id },
    // Organizer Two
    { code: 'COMP201', title: 'Hackathon', description: 'Teams build a working prototype in a limited time.', format: 'Competition', capacity: 30, fee: 1500, opening: at(-1), closing: at(1), organizer: organizer2._id },
    { code: 'COMP202', title: 'Game Development Contest', description: 'Teams present an original playable game.', format: 'Competition', capacity: 15, fee: 1200, opening: at(2), closing: at(4), organizer: organizer2._id },
    { code: 'WORK201', title: 'Cybersecurity Workshop', description: 'Foundations of securing systems and networks.', format: 'Workshop', capacity: 30, fee: 0, opening: at(-5), closing: at(-3), organizer: organizer2._id },
    { code: 'WORK202', title: 'Artificial Intelligence Workshop', description: 'Introduction to modern artificial intelligence tools.', format: 'Workshop', capacity: 30, fee: 1000, opening: at(4), closing: at(6), organizer: organizer2._id },
  ];
  await Event.insertMany(events.map((event) => ({ ...event, status: 'published' })));

  const participant = await ensureSeedParticipant();
  const judges = await ensureSeedJudges();
  await backfillInvoices(festival.clock);
  return {
    seeded: true,
    festival: { title: festival.title, firstDate, clock: clock.toISOString() },
    accounts: [admin.email, organizer1.email, organizer2.email, ...(participant ? [participant.email] : []), ...judges.map((judge) => judge.email)],
    participant: participant ? participant.email : null,
    judges: judges.map((judge) => judge.email),
    eventCodes: events.map((event) => event.code),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // CLI entry (npm run seed): load .env from the repo root, then seed the
  // database named by MONGODB_URI — this is how the production (Atlas)
  // database is seeded once from a local machine after deploying to Vercel.
  (async () => {
    await import('./loadEnv.js');
    const { connectToDatabase } = await import('./db.js');
    const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/csc336-p06-festival';
    try {
      await connectToDatabase(uri);
      const result = await seedDatabase({ reset: process.env.SEED_RESET === 'true' });
      console.log(result.seeded ? `Seeded festival starting ${result.festival.firstDate} with events ${result.eventCodes.join(', ')}` : result.reason);
      await mongoose.disconnect();
    } catch (err) {
      console.error('Seed failed:', err.message);
      process.exit(1);
    }
  })();
}
