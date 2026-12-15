import express from 'express';
import { requireAuth } from '../middleware/authMiddleware.js';
import { resumeAfterApproval } from '../services/agentOrchestrator.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createTaskRoutes(repos) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/tasks', wrap(async (req, res) => {
    res.json({ tasks: await repos.tasks.list(req.user.id), pendingApprovals: await repos.approvals.listByUser(req.user.id, 'pending') });
  }));

  router.delete('/tasks/:id', wrap(async (req, res) => {
    if (!(await repos.tasks.delete(req.user.id, req.params.id))) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  }));

  router.get('/approvals', wrap(async (req, res) => res.json({ approvals: await repos.approvals.listByUser(req.user.id) })));

  router.post('/approvals/:id/resolve', wrap(async (req, res) => {
    const approval = await repos.approvals.get(req.user.id, req.params.id);
    if (!approval) return res.status(404).json({ error: 'Not found' });
    if (approval.status !== 'pending') return res.status(409).json({ error: 'Already resolved' });
    const decision = req.body?.decision === 'approve' ? 'approve' : 'reject';
    res.json(await resumeAfterApproval({ repos, user: req.user, approval, decision }));
  }));

  return router;
}
