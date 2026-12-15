import express from 'express';
import { env } from '../config/env.js';
import { clearSessionCookie, hashPassword, setSessionCookie, signSessionToken, verifyPassword } from '../services/authService.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createAuthRoutes(repos) {
  const router = express.Router();

  router.get('/session', (req, res) => {
    res.json({
      authenticated: Boolean(req.user), user: req.user, authMode: env.authMode,
      pinRequired: env.authMode === 'owner' && Boolean(env.ownerPin), geminiConfigured: Boolean(env.geminiApiKey)
    });
  });

  router.post('/owner-unlock', wrap(async (req, res) => {
    if (env.authMode !== 'owner') return res.status(400).json({ error: 'Only available in owner mode.' });
    const pin = String(req.body?.pin || '');
    if (env.ownerPin && pin !== env.ownerPin) return res.status(401).json({ error: 'Invalid PIN' });
    const owner = await repos.users.getOwner();
    const token = signSessionToken({ userId: owner.id, role: owner.role });
    setSessionCookie(res, token);
    res.json({ user: owner, token });
  }));

  router.post('/register', wrap(async (req, res) => {
    if (env.authMode !== 'multiuser') return res.status(403).json({ error: 'Registration disabled in owner mode.' });
    const { email, name, password } = req.body || {};
    if (!email || !name || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'Valid name, email, and password (6+ chars) required.' });
    }
    if (await repos.users.findByEmailWithHash(email)) return res.status(409).json({ error: 'Email already registered.' });
    const role = env.adminEmail && email.trim().toLowerCase() === env.adminEmail ? 'owner' : 'user';
    const user = await repos.users.create({ email, name, passwordHash: hashPassword(password), role });
    const token = signSessionToken({ userId: user.id, role: user.role });
    setSessionCookie(res, token);
    res.status(201).json({ user, token });
  }));

  router.post('/login', wrap(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Email and password required.' });
    const found = await repos.users.findByEmailWithHash(email);
    if (!found || !verifyPassword(password, found.password_hash)) return res.status(401).json({ error: 'Invalid credentials.' });
    const token = signSessionToken({ userId: found.id, role: found.role });
    setSessionCookie(res, token);
    res.json({ user: { id: found.id, email: found.email, name: found.name, role: found.role, created_at: found.created_at }, token });
  }));

  router.post('/logout', (_req, res) => { clearSessionCookie(res); res.json({ ok: true }); });
  return router;
}
