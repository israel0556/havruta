'use strict';
/*
 * שכבת מסד נתונים אחידה:
 * - אם מוגדר DATABASE_URL  ← PostgreSQL (מומלץ לפרודקשן, למשל ב-Render)
 * - אחרת                   ← SQLite מובנה ב-Node (node:sqlite), בלי התקנות נוספות
 * כל השאילתות נכתבות ב-SQL משותף עם סימני ? לפרמטרים.
 */
const fs = require('fs');
const path = require('path');

let mode;
let pool = null;
let sqlite = null;

if (process.env.DATABASE_URL) {
  mode = 'postgres';
  const { Pool } = require('pg');
  const url = process.env.DATABASE_URL;
  const local = /localhost|127\.0\.0\.1/.test(url);
  pool = new Pool({
    connectionString: url,
    ssl: local ? false : { rejectUnauthorized: false },
  });
} else {
  mode = 'sqlite';
  const { DatabaseSync } = require('node:sqlite');
  const file = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'khbrvt.db');
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode=WAL;');
}

async function q(sql, params = []) {
  if (mode === 'postgres') {
    let i = 0;
    const text = sql.replace(/\?/g, () => '$' + (++i));
    const res = await pool.query(text, params);
    return res.rows;
  }
  const stmt = sqlite.prepare(sql);
  if (/^\s*select/i.test(sql)) return stmt.all(...params);
  stmt.run(...params);
  return [];
}

async function one(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0] || null;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     username TEXT NOT NULL,
     username_lower TEXT NOT NULL UNIQUE,
     display_name TEXT NOT NULL,
     bio TEXT NOT NULL DEFAULT '',
     avatar_media_id TEXT,
     pass_salt TEXT NOT NULL,
     pass_hash TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS media (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL,
     mime TEXT NOT NULL,
     data_b64 TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS posts (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     text TEXT NOT NULL DEFAULT '',
     media_id TEXT,
     media_type TEXT,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS likes (
     post_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (post_id, user_id)
   )`,
  `CREATE TABLE IF NOT EXISTS comments (
     id TEXT PRIMARY KEY,
     post_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     text TEXT NOT NULL,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS groups_tbl (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     emoji TEXT NOT NULL DEFAULT '💬',
     description TEXT NOT NULL DEFAULT '',
     created_by TEXT,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS group_members (
     group_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     joined_at TEXT NOT NULL,
     PRIMARY KEY (group_id, user_id)
   )`,
  `CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY,
     sender_id TEXT NOT NULL,
     recipient_id TEXT,
     group_id TEXT,
     text TEXT NOT NULL,
     read_at TEXT,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS notifications (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     actor_id TEXT,
     type TEXT NOT NULL,
     text TEXT NOT NULL,
     ref_id TEXT,
     is_read INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS idx_posts_kind_time ON posts(kind, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_messages_dm ON messages(sender_id, recipient_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_messages_group ON messages(group_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at)',
];

async function init() {
  for (const stmt of SCHEMA) await q(stmt);
  // הקבוצות הקבועות של חברותא — נוצרות ריקות, בלי הודעות מוכנות.
  const now = new Date().toISOString();
  const seed = [
    ['group-habura', 'החבורה שלנו', '🎉', 'הקבוצה של החבורה'],
    ['group-shishi', 'חברותא שישי', '📚', 'לימוד ודיבורים לשישי'],
  ];
  for (const [id, name, emoji, description] of seed) {
    const exists = await one('SELECT id FROM groups_tbl WHERE id = ?', [id]);
    if (!exists) {
      await q(
        'INSERT INTO groups_tbl (id, name, emoji, description, created_by, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
        [id, name, emoji, description, now]
      );
    }
  }
}

module.exports = { q, one, init, mode };
