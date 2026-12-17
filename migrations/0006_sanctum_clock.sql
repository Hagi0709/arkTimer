-- Additive: retain all monitoring and timer data.
ALTER TABLE monitor_watches ADD COLUMN clock_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE monitor_watches ADD COLUMN sanctum_prefs_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE alerts ADD COLUMN payload_json TEXT;
CREATE TABLE monitor_clock_history (
 number TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '',
 kind TEXT NOT NULL, at INTEGER NOT NULL, epoch INTEGER NOT NULL, data_json TEXT NOT NULL,
 PRIMARY KEY(number,id)
) WITHOUT ROWID;
CREATE INDEX monitor_clock_history_time ON monitor_clock_history(number,at);
