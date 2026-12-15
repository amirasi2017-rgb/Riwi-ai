import express from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';

export function createSettingsRoutes(repos) {
  const router = express.Router();
  router.use(requireAuth);
  router.get('/', (req, res) => res.json({ settings: repos.settings.get(req.user.id) }));
  router.put('/', (req, res) => res.json({ settings: repos.settings.update(req.user.id, req.body || {}) }));
  return router;
}
