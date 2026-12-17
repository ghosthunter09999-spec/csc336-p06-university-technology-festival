import app from '../backend/src/app.js';
import { connectToDatabase } from '../backend/src/db.js';

// Vercel serverless entry point. All /api/* requests are rewritten here
// (see vercel.json); the Express app keeps seeing the original /api/* URL.
// The MongoDB connection is established lazily and cached across warm
// invocations by connectToDatabase.
export default async function handler(req, res) {
  try {
    await connectToDatabase();
  } catch (err) {
    console.error('MongoDB connection failed:', err.message);
    return res.status(503).json({
      message:
        'Database connection failed. Check that MONGODB_URI is set correctly in the Vercel project environment variables and that MongoDB Atlas allows network access.',
    });
  }
  return app(req, res);
}
