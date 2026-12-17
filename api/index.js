import app from '../backend/src/app.js';
import { connectToDatabase } from '../backend/src/db.js';
import { seedDatabase } from '../backend/src/seed.js';

// Vercel serverless entry point. All /api/* requests are rewritten here
// (see vercel.json); the Express app keeps seeing the original /api/* URL.
// The MongoDB connection is established lazily and cached across warm
// invocations by connectToDatabase.
//
// On the first request against an empty production database, seed the
// configured festival, admin, two organizers and published events from the
// SEED_* environment variables. seedDatabase() is a no-op once a festival
// exists, so this only ever runs once in production.
let seedPromise = globalThis.__csc336SeedPromise;

async function ensureSeeded() {
  if (!process.env.SEED_ADMIN_EMAIL) return;
  if (!seedPromise) {
    seedPromise = seedDatabase().catch((err) => {
      // Allow a later invocation to retry if seeding failed.
      seedPromise = null;
      globalThis.__csc336SeedPromise = null;
      throw err;
    });
    globalThis.__csc336SeedPromise = seedPromise;
  }
  await seedPromise;
}

export default async function handler(req, res) {
  try {
    await connectToDatabase();
    await ensureSeeded();
  } catch (err) {
    console.error('MongoDB connection failed:', err.message);
    return res.status(503).json({
      message:
        'Database connection failed. Check that MONGODB_URI is set correctly in the Vercel project environment variables and that MongoDB Atlas allows network access.',
    });
  }
  return app(req, res);
}
