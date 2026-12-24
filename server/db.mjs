import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.join(__dirname, 'data');
export const STORAGE_DIR = path.join(__dirname, 'storage');
export const DB_PATH = path.join(DATA_DIR, 'dialect.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(STORAGE_DIR, { recursive: true });

export const REGION_CODES = {
  miluo: 'ML',
  changle: 'CL',
  huangbai: 'HB',
};

export const ALL_REGIONS = ['miluo', 'changle', 'huangbai'];

const SEED_CORPUS = [
  { id: 'S001', order: 1, category: '日常对话', text: '今天下午，\n我们一起去街上买点菜回来。' },
  { id: 'S002', order: 2, category: '天气农事', text: '天上起乌云了，\n快把坪里晒的谷子收进屋。' },
  { id: 'S003', order: 3, category: '起居饮食', text: '早饭煮了一锅红薯稀饭，\n还炒了一碗酸豆角。' },
  { id: 'S004', order: 4, category: '邻里往来', text: '你吃过饭没有？\n进来屋里坐一会儿喝杯茶。' },
  { id: 'S005', order: 5, category: '地方民俗', text: '端午节快到了，\n汨罗江边又要开始划龙舟了。' },
  { id: 'S006', order: 6, category: '出行问路', text: '往前面拐个弯，\n再走两百米就到老街口了。' },
  { id: 'S007', order: 7, category: '长乐风物', text: '今年腊月做甜酒，\n糯米要蒸得透一点才香。' },
  { id: 'S008', order: 8, category: '日常叮嘱', text: '外面起风有点凉，\n出门记得多穿一件外套。' },
  { id: 'S009', order: 9, category: '市井集市', text: '今早赶集的人真多，\n新鲜莲藕一会儿就卖光了。' },
  { id: 'S010', order: 10, category: '家庭生活', text: '小孩子放学回来了，\n赶紧洗手准备吃晚饭。' },
  { id: 'S011', order: 11, category: '农事节令', text: '清明前后雨多，\n田里的水沟要早点疏通。' },
  { id: 'S012', order: 12, category: '生僻词句', text: '屋檐下的燕子衔泥筑巢，\n晌午时分格外安静。' },
];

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

function createDemoWavBuffer(seed, durationSec) {
  const sampleRate = 16000;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const buffer = Buffer.alloc(44 + totalSamples * 2);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + totalSamples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(totalSamples * 2, 40);

  const baseFreq = 165 + (seed % 5) * 22;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const progress = t / durationSec;
    const fadeIn = Math.min(1, t / 0.12);
    const fadeOut = Math.min(1, (durationSec - t) / 0.18);
    const syllableFreq = 2.6 + (seed % 3) * 0.45;
    const env = Math.pow(0.5 + 0.5 * Math.sin(2 * Math.PI * syllableFreq * t + seed), 1.4);
    const pitchBend = 1 + 0.12 * Math.sin(2 * Math.PI * 0.9 * t + seed * 0.7) - 0.08 * progress;
    const freq = baseFreq * pitchBend;

    const sample =
      (0.52 * Math.sin(2 * Math.PI * freq * t) +
        0.28 * Math.sin(2 * Math.PI * freq * 2 * t) +
        0.12 * Math.sin(2 * Math.PI * freq * 3 * t)) *
      env *
      fadeIn *
      fadeOut *
      0.24;

    buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 0x7fff), 44 + i * 2);
  }
  return buffer;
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
    text TEXT NOT NULL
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

function ensureDemoAudioFile(storagePath, seed, durationSec) {
  const fullPath = path.join(STORAGE_DIR, storagePath);
  if (fs.existsSync(fullPath)) return;
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, createDemoWavBuffer(seed, durationSec));
}

function seedIfEmpty() {
  const corpusCount = db.prepare('SELECT COUNT(*) AS cnt FROM corpus_sentences').get().cnt;
  if (corpusCount === 0) {
    const insertCorpus = db.prepare(
      'INSERT INTO corpus_sentences (id, sort_order, category, text) VALUES (?, ?, ?, ?)'
    );
    for (const s of SEED_CORPUS) {
      insertCorpus.run(s.id, s.order, s.category, s.text);
    }
  }

  const adminCount = db.prepare('SELECT COUNT(*) AS cnt FROM admins').get().cnt;
  if (adminCount === 0) {
    const insertAdmin = db.prepare(
      'INSERT INTO admins (id, phone, name, regions_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insertAdmin.run(
      'adm-root',
      '13700137001',
      '张管理员',
      JSON.stringify(['miluo', 'changle', 'huangbai']),
      'active',
      '2026-12-08T08:00:00+08:00'
    );
    insertAdmin.run(
      'adm-ml',
      '13900139001',
      '刘芳',
      JSON.stringify(['miluo', 'changle']),
      'active',
      '2026-12-09T09:00:00+08:00'
    );
  }

  const collectorCount = db.prepare('SELECT COUNT(*) AS cnt FROM collectors').get().cnt;
  if (collectorCount === 0) {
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

    const insertRec = db.prepare(`
      INSERT INTO recordings (
        id, sentence_id, sentence_text, collector_id, collector_name, region,
        status, version, duration_sec, storage_path, peaks_json, is_demo_synthetic,
        created_at, updated_at, reject_reasons_json, reject_note, reviewed_by, reviewed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedRecs = [
      {
        id: 'rec-001',
        sentence: SEED_CORPUS[0],
        collector: seedCollectors[0],
        status: 'approved',
        version: 1,
        durationSec: 4.2,
        seed: 101,
        createdAt: '2026-12-15T10:12:00+08:00',
        updatedAt: '2026-12-15T11:05:00+08:00',
        reviewedBy: '张管理员',
        reviewedAt: '2026-12-15T11:05:00+08:00',
      },
      {
        id: 'rec-002',
        sentence: SEED_CORPUS[1],
        collector: seedCollectors[0],
        status: 'rejected',
        version: 1,
        durationSec: 3.8,
        seed: 102,
        createdAt: '2026-12-15T10:16:00+08:00',
        updatedAt: '2026-12-15T11:18:00+08:00',
        rejectReasons: ['背景杂音过大', '录音开头或结尾截断'],
        rejectNote: '结尾“收进屋”半个字没录全，请在安静房间重新读一遍。',
        reviewedBy: '张管理员',
        reviewedAt: '2026-12-15T11:18:00+08:00',
      },
      {
        id: 'rec-003',
        sentence: SEED_CORPUS[2],
        collector: seedCollectors[0],
        status: 'pending',
        version: 1,
        durationSec: 4.5,
        seed: 103,
        createdAt: '2026-12-15T14:22:00+08:00',
        updatedAt: '2026-12-15T14:22:00+08:00',
      },
      {
        id: 'rec-004',
        sentence: SEED_CORPUS[0],
        collector: seedCollectors[1],
        status: 'pending',
        version: 1,
        durationSec: 3.9,
        seed: 201,
        createdAt: '2026-12-15T14:48:00+08:00',
        updatedAt: '2026-12-15T14:48:00+08:00',
      },
      {
        id: 'rec-005',
        sentence: SEED_CORPUS[4],
        collector: seedCollectors[1],
        status: 'pending',
        version: 2,
        durationSec: 4.8,
        seed: 205,
        createdAt: '2026-12-15T15:05:00+08:00',
        updatedAt: '2026-12-15T15:30:00+08:00',
      },
      {
        id: 'rec-006',
        sentence: SEED_CORPUS[6],
        collector: seedCollectors[1],
        status: 'approved',
        version: 1,
        durationSec: 4.1,
        seed: 207,
        createdAt: '2026-12-15T09:40:00+08:00',
        updatedAt: '2026-12-15T10:50:00+08:00',
        reviewedBy: '刘芳',
        reviewedAt: '2026-12-15T10:50:00+08:00',
      },
      {
        id: 'rec-007',
        sentence: SEED_CORPUS[1],
        collector: seedCollectors[2],
        status: 'pending',
        version: 1,
        durationSec: 4.4,
        seed: 302,
        createdAt: '2026-12-15T15:42:00+08:00',
        updatedAt: '2026-12-15T15:42:00+08:00',
      },
      {
        id: 'rec-008',
        sentence: SEED_CORPUS[3],
        collector: seedCollectors[2],
        status: 'pending',
        version: 1,
        durationSec: 3.6,
        seed: 304,
        createdAt: '2026-12-15T16:10:00+08:00',
        updatedAt: '2026-12-15T16:10:00+08:00',
      },
      {
        id: 'rec-009',
        sentence: SEED_CORPUS[5],
        collector: seedCollectors[2],
        status: 'pending',
        version: 2,
        durationSec: 4.3,
        seed: 306,
        createdAt: '2026-12-15T16:35:00+08:00',
        updatedAt: '2026-12-15T16:40:00+08:00',
      },
    ];

    for (const r of seedRecs) {
      const code = REGION_CODES[r.collector.region];
      const storagePath = `recordings/${code}/${r.collector.id}_${sanitizeSegment(r.collector.name)}/${r.sentence.id}_v${r.version}.wav`;
      ensureDemoAudioFile(storagePath, r.seed, r.durationSec);
      insertRec.run(
        r.id,
        r.sentence.id,
        r.sentence.text,
        r.collector.id,
        r.collector.name,
        r.collector.region,
        r.status,
        r.version,
        r.durationSec,
        storagePath,
        JSON.stringify(generateSeededPeaks(r.seed)),
        1,
        r.createdAt,
        r.updatedAt,
        r.rejectReasons ? JSON.stringify(r.rejectReasons) : null,
        r.rejectNote ?? null,
        r.reviewedBy ?? null,
        r.reviewedAt ?? null
      );
    }
  }
}

seedIfEmpty();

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
