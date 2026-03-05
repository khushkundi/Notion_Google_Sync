const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '../../data/sync.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// WAL mode for better concurrent read/write performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ─────────────────────────────────────────────
// Schema
// ─────────────────────────────────────────────
db.exec(`
  -- Maps Notion page IDs ↔ Google Calendar event IDs
  CREATE TABLE IF NOT EXISTS sync_map (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    notion_page_id      TEXT    UNIQUE NOT NULL,
    gcal_event_id       TEXT    NOT NULL,
    gcal_calendar_id    TEXT    NOT NULL,
    last_synced_at      TEXT    NOT NULL,
    notion_last_edited  TEXT,
    gcal_last_updated   TEXT,
    created_at          TEXT    DEFAULT (datetime('now'))
  );

  -- Full audit log of every sync operation
  CREATE TABLE IF NOT EXISTS change_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp     TEXT    DEFAULT (datetime('now')),
    source        TEXT    NOT NULL,  -- 'notion' | 'google'
    direction     TEXT    NOT NULL,  -- 'notion->google' | 'google->notion'
    operation     TEXT    NOT NULL,  -- 'create' | 'update' | 'delete'
    entity_id     TEXT    NOT NULL,  -- Source system entity ID
    target_id     TEXT,              -- Destination entity ID (once known)
    status        TEXT    NOT NULL,  -- 'success' | 'error' | 'skipped'
    error_message TEXT,
    details       TEXT               -- JSON blob for extra context
  );

  -- Active Google Calendar push-notification channels
  CREATE TABLE IF NOT EXISTS gcal_channels (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id      TEXT    UNIQUE NOT NULL,
    resource_id     TEXT,
    calendar_id     TEXT    NOT NULL,
    expiration_ts   INTEGER NOT NULL,  -- Unix ms timestamp
    sync_token      TEXT,
    created_at      TEXT    DEFAULT (datetime('now'))
  );

  -- Short-lived locks that prevent echo-back loops
  CREATE TABLE IF NOT EXISTS sync_locks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id   TEXT NOT NULL,
    direction   TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_sync_locks_lookup
    ON sync_locks (entity_id, direction, expires_at);

  CREATE INDEX IF NOT EXISTS idx_change_log_status
    ON change_log (status, timestamp);
`);

// ─────────────────────────────────────────────
// Prepared statements
// ─────────────────────────────────────────────
const queries = {
  syncMap: {
    getByNotionId: db.prepare('SELECT * FROM sync_map WHERE notion_page_id = ?'),
    getByGcalId:   db.prepare('SELECT * FROM sync_map WHERE gcal_event_id = ?'),
    all:           db.prepare('SELECT * FROM sync_map ORDER BY last_synced_at DESC'),

    upsert: db.prepare(`
      INSERT INTO sync_map
        (notion_page_id, gcal_event_id, gcal_calendar_id, last_synced_at, notion_last_edited, gcal_last_updated)
      VALUES
        (@notion_page_id, @gcal_event_id, @gcal_calendar_id, @last_synced_at, @notion_last_edited, @gcal_last_updated)
      ON CONFLICT(notion_page_id) DO UPDATE SET
        gcal_event_id       = excluded.gcal_event_id,
        gcal_calendar_id    = excluded.gcal_calendar_id,
        last_synced_at      = excluded.last_synced_at,
        notion_last_edited  = excluded.notion_last_edited,
        gcal_last_updated   = excluded.gcal_last_updated
    `),

    delete: db.prepare('DELETE FROM sync_map WHERE notion_page_id = ?'),
  },

  changeLog: {
    insert: db.prepare(`
      INSERT INTO change_log
        (source, direction, operation, entity_id, target_id, status, error_message, details)
      VALUES
        (@source, @direction, @operation, @entity_id, @target_id, @status, @error_message, @details)
    `),
    recent: db.prepare(
      'SELECT * FROM change_log ORDER BY id DESC LIMIT ?'
    ),
    errors: db.prepare(
      "SELECT * FROM change_log WHERE status = 'error' ORDER BY id DESC LIMIT ?"
    ),
    byEntityId: db.prepare(
      'SELECT * FROM change_log WHERE entity_id = ? OR target_id = ? ORDER BY id DESC'
    ),
  },

  gcalChannels: {
    getByCalendarId: db.prepare(
      'SELECT * FROM gcal_channels WHERE calendar_id = ? ORDER BY id DESC LIMIT 1'
    ),
    getByChannelId: db.prepare(
      'SELECT * FROM gcal_channels WHERE channel_id = ?'
    ),
    upsert: db.prepare(`
      INSERT INTO gcal_channels
        (channel_id, resource_id, calendar_id, expiration_ts, sync_token)
      VALUES
        (@channel_id, @resource_id, @calendar_id, @expiration_ts, @sync_token)
      ON CONFLICT(channel_id) DO UPDATE SET
        resource_id   = excluded.resource_id,
        expiration_ts = excluded.expiration_ts,
        sync_token    = excluded.sync_token
    `),
    updateSyncToken: db.prepare(
      'UPDATE gcal_channels SET sync_token = ? WHERE channel_id = ?'
    ),
    // Channels expiring within the next 24 hours
    getExpiring: db.prepare(
      'SELECT * FROM gcal_channels WHERE expiration_ts < ?'
    ),
    delete: db.prepare('DELETE FROM gcal_channels WHERE channel_id = ?'),
  },

  syncLocks: {
    isLocked: db.prepare(`
      SELECT 1 FROM sync_locks
      WHERE entity_id = ? AND direction = ? AND expires_at > datetime('now')
      LIMIT 1
    `),
    set: db.prepare(`
      INSERT INTO sync_locks (entity_id, direction, expires_at)
      VALUES (?, ?, datetime('now', ? || ' seconds'))
    `),
    cleanup: db.prepare("DELETE FROM sync_locks WHERE expires_at <= datetime('now')"),
  },
};

module.exports = { db, queries };
