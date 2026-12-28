// SQLite store. Zero dependencies: node:sqlite ships with Node.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DB_PATH = process.env.WATCHMEN_DB || join(ROOT, 'data', 'watchmen.db');

const SCHEMA = `
-- A site we watch. Loaded from data/seed/*.json (the files are the source of truth).
CREATE TABLE IF NOT EXISTS targets (
  id            INTEGER PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  org           TEXT,
  category      TEXT NOT NULL,
  homepage      TEXT NOT NULL,
  host          TEXT NOT NULL,
  probe_url     TEXT NOT NULL,
  expect        TEXT,
  alt_probe_url TEXT,
  alt_expect    TEXT,
  status_page   TEXT,
  why           TEXT,
  seed_file     TEXT,
  active        INTEGER NOT NULL DEFAULT 1,
  added_at      TEXT NOT NULL
);

-- One pass over every target.
CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,            -- scheduled | manual
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  total       INTEGER, up INTEGER, gated INTEGER, degraded INTEGER, down INTEGER
);

-- One observation of one target.
--   up        the site answered with its own content
--   gated     an anti-bot challenge answered instead; the site itself was not seen
--   degraded  the site answered with a notice, an error page or the wrong content
--   down      server error, or no answer at all
CREATE TABLE IF NOT EXISTS checks (
  id          INTEGER PRIMARY KEY,
  target_id   INTEGER NOT NULL REFERENCES targets(id),
  run_id      INTEGER REFERENCES runs(id),
  checked_at  TEXT NOT NULL,
  state       TEXT NOT NULL,
  http        INTEGER,
  latency_ms  INTEGER,
  final_url   TEXT,
  error       TEXT,                     -- dns | timeout | refused | tls | reset | http-5xx | ...
  via         TEXT,                     -- http | alt | browser
  title       TEXT,
  note        TEXT,                     -- what the page said, in its own words
  attempts    INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS checks_target_time ON checks(target_id, checked_at);

-- A mechanical record: one unbroken stretch of down/degraded checks for one target.
CREATE TABLE IF NOT EXISTS outages (
  id            INTEGER PRIMARY KEY,
  target_id     INTEGER NOT NULL REFERENCES targets(id),
  opened_at     TEXT NOT NULL,
  closed_at     TEXT,
  last_seen_at  TEXT NOT NULL,
  worst_state   TEXT NOT NULL,
  last_note     TEXT,
  failed_checks INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS outages_open ON outages(target_id) WHERE closed_at IS NULL;

-- An editorial record with sources. kind = incident | context (loaded from
-- data/incidents/*.json) or paper-claim (loaded from data/paper-claims/*.json; for
-- those, status is claimed | likely | proven | disproven and the rest is in extra).
CREATE TABLE IF NOT EXISTS incidents (
  id                   INTEGER PRIMARY KEY,
  slug                 TEXT NOT NULL UNIQUE,
  kind                 TEXT NOT NULL DEFAULT 'incident',
  title                TEXT NOT NULL,
  operator             TEXT,
  status               TEXT,            -- ongoing | partial | resolved | not-an-outage | unverified
  started_at           TEXT,
  ended_at             TEXT,
  stated_reason        TEXT,
  stated_reason_quote  TEXT,
  stated_reason_source TEXT,
  reason_basis         TEXT,            -- official | reported | none
  summary              TEXT,
  content_availability TEXT,
  open_questions       TEXT,            -- JSON array
  hosts                TEXT,            -- JSON array
  unaffected_hosts     TEXT,            -- JSON array
  file                 TEXT,
  reviewed_at          TEXT,
  updated_at           TEXT NOT NULL,
  extra                TEXT             -- JSON: the fields only a paper claim has
);
CREATE TABLE IF NOT EXISTS incident_targets (
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  target_id   INTEGER NOT NULL REFERENCES targets(id),
  PRIMARY KEY (incident_id, target_id)
);
CREATE TABLE IF NOT EXISTS timeline (
  id          INTEGER PRIMARY KEY,
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  at          TEXT,
  event       TEXT NOT NULL,
  source_url  TEXT,
  kind        TEXT,
  actors      TEXT
);
-- Every place a statement in an incident record comes from.
CREATE TABLE IF NOT EXISTS sources (
  id           INTEGER PRIMARY KEY,
  incident_id  INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  url          TEXT NOT NULL,
  title        TEXT,
  publisher    TEXT,
  kind         TEXT,                    -- official | status-page | filing | news | social | claim | archive | observation | primary
  published_at TEXT,
  retrieved_at TEXT,
  quote        TEXT,
  relevance    TEXT
);
CREATE INDEX IF NOT EXISTS sources_url ON sources(url);
-- What third parties assert, kept apart from what the operator states.
CREATE TABLE IF NOT EXISTS claims (
  id               INTEGER PRIMARY KEY,
  incident_id      INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  claim            TEXT NOT NULL,
  made_by          TEXT,
  url              TEXT,
  made_at          TEXT,
  reach            TEXT,
  evidence_offered TEXT,
  corroboration    TEXT
);
`;

export function openDb(path = DB_PATH) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 8000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Databases made before paper claims existed lack the column.
  if (!db.prepare('PRAGMA table_info(incidents)').all().some((c) => c.name === 'extra')) {
    db.exec('ALTER TABLE incidents ADD COLUMN extra TEXT');
  }
  return db;
}

export const now = () => new Date().toISOString();

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** Strip a leading www. so www.nature.com and nature.com compare equal. */
export const bareHost = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
