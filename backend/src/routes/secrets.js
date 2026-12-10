import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db, SUPER_ADMIN_EMAIL } from '../db.js';
import { requireAuth, requirePermission, audit, refreshJwtSecret } from '../middleware.js';
import { resetSettingsCache } from '../config.js';

const router = Router();
router.use(requireAuth);

/**
 * Secret configuration status. Returns only whether each secret is configured
 * and when it was last rotated — never the actual secret values.
 */
router.get('/secrets/status', requirePermission('system.manage_secrets'), (_req, res) => {
  const jwtRow = db.prepare("SELECT value, updated_at FROM settings WHERE key = 'jwt_secret'").get();
  const envJwt = Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.trim());
  const adminUser = db.prepare(
    'SELECT id, password_hash, password_must_change, updated_at FROM users WHERE lower(email) = lower(?)',
  ).get(SUPER_ADMIN_EMAIL);

  res.json({
    jwt_secret: {
      configured: Boolean(jwtRow?.value && jwtRow.value.trim()) || envJwt,
      source: envJwt ? 'env' : jwtRow ? 'database' : 'none',
      last_rotated: jwtRow?.updated_at ?? null,
    },
    super_admin_password: {
      configured: Boolean(adminUser?.password_hash),
      email: SUPER_ADMIN_EMAIL,
      password_must_change: Boolean(adminUser?.password_must_change),
      last_set: adminUser?.updated_at ?? null,
    },
  });
});

/**
 * Rotate the JWT signing key. The new key is stored in the settings table
 * (key 'jwt_secret') and becomes active immediately for new tokens. Existing
 * tokens signed with the old key remain valid until they expire.
 */
router.post('/secrets/jwt-secret', requirePermission('system.manage_secrets'), (_req, res) => {
  const newSecret = crypto.randomBytes(48).toString('hex');
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('jwt_secret', ?, datetime('now','+6 hours'))",
  ).run(newSecret);
  resetSettingsCache();
  refreshJwtSecret();

  audit(_req, 'secrets.jwt_secret_rotate', 'settings', null, 'Rotated JWT signing key');
  res.json({ ok: true, message: 'JWT signing key rotated. Existing sessions remain valid until token expiry.' });
});

/**
 * Reset the super admin password. The new password is returned once in the
 * response and must be changed on next login (password_must_change = 1).
 */
router.post('/secrets/admin-password', requirePermission('system.manage_secrets'), async (_req, res) => {
  const { password } = _req.body || {};
  if (!password || typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (password.length > 128) {
    return res.status(400).json({ error: 'Password is too long' });
  }

  const adminUser = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(SUPER_ADMIN_EMAIL);
  if (!adminUser) {
    return res.status(404).json({ error: 'Super admin account not found' });
  }

  const hash = await bcrypt.hash(password, 12);
  db.prepare(
    'UPDATE users SET password_hash = ?, password_must_change = 1, is_active = 1, live_status = \'active\', token_version = token_version + 1 WHERE id = ?',
  ).run(hash, adminUser.id);

  audit(_req, 'secrets.admin_password_reset', 'users', adminUser.id, 'Reset super admin password via API');
  res.json({
    ok: true,
    message: 'Super admin password reset. The new password is shown once — save it now.',
    temporary_password: password,
    email: SUPER_ADMIN_EMAIL,
  });
});

export default router;
