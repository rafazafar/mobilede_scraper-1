import path from 'path';
import Database from 'better-sqlite3';

const DB_PATH = path.resolve(process.env.STATE_DB_PATH || './state.db');

/** @type {Database.Database | null} */
let _db = null;

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stage1_progress (
      modelName TEXT PRIMARY KEY,
      modelCode TEXT,
      lastPage INTEGER NOT NULL DEFAULT 0,
      totalCars INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      modelName TEXT NOT NULL,
      detail_url TEXT NOT NULL UNIQUE,
      car_name TEXT,
      maker TEXT,
      price TEXT,
      image TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stage2_progress (
      detail_url TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'pending',
      retries INTEGER NOT NULL DEFAULT 0,
      lastError TEXT,
      updatedAt TEXT NOT NULL,
      lastAttemptAt TEXT
    );

    CREATE TABLE IF NOT EXISTS car_details (
      detail_url TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      scrapedAt TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_listings_modelName ON listings(modelName);
    CREATE INDEX IF NOT EXISTS idx_stage2_status ON stage2_progress(status);
  `);
}

export function getDb() {
  if (_db) return _db;
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  _db = db;
  return db;
}

