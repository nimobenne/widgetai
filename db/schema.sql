CREATE TABLE IF NOT EXISTS usage_counters (
  key text PRIMARY KEY,
  count int NOT NULL CHECK (count >= 0),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_counters_expiry_idx ON usage_counters(expires_at);
UPDATE usage_counters SET expires_at = now() + interval '24 hours'
WHERE key LIKE 'session:%' AND expires_at = 'infinity'::timestamptz;

CREATE TABLE IF NOT EXISTS questions (
  site_id text NOT NULL,
  question text NOT NULL CHECK (char_length(question) <= 500),
  answered boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS questions_created_at_idx ON questions(created_at);

CREATE TABLE IF NOT EXISTS widget_handoff_daily (
  site_id text NOT NULL,
  day date NOT NULL,
  count int NOT NULL CHECK (count >= 0),
  PRIMARY KEY (site_id, day)
);

CREATE TABLE IF NOT EXISTS widget_question_daily (
  site_id text NOT NULL,
  day date NOT NULL,
  count int NOT NULL CHECK (count >= 0),
  PRIMARY KEY (site_id, day)
);
INSERT INTO widget_question_daily(site_id, day, count)
SELECT site_id, (created_at AT TIME ZONE 'UTC')::date, count(*)::int FROM questions GROUP BY 1, 2
ON CONFLICT (site_id, day) DO UPDATE SET count = GREATEST(widget_question_daily.count, EXCLUDED.count);

CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS doc_chunks (
  id text PRIMARY KEY,
  site_id text NOT NULL,
  url text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  embedding vector(1536),
  fts tsvector GENERATED ALWAYS AS (setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')) STORED
);
CREATE INDEX IF NOT EXISTS doc_chunks_fts_idx ON doc_chunks USING gin(fts);
