import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.join(__dirname, 'data');
export const STORAGE_DIR = path.join(__dirname, 'storage');
export const CORPUS_DIR = path.join(__dirname, 'corpus');
export const DB_PATH = path.join(DATA_DIR, 'dialect.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(STORAGE_DIR, { recursive: true });
fs.mkdirSync(CORPUS_DIR, { recursive: true });

export const REGION_CODES = {
  miluo: 'ML',
  changle: 'CL',
  huangbai: 'HB',
};

export const ALL_REGIONS = ['miluo', 'changle', 'huangbai'];

function mapCorpusCategory(style, tag) {
  if (tag === '俗') return '地方俗语';
  if (tag === '口') return '方言口语';
  if (style === '问') return '访谈提问';
  return '口述回忆';
}

function loadCorpusFromDisk() {
  const files = fs
    .readdirSync(CORPUS_DIR)
    .filter((f) => f.endsWith('.txt'))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const sentences = [];
  let order = 1;
  for (const file of files) {
    const raw = fs.readFileSync(path.join(CORPUS_DIR, file), 'utf8');
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const parts = line.split('|');
      if (parts.length < 4) continue;
      const id = parts[0].trim();
      const style = (parts[1] || '').trim();
      const tag = (parts[2] || '').trim();
      const text = (parts[3] || '').trim();
      const rawMeaning = (parts[4] || '').trim();
      const meaning = rawMeaning && rawMeaning !== '同文' ? rawMeaning : null;
      if (!id || !text) continue;
      sentences.push({
        id,
        order: order++,
        category: mapCorpusCategory(style, tag),
        text,
        meaning,
      });
    }
  }
  return sentences;
}

export function generateSeededPeaks(seed, count = 44) {
  const peaks = [];
  let x = (seed * 9301 + 49297) % 233280;
  for (let i = 0; i < count; i++) {
    x = (x * 9301 + 49297) % 233280;
    const rnd = x / 233280;
    const edge = Math.sin((i / (count - 1)) * Math.PI);
    const syllable = 0.5 + 0.5 * Math.sin(i * 0.85 + seed);
    const amp = 0.14 + (0.28 + 0.58 * rnd) * (0.35 + 0.65 * edge) * (0.45 + 0.55 * syllable);
    peaks.push(Number(Math.min(0.98, Math.max(0.12, amp)).toFixed(2)));
  }
  return peaks;
}

export function sanitizeSegment(str) {
  return String(str)
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .slice(0, 32) || 'user';
}

export function createUrlToken() {
  return crypto.randomBytes(9).toString('base64url');
}

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY,
    phone TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    regions_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    token TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS collectors (
    id TEXT PRIMARY KEY,
    token TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    region TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS corpus_sentences (
    id TEXT PRIMARY KEY,
    sort_order INTEGER NOT NULL,
    category TEXT NOT NULL,
    text TEXT NOT NULL,
    meaning TEXT
  );

  CREATE TABLE IF NOT EXISTS recordings (
    id TEXT PRIMARY KEY,
    sentence_id TEXT NOT NULL,
    sentence_text TEXT NOT NULL,
    collector_id TEXT NOT NULL,
    collector_name TEXT NOT NULL,
    region TEXT NOT NULL,
    status TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    duration_sec REAL NOT NULL DEFAULT 0,
    storage_path TEXT NOT NULL,
    peaks_json TEXT NOT NULL,
    is_demo_synthetic INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    reject_reasons_json TEXT,
    reject_note TEXT,
    reviewed_by TEXT,
    reviewed_at TEXT,
    UNIQUE(collector_id, sentence_id)
  );

  CREATE TABLE IF NOT EXISTS review_logs (
    id TEXT PRIMARY KEY,
    recording_id TEXT NOT NULL,
    sentence_id TEXT NOT NULL,
    sentence_text TEXT NOT NULL,
    collector_id TEXT NOT NULL,
    collector_name TEXT NOT NULL,
    region TEXT NOT NULL,
    version INTEGER NOT NULL,
    action TEXT NOT NULL,
    reasons_json TEXT,
    note TEXT,
    reviewer_id TEXT NOT NULL,
    reviewer_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// Schema migration: ensure meaning column exists on older DBs
const corpusCols = db.prepare('PRAGMA table_info(corpus_sentences)').all();
if (!corpusCols.some((c) => c.name === 'meaning')) {
  db.exec('ALTER TABLE corpus_sentences ADD COLUMN meaning TEXT');
}

function syncCorpusAndSeed() {
  const diskCorpus = loadCorpusFromDisk();
  if (diskCorpus.length > 0) {
    // Remove legacy placeholder S001..S012 sentences and synthetic demo recordings linked to them
    db.prepare("DELETE FROM corpus_sentences WHERE id GLOB 'S[0-9][0-9][0-9]'").run();
    db.prepare("DELETE FROM recordings WHERE is_demo_synthetic = 1 AND sentence_id GLOB 'S[0-9][0-9][0-9]'").run();

    const upsertCorpus = db.prepare(`
      INSERT INTO corpus_sentences (id, sort_order, category, text, meaning)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        sort_order = excluded.sort_order,
        category = excluded.category,
        text = excluded.text,
        meaning = excluded.meaning
    `);
    for (const s of diskCorpus) {
      upsertCorpus.run(s.id, s.order, s.category, s.text, s.meaning);
    }
  }

  const adminCount = db.prepare('SELECT COUNT(*) AS cnt FROM admins').get().cnt;
  if (adminCount === 0) {
    const insertAdmin = db.prepare(
      'INSERT INTO admins (id, phone, name, regions_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const rootPhone = (process.env.INIT_ADMIN_PHONE || '13700137001').trim();
    const rootName = (process.env.INIT_ADMIN_NAME || '张管理员').trim();
    const now = new Date().toISOString();
    insertAdmin.run(
      'adm-root',
      rootPhone,
      rootName,
      JSON.stringify(['miluo', 'changle', 'huangbai']),
      'active',
      now
    );
    if (process.env.SEED_DEMO !== 'false') {
      insertAdmin.run(
        'adm-ml',
        '13900139001',
        '刘芳',
        JSON.stringify(['miluo', 'changle']),
        'active',
        now
      );
    }
  }

  const collectorCount = db.prepare('SELECT COUNT(*) AS cnt FROM collectors').get().cnt;
  if (collectorCount === 0 && process.env.SEED_DEMO !== 'false') {
    const insertCollector = db.prepare(
      'INSERT INTO collectors (id, token, name, region, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const seedCollectors = [
      {
        id: 'col-ml-01',
        token: 'ml-zhoujianguo',
        name: '周建国',
        region: 'miluo',
        createdAt: '2026-12-10T09:15:00+08:00',
      },
      {
        id: 'col-cl-01',
        token: 'cl-liguilan',
        name: '李桂兰',
        region: 'changle',
        createdAt: '2026-12-11T10:30:00+08:00',
      },
      {
        id: 'col-hb-01',
        token: 'hb-chenminghua',
        name: '陈明华',
        region: 'huangbai',
        createdAt: '2026-12-12T14:20:00+08:00',
      },
    ];
    for (const c of seedCollectors) {
      insertCollector.run(c.id, c.token, c.name, c.region, 'active', 'adm-root', c.createdAt);
    }
  }
}

syncCorpusAndSeed();

export function mapAdminRow(row) {
  if (!row) return null;
  let regions = [];
  try {
    regions = JSON.parse(row.regions_json);
  } catch {
    regions = [];
  }
  return {
    id: row.id,
    phone: row.phone,
    name: row.name,
    regions,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function mapCollectorRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    token: row.token,
    name: row.name,
    region: row.region,
    status: row.status,
    createdBy: row.created_by ?? undefined,
    createdAt: row.created_at,
  };
}

export function mapRecordingRow(row) {
  if (!row) return null;
  let peaks = [];
  try {
    peaks = JSON.parse(row.peaks_json);
  } catch {
    peaks = [];
  }
  let rejectReasons;
  if (row.reject_reasons_json) {
    try {
      rejectReasons = JSON.parse(row.reject_reasons_json);
    } catch {
      rejectReasons = undefined;
    }
  }
  const hasAudio = row.status !== 'skipped' && Boolean(row.storage_path);
  return {
    id: row.id,
    sentenceId: row.sentence_id,
    sentenceText: row.sentence_text,
    collectorId: row.collector_id,
    collectorName: row.collector_name,
    region: row.region,
    status: row.status,
    version: row.version,
    durationSec: row.duration_sec,
    audioUrl: hasAudio ? `/media/${row.storage_path.split('/').map(encodeURIComponent).join('/')}` : undefined,
    storagePath: row.storage_path,
    peaks,
    isDemoSynthetic: Boolean(row.is_demo_synthetic),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rejectReasons,
    rejectNote: row.reject_note ?? undefined,
    reviewedBy: row.reviewed_by ?? undefined,
    reviewedAt: row.reviewed_at ?? undefined,
  };
}
