import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

test('health check responds', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test('enquiry form creates a lead and sends a thank-you email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});

test('enquiry form rejects a missing email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', { method: 'POST', body: { name: 'A', message: 'Hi' } });
  assert.equal(res.status, 400);
  await t.close();
});

test('admin can list leads', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@mail.example', message: 'Hi' } });
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});

test('stats counts persisted leads using the current IST day across app instances', async () => {
  const now = new Date('2026-12-24T03:30:00.000Z'); // 9:00 AM IST
  const t = await startTestServer({ clock: () => now });
  const insert = t.db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)');
  insert.run('Before day', 'before@example.test', 'x', '2026-12-23T18:29:59.999Z');
  insert.run('Start day', 'start@example.test', 'x', '2026-12-23T18:30:00.000Z');
  insert.run('End day', 'end@example.test', 'x', '2026-12-24T18:29:59.999Z');
  insert.run('Next day', 'next@example.test', 'x', '2026-12-24T18:30:00.000Z');

  const secondInstance = await startTestServer({ db: t.db, clock: () => now });
  const res = await secondInstance.request('/api/stats');
  assert.deepEqual(res.body, { leadsToday: 2 });
  await secondInstance.close();
  await t.close();
});

test('lead list uses bounded queries and stable cursor pagination through the last page', async () => {
  const t = await startTestServer({ trackQueries: true });
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  const insert = t.db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 121; i += 1) {
    const timestamp = new Date(Date.UTC(2026, 0, 1) + Math.floor(i / 2) * 1000).toISOString();
    insert.run(`Lead ${i}`, `lead${i}@example.test`, 'x', timestamp);
  }
  t.db.prepare('UPDATE leads SET owner_id = 1 WHERE id = 1').run();
  t.db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (1, 1, ?, ?)')
    .run('Follow up', 'Follow up');

  t.resetQueryCount();
  const first = await t.request('/api/leads?limit=50', { userId: 1 });
  assert.equal(t.queryCount, 2); // user lookup plus one joined/aggregated list query
  assert.equal(first.body.length, 51);
  const collected = first.body.slice(0, 50).map((lead) => lead.id);
  let last = first.body[49];
  insert.run('New arrival', 'new@example.test', 'x', '2027-01-01T00:00:00.000Z');
  let page = await t.request(
    `/api/leads?limit=50&before_created_at=${encodeURIComponent(last.created_at)}&before_id=${last.id}`,
    { userId: 1 },
  );
  assert.equal(page.body.length, 51);
  collected.push(...page.body.slice(0, 50).map((lead) => lead.id));
  last = page.body[49];
  page = await t.request(
    `/api/leads?limit=50&before_created_at=${encodeURIComponent(last.created_at)}&before_id=${last.id}`,
    { userId: 1 },
  );
  assert.equal(page.body.length, 21);
  collected.push(...page.body.map((lead) => lead.id));
  assert.equal(new Set(collected).size, 121);
  assert.equal(collected.length, 121);
  const finalLead = page.body.find((lead) => lead.id === 1);
  assert.equal(finalLead.owner_name, 'User 1');
  assert.equal(finalLead.notes_count, 1);
  await t.close();
});

test('lead detail and notes enforce manager team scope while admin retains access', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'manager', team: 'sales' });
  addUser(t.db, { id: 2, role: 'manager', team: 'accounts' });
  addUser(t.db, { id: 3, role: 'admin', team: 'sales' });
  const salesLead = t.db
    .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
    .run('Sales', 'sales@example.test', 'x', 'sales').lastInsertRowid;
  const accountsLead = t.db
    .prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)')
    .run('Accounts', 'accounts@example.test', 'x', 'accounts').lastInsertRowid;

  assert.deepEqual((await t.request('/api/leads', { userId: 1 })).body.map((lead) => lead.team), ['sales']);
  assert.deepEqual((await t.request('/api/leads', { userId: 2 })).body.map((lead) => lead.team), ['accounts']);
  assert.equal((await t.request(`/api/leads/${accountsLead}`, { userId: 1 })).status, 404);
  assert.equal((await t.request(`/api/leads/${accountsLead}/notes`, {
    method: 'POST', userId: 1, body: { text: 'Not allowed' },
  })).status, 404);
  assert.equal((await t.request(`/api/leads/${salesLead}`, { userId: 3 })).status, 200);
  assert.equal((await t.request('/api/leads', { userId: 3 })).body.length, 2);
  await t.close();
});

test('repeated and concurrent submission IDs create one lead and one formatted outbox record', async () => {
  const t = await startTestServer();
  const body = {
    name: 'Test Person', email: 'test@mail.example', message: 'Hello', team: 'sales', submission_id: 'stable-key-1',
  };
  const [first, concurrent] = await Promise.all([
    t.request('/api/leads', { method: 'POST', body }),
    t.request('/api/leads', { method: 'POST', body }),
  ]);
  const retry = await t.request('/api/leads', { method: 'POST', body });
  assert.equal(first.body.id, concurrent.body.id);
  assert.equal(first.body.id, retry.body.id);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM lead_submissions').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  const outbox = t.db.prepare('SELECT * FROM outbox').get();
  assert.equal(outbox.submission_id, 'stable-key-1');
  assert.equal(outbox.subject, 'Thanks for your enquiry');
  assert.equal(outbox.body, 'Hi Test Person, thanks for getting in touch. Our sales team will reply shortly.');
  await t.close();
});

test('failed outbox enqueue rolls back lead and submission key', async () => {
  const t = await startTestServer({ mailer: { enqueue() { throw new Error('outbox unavailable'); }, async send() {} } });
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello', submission_id: 'rollback-key' },
  });
  assert.equal(res.status, 500);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM lead_submissions').get().n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
  await t.close();
});
