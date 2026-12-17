-- Additive only: existing timers, subscriptions and registration snapshots are preserved.
ALTER TABLE alerts ADD COLUMN category TEXT NOT NULL DEFAULT 'timer';
ALTER TABLE alerts ADD COLUMN scope_key TEXT;
ALTER TABLE alerts ADD COLUMN event_kind TEXT;
ALTER TABLE alerts ADD COLUMN target_url TEXT;
CREATE TABLE monitor_control (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE monitor_targets (
 number TEXT PRIMARY KEY, name TEXT NOT NULL, info_json TEXT NOT NULL,
 state_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE monitor_watches (
 owner TEXT NOT NULL, number TEXT NOT NULL, position INTEGER NOT NULL, prefs_json TEXT NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 discord_message_id TEXT, discord_state TEXT NOT NULL DEFAULT 'new',
 discord_error TEXT, discord_retry_at INTEGER NOT NULL DEFAULT 0, discord_attempted_at INTEGER,
 PRIMARY KEY(owner,number)
) WITHOUT ROWID;
CREATE INDEX monitor_watches_number ON monitor_watches(number);
CREATE TABLE monitor_points (
 number TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
 players INTEGER, capacity INTEGER, ping REAL,
 PRIMARY KEY(number,at)
) WITHOUT ROWID;
CREATE TABLE monitor_hours (
 number TEXT NOT NULL, at INTEGER NOT NULL, data_json TEXT NOT NULL,
 PRIMARY KEY(number,at)
) WITHOUT ROWID;
CREATE TABLE monitor_outages (
 number TEXT NOT NULL, started_at INTEGER NOT NULL, confirmed_at INTEGER NOT NULL,
 recovered_at INTEGER, recovery_confirmed_at INTEGER, uncertain INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(number,started_at)
) WITHOUT ROWID;
CREATE TABLE monitor_events (
 number TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
 data_json TEXT NOT NULL, processed_at INTEGER,
 PRIMARY KEY(number,seq)
) WITHOUT ROWID;
CREATE INDEX monitor_events_pending ON monitor_events(at) WHERE processed_at IS NULL;
CREATE TABLE monitor_discord (
 owner TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, updated_at INTEGER NOT NULL,
 retry_at INTEGER NOT NULL DEFAULT 0, invalid INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TABLE monitor_discord_jobs (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, number TEXT NOT NULL, kind TEXT NOT NULL,
 data_json TEXT NOT NULL, created_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending', last_error TEXT
) WITHOUT ROWID;
CREATE INDEX monitor_discord_jobs_pending ON monitor_discord_jobs(owner,due_at) WHERE state='pending';
