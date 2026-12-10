import { Router } from 'express';
import { db } from '../db.js';
import { requireAuth, requirePermission, audit } from '../middleware.js';
import { broadcastToAll } from '../sse.js';

const router = Router();
router.use(requireAuth);

function listActive() {
  return db.prepare(`
    SELECT a.id, a.message, a.is_urgent, a.is_active, a.sort_order, a.created_by, a.created_at, a.updated_at,
           u.name AS created_by_name
    FROM announcements a
    LEFT JOIN users u ON u.id = a.created_by
    WHERE a.is_active = 1
    ORDER BY a.sort_order ASC, a.id DESC
  `).all();
}

function listAll() {
  return db.prepare(`
    SELECT a.id, a.message, a.is_urgent, a.is_active, a.sort_order, a.created_by, a.created_at, a.updated_at,
           u.name AS created_by_name
    FROM announcements a
    LEFT JOIN users u ON u.id = a.created_by
    ORDER BY a.is_active DESC, a.sort_order ASC, a.id DESC
  `).all();
}

function emitUpdated() {
  broadcastToAll('announcements-updated', { announcements: listActive(), at: Date.now() });
}

router.get('/active', (req, res) => {
  res.json({ announcements: listActive() });
});

router.get('/', requirePermission('announcements.manage'), (req, res) => {
  res.json({ announcements: listAll() });
});

router.post('/', requirePermission('announcements.manage'), (req, res) => {
  const message = String(req.body?.message || '').trim();
  if (!message) return res.status(400).json({ error: 'Message is required' });
  if (message.length > 1500) return res.status(400).json({ error: 'Message must be 1500 characters or fewer' });
  const is_urgent = req.body?.is_urgent ? 1 : 0;
  const is_active = req.body?.is_active === false || req.body?.is_active === 0 ? 0 : 1;
  const sort_order = Number.isFinite(Number(req.body?.sort_order)) ? Math.trunc(Number(req.body.sort_order)) : 0;

  const r = db.prepare(`
    INSERT INTO announcements (message, is_urgent, is_active, sort_order, created_by)
    VALUES (?, ?, ?, ?, ?)
  `).run(message, is_urgent, is_active, sort_order, req.user.id);
  const id = Number(r.lastInsertRowid);
  audit(req, 'announcement.create', 'announcement', id, message.slice(0, 120));
  emitUpdated();
  const row = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  res.json({ ok: true, announcement: row });
});

router.put('/:id', requirePermission('announcements.manage'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Announcement not found' });

  const message = req.body?.message !== undefined ? String(req.body.message).trim() : existing.message;
  if (!message) return res.status(400).json({ error: 'Message is required' });
  if (message.length > 1500) return res.status(400).json({ error: 'Message must be 1500 characters or fewer' });
  const is_urgent = req.body?.is_urgent !== undefined ? (req.body.is_urgent ? 1 : 0) : existing.is_urgent;
  const is_active = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;
  const sort_order = req.body?.sort_order !== undefined && Number.isFinite(Number(req.body.sort_order))
    ? Math.trunc(Number(req.body.sort_order))
    : existing.sort_order;

  db.prepare(`
    UPDATE announcements
    SET message = ?, is_urgent = ?, is_active = ?, sort_order = ?, updated_at = datetime('now','+6 hours')
    WHERE id = ?
  `).run(message, is_urgent, is_active, sort_order, id);
  audit(req, 'announcement.update', 'announcement', id, `active=${is_active} urgent=${is_urgent}`);
  emitUpdated();
  const row = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  res.json({ ok: true, announcement: row });
});

router.delete('/:id', requirePermission('announcements.manage'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Announcement not found' });
  db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  audit(req, 'announcement.delete', 'announcement', id, existing.message.slice(0, 120));
  emitUpdated();
  res.json({ ok: true });
});

export default router;
