CREATE INDEX leads_created_at_id_idx ON leads (created_at DESC, id DESC);
CREATE INDEX leads_team_created_at_id_idx ON leads (team, created_at DESC, id DESC);
CREATE INDEX notes_lead_id_idx ON notes (lead_id);

CREATE TABLE lead_submissions (
  submission_id TEXT PRIMARY KEY,
  lead_id INTEGER NOT NULL REFERENCES leads(id)
);

INSERT INTO lead_submissions (submission_id, lead_id)
SELECT submission_id, MIN(id)
FROM leads
WHERE submission_id IS NOT NULL AND submission_id <> ''
GROUP BY submission_id;

ALTER TABLE outbox ADD COLUMN submission_id TEXT;
CREATE UNIQUE INDEX outbox_submission_id_unique_idx
  ON outbox (submission_id)
  WHERE submission_id IS NOT NULL;
