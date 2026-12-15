import { env } from '../config/env.js';
import { COOKIE_NAME, parseCookies, verifySessionToken } from '../services/authService.js';

export function attachAuth(repos) {
  return async (req, _res, next) => {
    try {
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      const cookies = parseCookies(req);
      const token = bearer || cookies[COOKIE_NAME];
      const claims = token ? verifySessionToken(token) : null;

      if (claims?.userId) {
        const user = await repos.users.findById(claims.userId);
        if (user) {
          if (env.adminEmail && user.email.toLowerCase() === env.adminEmail && user.role !== 'owner') {
            await repos.users.updateRole(user.id, 'owner');
            user.role = 'owner';
          }
          req.user = user;
          return next();
        }
      }
      if (env.authMode === 'owner' && !env.ownerPin) {
        req.user = await repos.users.getOwner();
        return next();
      }
      req.user = null;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required', authMode: env.authMode, pinRequired: env.authMode === 'owner' && Boolean(env.ownerPin) });
  }
  return next();
}
