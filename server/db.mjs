import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = process.env.DIALECT_DATA || path.join(__dirname, 'data');
export const STORAGE_DIR = process.env.DIALECT_STORAGE || path.join(__dirname, 'storage');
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

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function mapTxtCategory(style, tag) {
  if (tag === '俗') return '地方俗语';
  if (tag === '口') return '方言口语';
  if (style === '问') return '访谈提问';
  return '口述回忆';
}

function getCorpusFilesWithFingerprint() {
  const files = fs
    .readdirSync(CORPUS_DIR)
    .filter((f) => f.endsWith('.csv') || f.endsWith('.txt'))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const parts = files.map((f) => {
    const stat = fs.statSync(path.join(CORPUS_DIR, f));
    return `${f}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
  });

  return { files, fingerprint: parts.join('|') };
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
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS corpus_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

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

  CREATE INDEX IF NOT EXISTS idx_corpus_sort_order ON corpus_sentences(sort_order);
  CREATE INDEX IF NOT EXISTS idx_recordings_collector ON recordings(collector_id, sentence_id);
  CREATE INDEX IF NOT EXISTS idx_recordings_region_status ON recordings(region, status, sentence_id);
`);

// Schema migration: ensure meaning column exists on older DBs
const corpusCols = db.prepare('PRAGMA table_info(corpus_sentences)').all();
if (!corpusCols.some((c) => c.name === 'meaning')) {
  db.exec('ALTER TABLE corpus_sentences ADD COLUMN meaning TEXT');
}

let cachedCorpusTotal = 0;

function syncCorpusAndSeed() {
  const { files, fingerprint } = getCorpusFilesWithFingerprint();
  const savedFpRow = db.prepare("SELECT value FROM corpus_meta WHERE key = 'fingerprint'").get();
  const existingCount = db.prepare('SELECT COUNT(*) AS cnt FROM corpus_sentences').get().cnt;

  if (files.length > 0 && (savedFpRow?.value !== fingerprint || existingCount === 0)) {
    const startTs = Date.now();
    console.log(`[Corpus] 检测到语料文件更新，开始批量导入 (${files.join(', ')})...`);

    const upsertCorpus = db.prepare(`
      INSERT INTO corpus_sentences (id, sort_order, category, text, meaning)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        sort_order = excluded.sort_order,
        category = excluded.category,
        text = excluded.text,
        meaning = excluded.meaning
    `);

    db.exec('BEGIN IMMEDIATE');
    try {
      // Clean legacy S001..S012 placeholders if present
      db.prepare("DELETE FROM corpus_sentences WHERE id GLOB 'S[0-9][0-9][0-9]'").run();
      db.prepare("DELETE FROM recordings WHERE is_demo_synthetic = 1 AND sentence_id GLOB 'S[0-9][0-9][0-9]'").run();

      let order = 1;
      for (const file of files) {
        const fullPath = path.join(CORPUS_DIR, file);
        const raw = fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');
        const lines = raw.split(/\r?\n/);

        if (file.endsWith('.csv')) {
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;
            // Skip CSV header row
            if (i === 0 && (line.startsWith('编号,') || line.startsWith('id,'))) continue;
            const cols = parseCsvLine(line);
            if (cols.length < 5) continue;
            const id = cols[0].trim();
            const topic = (cols[1] || '').trim();
            const text = (cols[4] || '').trim();
            const rawMeaning = (cols[5] || '').trim();
            if (!id || !text) continue;
            const meaning = rawMeaning && rawMeaning !== '同文' && rawMeaning !== text ? rawMeaning : null;
            const category = topic || '口述回忆';
            upsertCorpus.run(id, order++, category, text, meaning);
          }
        } else {
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            const parts = line.split('|');
            if (parts.length < 4) continue;
            const id = parts[0].trim();
            const style = (parts[1] || '').trim();
            const tag = (parts[2] || '').trim();
            const text = (parts[3] || '').trim();
            const rawMeaning = (parts[4] || '').trim();
            if (!id || !text) continue;
            const meaning = rawMeaning && rawMeaning !== '同文' && rawMeaning !== text ? rawMeaning : null;
            upsertCorpus.run(id, order++, mapTxtCategory(style, tag), text, meaning);
          }
        }
      }

      db.prepare(
        `INSERT INTO corpus_meta (key, value) VALUES ('fingerprint', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(fingerprint);

      db.exec('COMMIT');
      console.log(`[Corpus] 导入完成：共 ${order - 1} 条语料，耗时 ${Date.now() - startTs}ms`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  cachedCorpusTotal = db.prepare('SELECT COUNT(*) AS cnt FROM corpus_sentences').get().cnt;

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

export function getCorpusTotal() {
  return cachedCorpusTotal;
}

export function getSentenceById(sentenceId) {
  return db
    .prepare(
      'SELECT id, sort_order AS "order", category, text, meaning FROM corpus_sentences WHERE id = ?'
    )
    .get(sentenceId);
}

/**
 * Picks a randomized batch of sentences for a collector so that:
 * 1. Every collector gets a unique random order across all 100,000 sentences.
 * 2. Sentences not yet recorded by anyone in the same dialect region are prioritized first
 *    (guaranteeing maximum corpus completeness even if individual collectors stop early).
 * 3. Runs in ~1ms via indexed random sort_order probing for 0%-85% coverage, with an exact
 *    SQL fallback when the region nears 100% completion.
 */
export function pickRandomBatchForCollector({ collectorId, region, excludeIds = [], limit = 20 }) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const total = cachedCorpusTotal;
  if (total === 0) return [];

  const excludeSet = new Set(excludeIds);
  const picked = [];
  const pickedIds = new Set();

  // Fast path: random indexed probing (O(limit) instead of scanning 100,000 rows)
  const sampleSize = Math.min(total, Math.max(safeLimit * 6, 80));
  const orderSet = new Set();
  const maxAttempts = sampleSize * 3;
  let attempts = 0;
  while (orderSet.size < sampleSize && attempts < maxAttempts) {
    attempts++;
    orderSet.add(1 + crypto.randomInt(total));
  }
  const probeOrders = Array.from(orderSet);
  const probePlaceholders = probeOrders.map(() => '?').join(',');
  const candidates = db
    .prepare(
      `SELECT id, sort_order AS "order", category, text, meaning
       FROM corpus_sentences
       WHERE sort_order IN (${probePlaceholders})`
    )
    .all(...probeOrders);

  if (candidates.length > 0) {
    // Shuffle candidates using crypto randomness
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }

    const candIds = candidates.map((c) => c.id);
    const idPlaceholders = candIds.map(() => '?').join(',');

    // Check which candidates this collector already touched
    const ownRows = db
      .prepare(
        `SELECT sentence_id FROM recordings
         WHERE collector_id = ? AND sentence_id IN (${idPlaceholders})`
      )
      .all(collectorId, ...candIds);
    const ownSet = new Set(ownRows.map((r) => r.sentence_id));

    // Check which candidates are already recorded (pending/approved) in this region
    const regionRows = db
      .prepare(
        `SELECT DISTINCT sentence_id FROM recordings
         WHERE region = ? AND status IN ('pending', 'approved') AND sentence_id IN (${idPlaceholders})`
      )
      .all(region, ...candIds);
    const regionCoveredSet = new Set(regionRows.map((r) => r.sentence_id));

    // Tier 1: Completely unrecorded in this region & not touched by this collector
    for (const c of candidates) {
      if (picked.length >= safeLimit) break;
      if (excludeSet.has(c.id) || ownSet.has(c.id) || regionCoveredSet.has(c.id)) continue;
      picked.push(c);
      pickedIds.add(c.id);
    }
  }

  // Exact SQL fallback when random probing couldn't fill the batch (e.g. region > 85% complete)
  if (picked.length < safeLimit) {
    const need = safeLimit - picked.length;
    const allExcluded = [...excludeSet, ...pickedIds];
    const exClause =
      allExcluded.length > 0
        ? `AND cs.id NOT IN (${allExcluded.map(() => '?').join(',')})`
        : '';

    const tier1Fallback = db
      .prepare(
        `SELECT cs.id, cs.sort_order AS "order", cs.category, cs.text, cs.meaning
         FROM corpus_sentences cs
         WHERE NOT EXISTS (
           SELECT 1 FROM recordings r1 WHERE r1.collector_id = ? AND r1.sentence_id = cs.id
         )
         AND NOT EXISTS (
           SELECT 1 FROM recordings r2
           WHERE r2.region = ? AND r2.status IN ('pending', 'approved') AND r2.sentence_id = cs.id
         )
         ${exClause}
         ORDER BY RANDOM()
         LIMIT ?`
      )
      .all(collectorId, region, ...allExcluded, need);

    for (const row of tier1Fallback) {
      picked.push(row);
      pickedIds.add(row.id);
    }
  }

  // Tier 2 fallback: if the entire region has already covered 100% of all sentences,
  // pick randomly from sentences this collector hasn't recorded yet, preferring least-recorded ones
  if (picked.length < safeLimit) {
    const need = safeLimit - picked.length;
    const allExcluded = [...excludeSet, ...pickedIds];
    const exClause =
      allExcluded.length > 0
        ? `AND cs.id NOT IN (${allExcluded.map(() => '?').join(',')})`
        : '';

    const tier2Fallback = db
      .prepare(
        `SELECT cs.id, cs.sort_order AS "order", cs.category, cs.text, cs.meaning
         FROM corpus_sentences cs
         WHERE NOT EXISTS (
           SELECT 1 FROM recordings r1 WHERE r1.collector_id = ? AND r1.sentence_id = cs.id
         )
         ${exClause}
         ORDER BY (
           SELECT COUNT(*) FROM recordings r2
           WHERE r2.region = ? AND r2.status IN ('pending', 'approved') AND r2.sentence_id = cs.id
         ) ASC, RANDOM()
         LIMIT ?`
      )
      .all(collectorId, ...allExcluded, region, need);

    for (const row of tier2Fallback) {
      picked.push(row);
      pickedIds.add(row.id);
    }
  }

  return picked;
}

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

