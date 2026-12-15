import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { initDatabase } from './db/database.js';
import { createRepositories } from './db/repositories.js';
import { attachAuth, requireAuth } from './middleware/authMiddleware.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createChatRoutes } from './routes/chatRoutes.js';
import { createMemoryRoutes } from './routes/memoryRoutes.js';
import { createSettingsRoutes } from './routes/settingsRoutes.js';
import { createTaskRoutes } from './routes/taskRoutes.js';
import { createUploadRoutes } from './routes/uploadRoutes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');

export async function createApp(dbPath = env.dbPath) {
  const db = await initDatabase(dbPath);
  const repos = createRepositories(db);
  const app = express();

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.use(express.json({ limit: '4mb' }));
  app.use(attachAuth(repos));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true, app: 'RIWO AI', model: env.geminiModel,
      geminiConfigured: Boolean(env.geminiApiKey),
      tursoConnected: Boolean(env.tursoDatabaseUrl),
      authMode: env.authMode
    });
  });

  app.use('/api/auth', createAuthRoutes(repos));
  app.use('/api', createChatRoutes(repos));
  app.use('/api/memories', createMemoryRoutes(repos));
  app.use('/api', createTaskRoutes(repos));
  app.use('/api/uploads', createUploadRoutes(repos));
  app.use('/api/settings', createSettingsRoutes(repos));


  const tempImages = new Map();
  app.post('/api/images/prepare', requireAuth, (req, res) => {
    const raw = String(req.body?.imageData || '');
    const match = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return res.status(400).json({ error: 'Invalid image data' });
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 6 * 1024 * 1024) return res.status(400).json({ error: 'Image too large' });
    const now = Date.now();
    for (const [k, v] of tempImages.entries()) {
      if (v.expiresAt < now || tempImages.size > 30) tempImages.delete(k);
    }
    const id = crypto.randomUUID();
    const ext = match[1] === 'png' ? 'png' : match[1] === 'webp' ? 'webp' : 'jpg';
    tempImages.set(id, { buf, mime: `image/${match[1] === 'jpg' ? 'jpeg' : match[1]}`, ext, expiresAt: now + 15 * 60 * 1000 });
    res.json({ downloadPath: `/api/images/${id}` });
  });

  app.get('/api/images/:id', (req, res) => {
    const item = tempImages.get(req.params.id);
    if (!item || item.expiresAt < Date.now()) {
      tempImages.delete(req.params.id);
      return res.status(404).send('Image expired');
    }
    res.setHeader('Content-Type', item.mime);
    res.setHeader('Content-Disposition', `attachment; filename="riwo-ai-${req.params.id.slice(0, 6)}.${item.ext}"`);
    res.send(item.buf);
  });

  app.use(express.static(publicDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use(errorHandler);
  return { app, db, repos };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app } = await createApp();
  app.listen(env.port, () => console.log(`[RIWO AI] http://localhost:${env.port}`));
}
