import express from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createSettingsRoutes(repos) {
  const router = express.Router();
  router.use(requireAuth);
  router.get('/', wrap(async (req, res) => res.json({ settings: await repos.settings.get(req.user.id) })));
  router.put('/', wrap(async (req, res) => res.json({ settings: await repos.settings.update(req.user.id, req.body || {}) })));
  return router;
}
