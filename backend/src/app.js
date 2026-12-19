import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import authRoutes from './routes/authRoutes.js';
import publicRoutes from './routes/publicRoutes.js';
import organizerRoutes from './routes/organizerRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import participantRoutes from './routes/participantRoutes.js';
import {
  programPublicRoutes, programParticipantRoutes, programOrganizerRoutes,
  programAdminRoutes, programJudgeRoutes,
} from './routes/programRoutes.js';

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN || true }));
app.use(express.json());

app.get('/api', (req, res) => {
  res.json({
    name: 'University Technology Festival API',
    profileId: 'P06',
    baseUrl: 'https://university-festival-tech.vercel.app/api',
    documentation: 'API.md in the GitHub repository',
    examples: ['/api/home', '/api/events', '/api/program', '/api/results'],
  });
});

app.use('/api/auth', authRoutes);
app.use('/api', publicRoutes);
app.use('/api', programPublicRoutes);
app.use('/api/organizer', organizerRoutes);
app.use('/api/organizer', programOrganizerRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin', programAdminRoutes);
app.use('/api/participant', participantRoutes);
app.use('/api/participant', programParticipantRoutes);
app.use('/api/judge', programJudgeRoutes);

// When run as a long-lived server (npm start) the backend also serves the
// built frontend. On Vercel the built SPA is served from the CDN instead
// (see vercel.json outputDirectory + rewrites), so skip static serving in
// the serverless function.
const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
if (!process.env.VERCEL && fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use('/api', (req, res) => {
  res.status(404).json({ message: 'The requested resource was not found.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ message: err.message || 'Something went wrong.', ...(err.data || {}) });
});

export default app;
