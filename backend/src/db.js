import mongoose from 'mongoose';

// Cache the Mongoose connection on globalThis so warm serverless
// invocations on Vercel reuse it instead of opening a new connection
// (and exhausting Atlas connection limits) on every request.
let cached = globalThis.__csc336MongooseCache;
if (!cached) {
  cached = { conn: null, promise: null };
  globalThis.__csc336MongooseCache = cached;
}

export async function connectToDatabase(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error('MONGODB_URI is not configured.');
  }
  if (cached.conn && mongoose.connection.readyState === 1) {
    return cached.conn;
  }
  if (!cached.promise) {
    cached.promise = mongoose
      .connect(uri, {
        serverSelectionTimeoutMS: 8000,
        maxPoolSize: 10,
      })
      .then((mongooseInstance) => {
        cached.conn = mongooseInstance;
        return mongooseInstance;
      })
      .catch((err) => {
        // Clear the cache so the next invocation can retry.
        cached.promise = null;
        cached.conn = null;
        throw err;
      });
  }
  return cached.promise;
}
