import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';


const SCHEMA = `
CREATE TABLE IF NOT EXISTS matches (
  client_id TEXT PRIMARY KEY
);

-- provider match id -> client match id
CREATE TABLE IF NOT EXISTS match_providers (
  provider          TEXT NOT NULL,
  provider_match_id TEXT NOT NULL,
  client_id         TEXT NOT NULL REFERENCES matches(client_id),
  PRIMARY KEY (provider, provider_match_id)
);

-- Push idempotency: a (provider, deliveryId) pair is processed at most once.
CREATE TABLE IF NOT EXISTS deliveries (
  provider    TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (provider, delivery_id)
);

-- Latest accepted snapshot per (match, provider).
CREATE TABLE IF NOT EXISTS snapshots (
  client_id   TEXT NOT NULL REFERENCES matches(client_id),
  provider    TEXT NOT NULL,
  sequence    INTEGER NOT NULL,
  revision    INTEGER NOT NULL,
  status      TEXT NOT NULL,
  innings     INTEGER NOT NULL,
  runs        INTEGER NOT NULL,
  wickets     INTEGER NOT NULL,
  overs       TEXT NOT NULL,
  occurred_at TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (client_id, provider)
);

-- One row per logical ball per provider; newest revision wins.
CREATE TABLE IF NOT EXISTS commentary (
  client_id   TEXT NOT NULL REFERENCES matches(client_id),
  provider    TEXT NOT NULL,
  ball_id     TEXT NOT NULL,
  sequence    INTEGER NOT NULL,
  revision    INTEGER NOT NULL,
  innings     INTEGER NOT NULL,
  over        INTEGER NOT NULL,
  ball        INTEGER NOT NULL,
  text        TEXT NOT NULL,
  occurred_at TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (client_id, provider, ball_id)
);
CREATE INDEX IF NOT EXISTS idx_commentary_order ON commentary (client_id, provider, sequence);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL'); 
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}
