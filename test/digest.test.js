import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { digestWindow, runDigest } from '../server/lib/digest.js';

test('digest window uses explicit IST midnight boundaries', () => {
  const { ymd, start, end } = digestWindow(new Date('2026-12-24T03:30:00.000Z'));
  assert.equal(ymd, '2026-12-23');
  assert.equal(start.toISOString(), '2026-12-22T18:30:00.000Z');
  assert.equal(end.toISOString(), '2026-12-23T18:30:00.000Z');
});

test('digest includes leads at both late-night IST boundaries', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const insert = db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)');
  insert.run('Just after midnight', 'early@example.test', 'x', 'sales', '2026-12-22T18:30:00.001Z');
  insert.run('Just before midnight', 'late@example.test', 'x', 'accounts', '2026-12-23T18:29:59.999Z');
  insert.run('Next day midnight', 'next@example.test', 'x', 'sales', '2026-12-23T18:30:00.000Z');
  let sent;
  const result = await runDigest(db, { async send(message) { sent = message; } }, new Date('2026-12-24T03:30:00.000Z'));
  assert.equal(result.count, 2);
  assert.match(sent.body, /Just after midnight/);
  assert.match(sent.body, /Just before midnight/);
  assert.doesNotMatch(sent.body, /Next day midnight/);
  db.close();
});
