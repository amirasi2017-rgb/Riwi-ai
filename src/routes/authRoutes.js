import express from 'express';
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { clearSessionCookie, hashPassword, setSessionCookie, signSessionToken, verifyPassword } from '../services/authService.js';
import { isEmailConfigured, sendPasswordResetEmail } from '../services/emailService.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const hashResetCode = (code) => crypto.createHmac('sha256', env.sessionSecret).update(String(code).trim()).digest('hex');

export function createAuthRoutes(repos) {
  const router = express.Router();

  router.get('/session', (req, res) => {
    res.json({
      authenticated: Boolean(req.user), user: req.user, authMode: env.authMode,
      pinRequired: env.authMode === 'owner' && Boolean(env.ownerPin),
      geminiConfigured: Boolean(env.geminiApiKey),
      emailConfigured: isEmailConfigured()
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

  router.post('/forgot-password', wrap(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'ایمیل را وارد کنید.' });
    if (!isEmailConfigured()) {
      return res.status(503).json({ error: 'سرویس ارسال ایمیل هنوز روی سرور تنظیم نشده است.' });
    }
    const found = await repos.users.findByEmailWithHash(email);
    if (found) {
      const code = String(crypto.randomInt(100000, 999999));
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await repos.passwordResets.create({ userId: found.id, email: found.email, codeHash: hashResetCode(code), expiresAt });
      await sendPasswordResetEmail({ toEmail: found.email, toName: found.name, code });
    }
    res.json({ ok: true });
  }));

  router.post('/reset-password', wrap(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!email || !code || newPassword.length < 6) {
      return res.status(400).json({ error: 'ایمیل، کد ۶ رقمی و رمز جدید (حداقل ۶ کاراکتر) الزامی است.' });
    }
    const valid = await repos.passwordResets.findValid(email, hashResetCode(code));
    if (!valid) return res.status(400).json({ error: 'کد نامعتبر یا منقضی شده است.' });
    await repos.users.updatePassword(valid.user_id, hashPassword(newPassword));
    await repos.passwordResets.markUsed(valid.id);
    res.json({ ok: true });
  }));

  router.get('/admin/users', requireAuth, wrap(async (req, res) => {
    if (req.user.role !== 'owner') return res.status(403).json({ error: 'Forbidden' });
    const [users, stats] = await Promise.all([repos.users.listAll(), repos.users.getPlatformStats()]);
    res.json({ users, stats });
  }));

  router.patch('/admin/users/:id/role', requireAuth, wrap(async (req, res) => {
    if (req.user.role !== 'owner') return res.status(403).json({ error: 'Forbidden' });
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'Cannot change your own role' });
    const role = req.body?.role === 'owner' ? 'owner' : 'user';
    if (!(await repos.users.updateRole(req.params.id, role))) return res.status(404).json({ error: 'User not found' });
    res.json({ ok: true });
  }));

  router.delete('/admin/users/:id', requireAuth, wrap(async (req, res) => {
    if (req.user.role !== 'owner') return res.status(403).json({ error: 'Forbidden' });
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'Cannot delete your own account' });
    if (!(await repos.users.deleteUser(req.params.id))) return res.status(404).json({ error: 'User not found' });
    res.json({ ok: true });
  }));

  router.post('/logout', (_req, res) => { clearSessionCookie(res); res.json({ ok: true }); });
  return router;
}
