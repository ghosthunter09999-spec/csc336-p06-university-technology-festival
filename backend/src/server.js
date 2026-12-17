import './loadEnv.js';
import app from './app.js';
import { connectToDatabase } from './db.js';

const port = process.env.PORT || 5000;
const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/csc336-p06-festival';

connectToDatabase(uri)
  .then(() => {
    app.listen(port, () => console.log(`Server listening on port ${port}`));
  })
  .catch((err) => {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1);
  });
