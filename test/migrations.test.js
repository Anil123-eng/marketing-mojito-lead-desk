import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../server/db.js';

const migrationSource = new URL('../server/migrations/', import.meta.url);

async function makeMigrationDir(names) {
  const dir = await mkdtemp(join(tmpdir(), 'lead-desk-migrations-'));
  for (const name of names) {
    const sql = await readFile(new URL(name, migrationSource), 'utf8');
    await writeFile(join(dir, name), sql);
  }
  return dir;
}

test('migration 004 restores note content and preserves populated content', async () => {
  const dir = await makeMigrationDir(['001_init.sql', '002_notes.sql']);
  const db = openDb(':memory:');
  try {
    migrate(db, dir);
    db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (1, ?, ?, ?, ?)')
      .run('Author', 'author@example.test', 'admin', 'sales');
    const leadId = db.prepare('INSERT INTO leads (name, email, message) VALUES (?, ?, ?)')
      .run('Lead', 'lead@example.test', 'x').lastInsertRowid;
    db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, 1, ?)').run(leadId, 'Original note');
    await writeFile(join(dir, '003_notes_content.sql'), await readFile(new URL('003_notes_content.sql', migrationSource), 'utf8'));
    assert.deepEqual(migrate(db, dir), ['003_notes_content.sql']);
    await writeFile(join(dir, '004_notes_content_backfill.sql'), await readFile(new URL('004_notes_content_backfill.sql', migrationSource), 'utf8'));
    db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, 1, ?, ?)')
      .run(leadId, 'Older source', 'Already formatted');
    migrate(db, dir);
    const rows = db.prepare('SELECT body, content FROM notes ORDER BY id').all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { body: 'Original note', content: 'Original note' },
      { body: 'Older source', content: 'Already formatted' },
    ]);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('migration 005 maps duplicate historical IDs to the lowest lead without changing leads', async () => {
  const dir = await makeMigrationDir([
    '001_init.sql', '002_notes.sql', '003_notes_content.sql', '004_notes_content_backfill.sql',
  ]);
  const db = openDb(':memory:');
  try {
    migrate(db, dir);
    const insert = db.prepare('INSERT INTO leads (id, name, email, message, submission_id) VALUES (?, ?, ?, ?, ?)');
    insert.run(10, 'First', 'first@example.test', 'first body', 'old-duplicate');
    insert.run(11, 'Second', 'second@example.test', 'second body', 'old-duplicate');
    const before = db.prepare('SELECT * FROM leads ORDER BY id').all();
    await writeFile(join(dir, '005_lead_indexes_and_submission_keys.sql'),
      await readFile(new URL('005_lead_indexes_and_submission_keys.sql', migrationSource), 'utf8'));
    assert.deepEqual(migrate(db, dir), ['005_lead_indexes_and_submission_keys.sql']);
    assert.deepEqual(db.prepare('SELECT * FROM leads ORDER BY id').all(), before);
    assert.deepEqual(db.prepare('SELECT submission_id, lead_id FROM lead_submissions').all().map((row) => ({ ...row })), [
      { submission_id: 'old-duplicate', lead_id: 10 },
    ]);
    assert.throws(() => db.prepare('INSERT INTO lead_submissions (submission_id, lead_id) VALUES (?, ?)')
      .run('old-duplicate', 11));
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
