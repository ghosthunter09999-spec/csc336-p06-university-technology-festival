import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

// Load .env from the repository root (where .env.example lives) and,
// as a fallback, from backend/. Existing environment variables (for
// example those set by Vercel or inline on the command line) win.
const srcDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(srcDir, '../../.env') });
dotenv.config({ path: path.join(srcDir, '../.env') });
