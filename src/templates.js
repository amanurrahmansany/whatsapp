import crypto from 'node:crypto';
import express from 'express';

const MAX_NAME = 80;
const MAX_TEXT = 4000;
const MAX_PER_ACCOUNT = 200;

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function checkInput({ name, text } = {}) {
  const clean = { name: typeof name === 'string' ? name.trim() : '', text: typeof text === 'string' ? text.trim() : '' };
  if (!clean.name || clean.name.length > MAX_NAME) throw httpError(400, `Enter a name of up to ${MAX_NAME} characters.`);
  if (!clean.text || clean.text.length > MAX_TEXT) throw httpError(400, `Enter a message of up to ${MAX_TEXT} characters.`);
  return clean;
}

/** Saved message texts. Each belongs to the account of one admin. */
export class TemplateStore {
  constructor({ db }) {
    this.db = db;
  }

  /** @param {string | null} account One account, or null for all. */
  list(account = null) {
    const columns = 'id, account, name, text, updated_at AS updatedAt, updated_by AS updatedBy';
    return account
      ? this.db.sql(`SELECT ${columns} FROM templates WHERE account = ? ORDER BY name COLLATE NOCASE, rowid`).all(account)
      : this.db.sql(`SELECT ${columns} FROM templates ORDER BY name COLLATE NOCASE, rowid`).all();
  }

  get(id) {
    return this.list().find((template) => template.id === id) || null;
  }

  create({ account, by, ...input }) {
    const { name, text } = checkInput(input);
    if (this.list(account).length >= MAX_PER_ACCOUNT) throw httpError(400, `An admin can have up to ${MAX_PER_ACCOUNT} templates.`);
    const id = crypto.randomUUID();
    this.db.sql('INSERT INTO templates (id, account, name, text, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, account, name, text, Date.now(), by);
    return this.get(id);
  }

  update(id, { by, ...input }) {
    const { name, text } = checkInput(input);
    this.db.sql('UPDATE templates SET name = ?, text = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(name, text, Date.now(), by, id);
    return this.get(id);
  }

  remove(id) {
    this.db.sql('DELETE FROM templates WHERE id = ?').run(id);
  }

  removeAccount(account) {
    this.db.sql('DELETE FROM templates WHERE account = ?').run(account);
  }
}

/** Admins manage their own templates and the master those of everybody. Operators read the ones of their admin. */
export function createTemplateRouter({ auth, templates, requireSession, requireAdmin }) {
  const router = express.Router();
  const nameOf = (id) => auth.listUsers().find((user) => user.id === id)?.username || '';
  const withOwner = (template) => ({ ...template, owner: nameOf(template.account) });
  const auditDetail = (template) => `${template.name} (${nameOf(template.account)})`;

  const handle = (fn) => (req, res, next) => {
    try {
      fn(req, res);
    } catch (err) {
      next(err);
    }
  };
  /** The template from the URL, if the user may change it. */
  const findOwn = (req) => {
    const template = templates.get(req.params.id);
    if (!template || (req.user.role !== 'master' && template.account !== req.user.id)) throw httpError(404, 'Template not found.');
    return template;
  };

  router.get('/templates', requireSession, handle((req, res) => {
    const { id, role, adminId } = req.user;
    if (role === 'operator') return res.json({ canEdit: false, templates: adminId ? templates.list(adminId).map(withOwner) : [] });
    return res.json({
      canEdit: true,
      templates: templates.list(role === 'master' ? null : id).map(withOwner),
      ...(role === 'master' ? { accounts: auth.listUsers().filter((u) => u.role !== 'operator').map((u) => ({ id: u.id, username: u.username })) } : {}),
    });
  }));

  router.post('/templates', requireAdmin, handle((req, res) => {
    let account = req.user.id;
    if (req.user.role === 'master' && req.body?.account) {
      account = auth.listUsers().find((u) => u.id === req.body.account && u.role !== 'operator')?.id;
      if (!account) throw httpError(400, 'Choose an admin.');
    }
    const template = templates.create({ name: req.body?.name, text: req.body?.text, account, by: req.actor });
    res.locals.audit = { action: 'Template created', detail: auditDetail(template) };
    return res.status(201).json({ template: withOwner(template) });
  }));

  router.put('/templates/:id', requireAdmin, handle((req, res) => {
    const template = templates.update(findOwn(req).id, { name: req.body?.name, text: req.body?.text, by: req.actor });
    res.locals.audit = { action: 'Template edited', detail: auditDetail(template) };
    return res.json({ template: withOwner(template) });
  }));

  router.delete('/templates/:id', requireAdmin, handle((req, res) => {
    const template = findOwn(req);
    templates.remove(template.id);
    res.locals.audit = { action: 'Template deleted', detail: auditDetail(template) };
    return res.json({ ok: true });
  }));

  return router;
}
