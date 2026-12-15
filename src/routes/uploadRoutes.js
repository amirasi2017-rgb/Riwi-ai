import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/authMiddleware.js';

fs.mkdirSync(env.uploadDir, { recursive: true });
const ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.txt', '.md', '.csv', '.json']);
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf', 'text/plain', 'text/markdown', 'text/csv', 'application/json']);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, env.uploadDir),
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: env.maxUploadBytes },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXT.has(ext) && (ALLOWED_MIME.has(file.mimetype) || file.mimetype === 'application/octet-stream')) return cb(null, true);
    return cb(new Error(`Unsupported file type (${file.originalname})`));
  }
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createUploadRoutes(repos) {
  const router = express.Router();
  router.use(requireAuth);

  router.post('/', upload.single('file'), wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const ext = path.extname(req.file.originalname).toLowerCase();
    let mime = req.file.mimetype;
    if (mime === 'application/octet-stream') {
      mime = ext === '.md' ? 'text/markdown' : ext === '.csv' ? 'text/csv' : ext === '.json' ? 'application/json' : 'text/plain';
    }
    const attachment = await repos.attachments.create(req.user.id, {
      conversationId: req.body?.conversationId || null,
      originalName: req.file.originalname, storedName: req.file.filename, mimeType: mime, sizeBytes: req.file.size
    });
    res.status(201).json({ attachment });
  }));

  router.get('/:id', wrap(async (req, res) => {
    const att = await repos.attachments.get(req.user.id, req.params.id);
    if (!att) return res.status(404).json({ error: 'Not found' });
    const fullPath = path.join(env.uploadDir, att.stored_name);
    if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Missing file' });
    res.setHeader('Content-Type', att.mime_type);
    res.sendFile(fullPath);
  }));

  return router;
}
