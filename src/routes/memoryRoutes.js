import express from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';

export function createMemoryRoutes(repos) {
  const router = express.Router();
  router.use(requireAuth);
  router.get('/', (req, res) => res.json({ memories: repos.memories.list(req.user.id) }));
  router.post('/', (req, res) => {
    const { content, category = 'general' } = req.body || {};
    if (!content || !String(content).trim()) return res.status(400).json({ error: 'Content required' });
    res.status(201).json({ memory: repos.memories.create(req.user.id, { content: String(content), category: String(category), source: 'user' }) });
  });
  router.delete('/:id', (req, res) => {
    if (!repos.memories.delete(req.user.id, req.params.id)) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  });
  return router;
}
