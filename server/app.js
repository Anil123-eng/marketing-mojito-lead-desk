import express from 'express';
import { createMailer } from './lib/mailer.js';
import { leadScope } from './lib/access.js';
import { runDigest } from './lib/digest.js';
import { currentIstDayWindow } from './lib/time.js';

const TEAMS = ['sales', 'accounts'];

export function createApp({ db, mailer = createMailer(db), clock = () => new Date() } = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get('x-user-id'));
    if (!id) return null;
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  }

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.get('/api/users', (req, res) => {
    res.json(db.prepare('SELECT id, name, role, team FROM users ORDER BY id').all());
  });

  // Public enquiry form.
  app.post('/api/leads', async (req, res) => {
    const { name, email, phone, message, team, submission_id } = req.body ?? {};
    if (!name?.trim() || !email?.includes('@') || !message?.trim()) {
      return res.status(400).json({ error: 'Name, a valid email and a message are required' });
    }
    const leadTeam = TEAMS.includes(team) ? team : 'sales';

    const submissionId = typeof submission_id === 'string' && submission_id.trim() ? submission_id.trim() : null;
    const thankYou = {
      to: email.trim(),
      subject: 'Thanks for your enquiry',
      body: `Hi ${name.trim()}, thanks for getting in touch. Our ${leadTeam} team will reply shortly.`,
      submissionId,
    };

    let leadId;
    let duplicate = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (submissionId) {
        const existing = db
          .prepare('SELECT lead_id FROM lead_submissions WHERE submission_id = ?')
          .get(submissionId);
        if (existing) {
          leadId = existing.lead_id;
          duplicate = true;
          db.exec('COMMIT');
          return res.status(200).json({ id: Number(leadId), duplicate });
        }
      }

      const result = db
        .prepare('INSERT INTO leads (name, email, phone, message, team, submission_id) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name.trim(), email.trim(), phone ?? null, message.trim(), leadTeam, submissionId);
      leadId = Number(result.lastInsertRowid);

      if (submissionId) {
        db.prepare('INSERT INTO lead_submissions (submission_id, lead_id) VALUES (?, ?)').run(submissionId, leadId);
      }
      mailer.enqueue(thankYou);
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The transaction may already have been rolled back by the database.
      }
      throw err;
    }

    res.status(201).json({ id: leadId, duplicate });
  });

  app.get('/api/stats', (req, res) => {
    const { start, end } = currentIstDayWindow(clock());
    const { leadsToday } = db
      .prepare('SELECT COUNT(*) AS leadsToday FROM leads WHERE created_at >= ? AND created_at < ?')
      .get(start.toISOString(), end.toISOString());
    res.json({ leadsToday });
  });

  app.get('/api/leads', requireUser, (req, res) => {
    const scope = leadScope(req.user);
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 50;
    const params = [...scope.params];
    let cursorWhere = '';
    if (req.query.before_created_at && req.query.before_id) {
      const beforeId = Number.parseInt(req.query.before_id, 10);
      if (Number.isFinite(beforeId)) {
        cursorWhere = ' AND (leads.created_at < ? OR (leads.created_at = ? AND leads.id < ?))';
        params.push(req.query.before_created_at, req.query.before_created_at, beforeId);
      }
    }
    params.push(limit + 1);
    const rows = db
      .prepare(
        `SELECT leads.*, users.name AS owner_name, COALESCE(note_counts.notes_count, 0) AS notes_count
         FROM leads
         LEFT JOIN users ON users.id = leads.owner_id
         LEFT JOIN (SELECT lead_id, COUNT(*) AS notes_count FROM notes GROUP BY lead_id) AS note_counts
           ON note_counts.lead_id = leads.id
         WHERE ${scope.where}${cursorWhere}
         ORDER BY leads.created_at DESC, leads.id DESC
         LIMIT ?`,
      )
      .all(...params);

    res.json(rows);
  });

  app.get('/api/leads/:id', requireUser, (req, res) => {
    const scope = leadScope(req.user);
    const lead = db
      .prepare(`SELECT leads.* FROM leads WHERE leads.id = ? AND ${scope.where}`)
      .get(Number(req.params.id), ...scope.params);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const notes = db
      .prepare(
        `SELECT notes.id, notes.content AS text, notes.created_at, users.name AS author
         FROM notes JOIN users ON users.id = notes.author_id
         WHERE notes.lead_id = ? ORDER BY notes.created_at`,
      )
      .all(lead.id);

    res.json({ ...lead, notes });
  });

  app.post('/api/leads/:id/notes', requireUser, (req, res) => {
    const text = req.body?.text?.trim();
    if (!text) return res.status(400).json({ error: 'Note text is required' });
    const scope = leadScope(req.user);
    const lead = db
      .prepare(`SELECT leads.id FROM leads WHERE leads.id = ? AND ${scope.where}`)
      .get(Number(req.params.id), ...scope.params);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    const result = db
      .prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
      .run(lead.id, req.user.id, text, text);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  // Called by the scheduler every morning at 9:00 AM IST.
  app.post('/api/internal/digest', async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
