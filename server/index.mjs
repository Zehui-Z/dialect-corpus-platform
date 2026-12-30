import {login as issueSession,forget,mountApplications} from './applications.mjs';
import { inspectVoice } from './voice.mjs';
import { mountShared, syncTeams } from './shared.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import {
  ALL_REGIONS, DATA_DIR,
  REGION_CODES,
  STORAGE_DIR,
  createUrlToken,
  db,
  generateSeededPeaks,
  getCorpusTotal,
  getSentenceById,
  mapAdminRow,
  mapCollectorRow,
  mapRecordingRow,
  pickRandomBatchForCollector,
  sanitizeSegment,
} from './db.mjs';
import {
  broadcastToAdmins,
  broadcastToCollector,
  registerAdminClient,
  registerCollectorClient,
} from './events.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const PORT = Number(process.env.PORT || 3001);
const app = express();

app.use(express.json({ limit: '2mb' }));

// Stream stored audio files with HTTP Range support for smooth seeking on Safari & Chrome
app.use(
  '/media',
  express.static(STORAGE_DIR, {
    acceptRanges: true,
    etag: true,
    maxAge: '1d',
  })
);

// Multer in-memory upload (max 25MB per sentence recording)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

// In-memory OTP store (demo/dev default 123456; replace with SMS gateway in production)
const otpCache = new Map();
const deployed=Boolean(process.env.PUBLIC_ORIGIN || process.env.NODE_ENV==='production');
const localAccounts=!deployed && process.env.SEED_ROSTER!=='false' && (process.env.HOST||'127.0.0.1')==='127.0.0.1';
const failures=new Map();
let principalPin;
if(localAccounts){
  const file=path.join(DATA_DIR,'蒋校长六位登录码.txt');
  if(!fs.existsSync(file))fs.writeFileSync(file,String(crypto.randomInt(100000,1000000)),{flag:'wx',mode:0o600});
  principalPin=fs.readFileSync(file,'utf8').trim();
  if(!/^[0-9]{6}$/.test(principalPin))throw Error('校长登录码格式有误');
}
const codeFile=path.join(DATA_DIR,'分管理员四位登录码.txt');
function updateLocalLogins(){
  db.exec('CREATE TABLE IF NOT EXISTS staff_codes(id TEXT PRIMARY KEY, pin TEXT UNIQUE)');
  const staff=db.prepare("SELECT * FROM admins WHERE id!='adm-root' AND status='active' ORDER BY rowid").all();
  const pins=new Map(db.prepare('SELECT * FROM staff_codes').all().map(a=>[a.id,a.pin]));
  const used=new Set(pins.values());
  const lines=staff.map(a=>{
    if(!pins.has(a.id)){
      if(used.size>=9000)throw Error('四位码已用完');
      let pin;
      do{pin=String(crypto.randomInt(1000,10000))}while(used.has(pin));
      db.prepare('INSERT INTO staff_codes VALUES(?,?)').run(a.id,pin);
      pins.set(a.id,pin);used.add(pin);
    }
    return [a.name.replace(/[\r\n\t]/g,' '),pins.get(a.id)].join('\t');
  });
  fs.writeFileSync(codeFile,lines.join('\r\n'),{mode:0o600});
}
app.get('/api/mode',(_req,res)=>res.json({deployed}));
app.post('/api/auth/pin',(req,res)=>{
  if(!req.is('application/json'))return res.sendStatus(415);
  const ip=(deployed&&req.get('X-Forwarded-For')?.split(',').pop()?.trim())||req.ip;
  const now=Date.now();
  for(const [k,v] of failures)if(v.until<=now)failures.delete(k);
  const hit=failures.get(ip)||{count:0,until:now+300000};
  const all=failures.get('global')||{count:0,until:now+300000};
  if(hit.count>=5||all.count>=30)return res.status(429).json({error:'尝试次数过多，请五分钟后再试'});
  const pin=req.body?.pin;
  const a=req.body?.principal===true
    ? localAccounts && pin===principalPin && db.prepare("SELECT * FROM admins WHERE id='adm-root' AND status='active'").get()
    : typeof pin==='string'&&/^\d{4}$/.test(pin)&&db.prepare("SELECT a.* FROM admins a JOIN staff_codes c ON c.id=a.id WHERE c.pin=? AND a.id!='adm-root' AND a.status='active'").get(pin);
  if(!a){hit.count++;all.count++;failures.set(ip,hit);failures.set('global',all);return res.status(401).json({error:'登录码不正确'})}
  issueSession(a,res);
});
if(localAccounts){
  const ticket=crypto.randomBytes(32).toString('hex');
  const endpoint='/api/auth/principal';
  const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>蒋校长 · 汨罗乡音</title>
<body><form method="post" action="http://localhost:${PORT}${endpoint}">
<input type="hidden" name="ticket" value="${ticket}"><button>进入蒋校长后台</button></form>
<script>document.forms[0].submit()</script></body></html>`;
  fs.writeFileSync(path.join(DATA_DIR,'蒋校长直接登录.html'),page,{mode:0o600});
  app.post(endpoint,express.urlencoded({extended:false,limit:'1kb'}),(req,res)=>{
    res.set('Cache-Control','no-store');
    if(req.socket.remoteAddress!=='127.0.0.1'||req.get('host')!=='localhost:'+PORT||
       req.body?.ticket!==ticket)return res.sendStatus(403);
    const owner=db.prepare("SELECT * FROM admins WHERE id='adm-root' AND status='active'").get();
    if(!owner)return res.sendStatus(403);
    issueSession(owner,res,undefined,'/admin?entry=principal');
  });
}
function normalizeRegions(input) {
  if (!Array.isArray(input)) return [];
  const valid = new Set(ALL_REGIONS);
  const unique = [];
  for (const r of input) {
    if (valid.has(r) && !unique.includes(r)) unique.push(r);
  }
  return unique;
}

function getAdminBySessionToken(token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT a.* FROM admin_sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token = ? AND a.status = 'active' AND s.created_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days')`
    )
    .get(token);
  return mapAdminRow(row);
}

function extractBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return '';
}

function requireAdmin(req, res, next) {
  const token = extractBearerToken(req);
  const admin = getAdminBySessionToken(token);
  if (!admin) {
    return res.status(401).json({ error: '登录已失效，请重新登录管理员账号' });
  }
  req.admin = admin;
  req.sessionToken = token;
  next();
}

function isSuperAdmin(admin) {
  return ALL_REGIONS.every((r) => admin.regions.includes(r));
}

function buildAdminBootstrap(admin) {
  const corpusTotal = getCorpusTotal();

  const allowedRegions = admin.regions;
  const placeholders = allowedRegions.map(() => '?').join(',');

  const collectors =
    allowedRegions.length > 0
      ? db
          .prepare(
            `SELECT * FROM collectors WHERE region IN (${placeholders}) ORDER BY created_at DESC`
          )
          .all(...allowedRegions)
          .map(mapCollectorRow)
      : [];

  const recordings =
    allowedRegions.length > 0
      ? db
          .prepare(
            `SELECT * FROM recordings WHERE region IN (${placeholders}) ORDER BY updated_at DESC`
          )
          .all(...allowedRegions)
          .map(mapRecordingRow)
      : [];

  const allAdmins = db.prepare("SELECT * FROM admins WHERE status!='deleted' ORDER BY created_at ASC").all().map(mapAdminRow);
  const admins = isSuperAdmin(admin)
    ? allAdmins
    : allAdmins.filter((a) => a.id === admin.id || a.regions.every((r) => allowedRegions.includes(r)));

  return {
    admin,
    corpusTotal,
    collectors,
    recordings,
    admins,
  };
}

function getExtensionFromMime(mimeType = '', originalName = '') {
  const lower = `${mimeType} ${originalName}`.toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('mp3') || lower.includes('mpeg')) return 'mp3';
  return 'webm';
}

// ======================================================
// Admin Authentication Routes
// ======================================================
app.post('/api/auth/send-code', (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  if(localAccounts)return res.status(403).json({error:'请使用四位登录码'});
  if (!/^1\d{10}$/.test(phone)) {
    return res.status(400).json({ error: '请输入正确的 11 位手机号' });
  }
  const adminRow = db.prepare('SELECT * FROM admins WHERE phone = ?').get(phone);
  if (!adminRow || (deployed&&adminRow.id!=='adm-root')) {
    return res.status(404).json({ error: '该手机号尚未开通管理员权限，请联系总管理员添加' });
  }
  if (adminRow.status !== 'active') {
    return res.status(403).json({ error: '该管理员账号已被停用' });
  }
  if(deployed){
    const prior=otpCache.get(phone);
    if(prior && prior.issued>Date.now()-60000)return res.status(429).json({error:'一分钟后再试'});
    const code=String(crypto.randomInt(100000,1000000));
    fs.writeFileSync(path.join(DATA_DIR,'login-'+phone+'.txt'),code,{mode:0o600});
    otpCache.set(phone,{code,issued:Date.now(),expiresAt:Date.now()+300000,attempts:0});
    return res.json({ok:true});
  }
  const code = '123456';
  otpCache.set(phone, { code, expiresAt: Date.now() + 5 * 60 * 1000 });
  console.log(`[SMS] 管理员验证码已发送至 ${phone}：${code}`);
  res.json({ ok: true, demoCode: code });
});

app.post('/api/auth/login', (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  const code = String(req.body?.code || '').trim();
  if(localAccounts)return res.status(403).json({error:'请使用四位登录码'});
  if (!/^1\d{10}$/.test(phone)) {
    return res.status(400).json({ error: '请输入正确的 11 位手机号' });
  }
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: '请输入 6 位数字验证码' });
  }
  const cached = otpCache.get(phone);
  if(deployed){
    const otpFile=path.join(DATA_DIR,'login-'+phone+'.txt');
    if(!cached || cached.expiresAt<=Date.now() || cached.attempts>=5){
      fs.rmSync(otpFile,{force:true});
      return res.status(400).json({error:'验证码无效或已过期'});
    }
    cached.attempts++;
    if(cached.code!==code){
      if(cached.attempts>=5)fs.rmSync(otpFile,{force:true});
      return res.status(400).json({error:'验证码无效或已过期'});
    }
    otpCache.delete(phone);
    fs.rmSync(otpFile,{force:true});
  }else if(code!=='123456')return res.status(400).json({error:'验证码错误'});
  const adminRow = db.prepare('SELECT * FROM admins WHERE phone = ?').get(phone);
  if (!adminRow || (deployed&&adminRow.id!=='adm-root')) {
    return res.status(404).json({ error: '该手机号尚未开通管理员权限' });
  }
  if (adminRow.status !== 'active') {
    return res.status(403).json({ error: '该管理员账号已被停用' });
  }

  issueSession(adminRow,res);
});
app.get('/api/auth/me', requireAdmin, (req, res) => {
  res.json({ admin: req.admin });
});

app.post('/api/auth/logout', requireAdmin, (req, res) => {
  if(req.admin.id==='adm-root')forget(res);
  db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(req.sessionToken);
  res.json({ ok: true });
});

// ======================================================
// Admin Routes (Region-Scoped & Real-Time SSE)
// ======================================================
app.get('/api/admin/session', requireAdmin, (req, res) => {
  res.json({ admin: req.admin });
});

// Only the original platform owner administers staff and legacy personal records.
app.patch('/api/admin/profile',requireAdmin,(req,res)=>{
  const current=req.admin;
  const name=String(req.body?.name||'').trim();
  const phone=String(req.body?.phone||'').trim()||current.phone;
  if(!name||name.length>30||/[\x00-\x1f]/.test(name))return res.status(400).json({error:'请检查姓名'});
  if(phone!==current.phone&&!/^1\d{10}$/.test(phone))return res.status(400).json({error:'请输入正确的手机号'});
  if(db.prepare('SELECT 1 FROM admins WHERE phone=? AND id!=?').get(phone,current.id))return res.status(409).json({error:'该手机号已被使用'});
  db.prepare('UPDATE admins SET name=?,phone=? WHERE id=?').run(name,phone,current.id);
  if(phone!==current.phone){
    otpCache.delete(current.phone);
    fs.rmSync(path.join(DATA_DIR,'login-'+current.phone+'.txt'),{force:true});
  }
  updateLocalLogins();
  res.json({admin:mapAdminRow(db.prepare('SELECT * FROM admins WHERE id=?').get(current.id))});
});
app.use('/api/admin',requireAdmin,(req,res,next)=>{
  if(req.admin.id==='adm-root'||/^\/pools(?:\/|$)/.test(req.path))return next();
  return res.status(403).json({error:'仅总管理员可操作'});
});
mountApplications(app);
app.post('/api/admin/admins/:id/login-info',(req,res)=>{
  res.set('Cache-Control','no-store');
  if(req.admin.id!=='adm-root')return res.sendStatus(403);
  const row=db.prepare("SELECT a.name,c.pin FROM admins a JOIN staff_codes c ON a.id=c.id WHERE a.id=? AND a.status='active' AND a.id!='adm-root'").get(req.params.id);
  if(!row)return res.status(404).json({error:'该管理员不存在，请刷新名单'});
  res.json({name:row.name,pin:row.pin});
});
app.get('/api/admin/contractors',(req,res)=>{
  res.set('Cache-Control','no-store').json(db.prepare("SELECT * FROM admins WHERE id!='adm-root' AND status!='deleted' ORDER BY rowid").all().map(mapAdminRow));
});
app.get('/api/admin/bootstrap', requireAdmin, (req, res) => {
  res.json(buildAdminBootstrap(req.admin));
});

app.get('/api/admin/events', requireAdmin, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const adminId = req.admin.id;
  const cleanup = registerAdminClient(res, () => {
    const latest = mapAdminRow(db.prepare('SELECT * FROM admins WHERE id = ? AND status = ?').get(adminId, 'active'));
    return latest ? latest.regions : [];
  });

  req.on('close', cleanup);
});

// Create collector share link (name + region only!)
app.post('/api/admin/collectors', requireAdmin, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const region = String(req.body?.region || '').trim();

  if (!name) {
    return res.status(400).json({ error: '请填写录制人名称' });
  }
  if (!ALL_REGIONS.includes(region)) {
    return res.status(400).json({ error: '请选择有效的方言片区' });
  }
  if (!req.admin.regions.includes(region)) {
    return res.status(403).json({ error: '你只能为自己负责的方言片区生成录制链接' });
  }

  const id = `col-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const token = createUrlToken();
  const createdAt = new Date().toISOString();

  db.prepare(
    'INSERT INTO collectors (id, token, name, region, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, token, name, region, 'active', req.admin.id, createdAt);

  const collector = mapCollectorRow(db.prepare('SELECT * FROM collectors WHERE id = ?').get(id));
  broadcastToAdmins('collector_changed', { type: 'created', collector }, region);
  res.status(201).json({ collector });
});

app.patch('/api/admin/collectors/:id', requireAdmin, (req, res) => {
  const existing = mapCollectorRow(db.prepare('SELECT * FROM collectors WHERE id = ?').get(req.params.id));
  if (!existing) {
    return res.status(404).json({ error: '未找到该录制人' });
  }
  if (!req.admin.regions.includes(existing.region)) {
    return res.status(403).json({ error: '无权修改其他片区的录制人' });
  }

  const nextName = req.body?.name !== undefined ? String(req.body.name).trim() || existing.name : existing.name;
  const nextRegion = req.body?.region !== undefined ? String(req.body.region).trim() : existing.region;
  const nextStatus = req.body?.status !== undefined ? String(req.body.status).trim() : existing.status;

  if (!ALL_REGIONS.includes(nextRegion) || !req.admin.regions.includes(nextRegion)) {
    return res.status(403).json({ error: '所选方言片区超出你的负责范围' });
  }
  if (nextStatus !== 'active' && nextStatus !== 'disabled') {
    return res.status(400).json({ error: '无效的状态值' });
  }

  db.prepare('UPDATE collectors SET name = ?, region = ?, status = ? WHERE id = ?').run(
    nextName,
    nextRegion,
    nextStatus,
    existing.id
  );
  // Keep recording metadata aligned
  db.prepare('UPDATE recordings SET collector_name = ?, region = ? WHERE collector_id = ?').run(
    nextName,
    nextRegion,
    existing.id
  );

  const collector = mapCollectorRow(db.prepare('SELECT * FROM collectors WHERE id = ?').get(existing.id));
  broadcastToAdmins('collector_changed', { type: 'updated', collector }, existing.region);
  if (nextRegion !== existing.region) {
    broadcastToAdmins('collector_changed', { type: 'updated', collector }, nextRegion);
  }
  broadcastToCollector(existing.id, 'collector_updated', { collector });
  res.json({ collector });
});

app.delete('/api/admin/collectors/:id', requireAdmin, (req, res) => {
  const existing = mapCollectorRow(db.prepare('SELECT * FROM collectors WHERE id = ?').get(req.params.id));
  if (!existing) {
    return res.status(404).json({ error: '未找到该录制人' });
  }
  if (!req.admin.regions.includes(existing.region)) {
    return res.status(403).json({ error: '无权删除其他片区的录制人' });
  }

  db.prepare('DELETE FROM recordings WHERE collector_id = ?').run(existing.id);
  db.prepare('DELETE FROM collectors WHERE id = ?').run(existing.id);
  broadcastToAdmins('collector_changed', { type: 'deleted', collectorId: existing.id }, existing.region);
  broadcastToCollector(existing.id, 'collector_disabled', { collectorId: existing.id });
  res.json({ ok: true });
});

// Admin Review Decision (Approve / Reject, reasons & note optional!)
app.post('/api/admin/recordings/:id/review', requireAdmin, (req, res) => {
  const existing = mapRecordingRow(db.prepare('SELECT * FROM recordings WHERE id = ?').get(req.params.id));
  if (!existing) {
    return res.status(404).json({ error: '未找到对应的录音记录' });
  }
  if (!req.admin.regions.includes(existing.region)) {
    return res.status(403).json({ error: '无权审核其他片区的录音' });
  }
  if (existing.status === 'skipped') {
    return res.status(400).json({ error: '该条为已跳过记录，暂无音频可审核' });
  }

  const action = req.body?.action;
  if (action !== 'approved' && action !== 'rejected') {
    return res.status(400).json({ error: '审核结果必须是 approved 或 rejected' });
  }

  const rawReasons = Array.isArray(req.body?.reasons)
    ? req.body.reasons.map((r) => String(r).trim()).filter(Boolean)
    : [];
  const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE recordings
     SET status = ?, updated_at = ?, reviewed_by = ?, reviewed_at = ?,
         reject_reasons_json = ?, reject_note = ?
     WHERE id = ?`
  ).run(
    action,
    now,
    req.admin.name,
    now,
    action === 'rejected' && rawReasons.length > 0 ? JSON.stringify(rawReasons) : null,
    action === 'rejected' && rawNote ? rawNote : null,
    existing.id
  );

  db.prepare(
    `INSERT INTO review_logs (
      id, recording_id, sentence_id, sentence_text, collector_id, collector_name,
      region, version, action, reasons_json, note, reviewer_id, reviewer_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `log-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    existing.id,
    existing.sentenceId,
    existing.sentenceText,
    existing.collectorId,
    existing.collectorName,
    existing.region,
    existing.version,
    action,
    action === 'rejected' && rawReasons.length > 0 ? JSON.stringify(rawReasons) : null,
    action === 'rejected' && rawNote ? rawNote : null,
    req.admin.id,
    req.admin.name,
    now
  );

  const recording = mapRecordingRow(db.prepare('SELECT * FROM recordings WHERE id = ?').get(existing.id));
  broadcastToAdmins('recording_reviewed', { recording }, recording.region);
  broadcastToCollector(recording.collectorId, 'recording_reviewed', { recording });
  res.json({ recording });
});

// Admin Account Management (with assigned regions!)
app.post('/api/admin/admins', requireAdmin, (req, res) => {
  const pending=req.body?.phone==='';
  const phone = pending?'reserved:'+crypto.randomUUID():String(req.body?.phone || '').trim();
  const name = String(req.body?.name || '').trim();
  const regions = normalizeRegions(req.body?.regions);

  if (!pending&&!/^1\d{10}$/.test(phone)) {
    return res.status(400).json({ error: '请输入正确的 11 位手机号' });
  }
  if (!name) {
    return res.status(400).json({ error: '请填写管理员姓名' });
  }
  const dup = db.prepare('SELECT id FROM admins WHERE phone = ?').get(phone);
  if (dup) {
    return res.status(409).json({ error: '该手机号已存在管理员账号，请勿重复添加' });
  }

  const id = `adm-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    'INSERT INTO admins (id, phone, name, regions_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, phone, name, JSON.stringify(regions), 'active', createdAt);

  syncTeams();
  const admin = mapAdminRow(db.prepare('SELECT * FROM admins WHERE id = ?').get(id));
  updateLocalLogins();
  broadcastToAdmins('admin_changed', { type: 'created', admin });
  res.status(201).json({ admin });
});

app.patch('/api/admin/admins/:id', requireAdmin, (req, res) => {
  const target = mapAdminRow(db.prepare("SELECT * FROM admins WHERE id = ? AND status!='deleted'").get(req.params.id));
  if (!target) {
    return res.status(404).json({ error: '未找到该管理员账号' });
  }
  if (!isSuperAdmin(req.admin) && target.id !== req.admin.id && !target.regions.every((r) => req.admin.regions.includes(r))) {
    return res.status(403).json({ error: '无权管理权限高于或超出自己片区的管理员' });
  }

  if(target.id==='adm-root')return res.status(403).json({error:'不能变更总管理员权限'});
  const nextPhone = req.body?.phone !== undefined ? String(req.body.phone).trim() : target.phone;
  const nextName = req.body?.name !== undefined ? String(req.body.name).trim() || target.name : target.name;
  const nextRegions = req.body?.regions !== undefined ? normalizeRegions(req.body.regions) : target.regions;
  const nextStatus = req.body?.status !== undefined ? String(req.body.status).trim() : target.status;

  if (!(target.phone.startsWith('reserved:')&&nextPhone===target.phone) && !/^1\d{10}$/.test(nextPhone)) {
    return res.status(400).json({ error: '请输入正确的 11 位手机号' });
  }
  if (nextPhone !== target.phone) {
    const dup = db.prepare('SELECT id FROM admins WHERE phone = ? AND id != ?').get(nextPhone, target.id);
    if (dup) {
      return res.status(409).json({ error: '该手机号已被其他管理员使用' });
    }
  }
  if (req.body?.regions !== undefined && nextRegions.length === 0) {
    return res.status(400).json({ error: '请至少保留一个负责片区' });
  }
  if (!nextRegions.every((r) => req.admin.regions.includes(r))) {
    return res.status(403).json({ error: '不能分配超出自己负责范围的方言片区' });
  }
  if (target.id === req.admin.id && nextStatus === 'disabled') {
    return res.status(400).json({ error: '不能停用当前正在登录的管理员账号' });
  }

  db.prepare('UPDATE admins SET phone = ?, name = ?, regions_json = ?, status = ? WHERE id = ?').run(
    nextPhone,
    nextName,
    JSON.stringify(nextRegions),
    nextStatus,
    target.id
  );
  if (nextStatus === 'disabled'||nextPhone!==target.phone) {

    otpCache.delete(target.phone);
    db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(target.id);
  }

  syncTeams();
  const admin = mapAdminRow(db.prepare('SELECT * FROM admins WHERE id = ?').get(target.id));
  updateLocalLogins();
  broadcastToAdmins('admin_changed', { type: 'updated', admin });
  res.json({ admin });
});

app.delete('/api/admin/admins/:id', requireAdmin, (req, res) => {
  const target = mapAdminRow(db.prepare("SELECT * FROM admins WHERE id = ? AND status!='deleted'").get(req.params.id));
  if (!target) {
    return res.status(404).json({ error: '未找到该管理员账号' });
  }
  if (target.id === req.admin.id) {
    return res.status(400).json({ error: '不能删除当前正在登录的管理员账号' });
  }
  if (!isSuperAdmin(req.admin) && !target.regions.every((r) => req.admin.regions.includes(r))) {
    return res.status(403).json({ error: '无权删除该管理员账号' });
  }

  if(req.admin.id!=='adm-root'||target.id==='adm-root')return res.status(403).json({error:'仅总管理员可删除分管理员'});
  db.exec('BEGIN IMMEDIATE');
  try{
    db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(target.id);
    db.prepare('DELETE FROM teams WHERE member = ?').run(target.id);
    db.prepare('UPDATE slots SET expires=0,owner=NULL,ticket=NULL,member=NULL,area=NULL WHERE member=?').run(target.id);
    db.prepare("UPDATE admins SET status='deleted',phone=? WHERE id=?").run('deleted:'+target.id,target.id);
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error}
  otpCache.delete(target.phone);
  updateLocalLogins();
  broadcastToAdmins('admin_changed', { type: 'deleted', adminId: target.id });
  res.json({ ok: true });
});

// ======================================================
// Collector Routes (Passwordless Dedicated Share Link)
// ======================================================
function resolveCollectorByToken(token) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM collectors WHERE token = ?').get(token);
  return mapCollectorRow(row);
}

app.get('/api/collector/:token/bootstrap', (req, res) => {
  const collector = resolveCollectorByToken(req.params.token);
  if (!collector) {
    return res.status(404).json({ error: '录制链接无效或已删除，请联系管理员获取新链接' });
  }
  if (collector.status !== 'active') {
    return res.status(403).json({ error: '该录制链接已停用，请联系管理员开启' });
  }

  const recordings = db
    .prepare('SELECT * FROM recordings WHERE collector_id = ? ORDER BY updated_at DESC')
    .all(collector.id)
    .map(mapRecordingRow);

  const queue = pickRandomBatchForCollector({
    collectorId: collector.id,
    region: collector.region,
    limit: 20,
  });

  res.json({
    collector,
    queue,
    corpusTotal: getCorpusTotal(),
    recordings,
  });
});

app.get('/api/collector/:token/next', (req, res) => {
  const collector = resolveCollectorByToken(req.params.token);
  if (!collector || collector.status !== 'active') {
    return res.status(403).json({ error: '录制链接无效或已停用' });
  }
  const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 20));
  const rawExclude = typeof req.query.exclude === 'string' ? req.query.exclude : '';
  const excludeIds = rawExclude
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200);

  const items = pickRandomBatchForCollector({
    collectorId: collector.id,
    region: collector.region,
    excludeIds,
    limit,
  });

  res.json({ items });
});

app.get('/api/collector/:token/sentences/:sentenceId', (req, res) => {
  const collector = resolveCollectorByToken(req.params.token);
  if (!collector || collector.status !== 'active') {
    return res.status(403).json({ error: '录制链接无效或已停用' });
  }
  const sentence = getSentenceById(req.params.sentenceId);
  if (!sentence) {
    return res.status(404).json({ error: '未找到对应的语料句子' });
  }
  res.json({ sentence });
});

app.get('/api/collector/:token/events', (req, res) => {
  const collector = resolveCollectorByToken(req.params.token);
  if (!collector || collector.status !== 'active') {
    return res.status(403).end();
  }
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const cleanup = registerCollectorClient(collector.id, res);
  req.on('close', cleanup);
});

app.post('/api/collector/:token/recordings', upload.single('audio'), async (req, res) => {
  const collector = resolveCollectorByToken(req.params.token);
  if (!collector) {
    return res.status(404).json({ error: '录制链接无效' });
  }
  if (collector.status !== 'active') {
    return res.status(403).json({ error: '该录制链接已停用，无法继续上传' });
  }
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    return res.status(400).json({ error: '未收到音频文件，请重新录制' });
  }

  const sentenceId = String(req.body?.sentenceId || '').trim();
  const sentence = db.prepare('SELECT * FROM corpus_sentences WHERE id = ?').get(sentenceId);
  if (!sentence) {
    return res.status(404).json({ error: '未找到对应的语料句子' });
  }

  let durationSec;
  try { durationSec = (await inspectVoice(req.file.buffer))/1000; }
  catch (error) { return res.status(error.status||503).json({error:error.message}); }
  const current=resolveCollectorByToken(req.params.token);
  if(current?.id!==collector.id || current.status!=='active')return res.status(403).json({error:'该录制链接已停用'});
  let peaks = [];
  if (req.body?.peaks) {
    try {
      const parsed = JSON.parse(String(req.body.peaks));
      if (Array.isArray(parsed) && parsed.length > 0) {
        peaks = parsed.slice(0, 64).map((v) => Number(Math.min(0.98, Math.max(0.1, Number(v) || 0.2)).toFixed(2)));
      }
    } catch {
      peaks = [];
    }
  }
  if (peaks.length === 0) {
    peaks = generateSeededPeaks(Date.now() % 997);
  }

  const existing = db
    .prepare('SELECT * FROM recordings WHERE collector_id = ? AND sentence_id = ?')
    .get(collector.id, sentence.id);

  const nextVersion =
    !existing || existing.status === 'skipped'
      ? 1
      : existing.status === 'pending'
        ? existing.version
        : existing.version + 1;

  const regionCode = REGION_CODES[collector.region] || 'ML';
  const ext = getExtensionFromMime(req.file.mimetype, req.file.originalname);
  const storagePath = `recordings/${regionCode}/${collector.id}_${sanitizeSegment(collector.name)}/${sentence.id}_v${nextVersion}.${ext}`;
  const fullPath = path.join(STORAGE_DIR, storagePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, req.file.buffer);

  const now = new Date().toISOString();
  const recId = existing?.id || `rec-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;

  if (existing) {
    db.prepare(
      `UPDATE recordings
       SET collector_name = ?, region = ?, status = 'pending', version = ?,
           duration_sec = ?, storage_path = ?, peaks_json = ?, is_demo_synthetic = 0,
           updated_at = ?, reject_reasons_json = NULL, reject_note = NULL,
           reviewed_by = NULL, reviewed_at = NULL
       WHERE id = ?`
    ).run(
      collector.name,
      collector.region,
      nextVersion,
      Number(durationSec.toFixed(1)),
      storagePath,
      JSON.stringify(peaks),
      now,
      existing.id
    );
  } else {
    db.prepare(
      `INSERT INTO recordings (
        id, sentence_id, sentence_text, collector_id, collector_name, region,
        status, version, duration_sec, storage_path, peaks_json, is_demo_synthetic,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      recId,
      sentence.id,
      sentence.text,
      collector.id,
      collector.name,
      collector.region,
      nextVersion,
      Number(durationSec.toFixed(1)),
      storagePath,
      JSON.stringify(peaks),
      now,
      now
    );
  }

  const recording = mapRecordingRow(db.prepare('SELECT * FROM recordings WHERE id = ?').get(recId));
  broadcastToAdmins('recording_submitted', { recording }, recording.region);
  res.status(201).json({ recording });
});

app.post('/api/collector/:token/skip', (req, res) => {
  const collector = resolveCollectorByToken(req.params.token);
  if (!collector || collector.status !== 'active') {
    return res.status(403).json({ error: '录制链接无效或已停用' });
  }
  const sentenceId = String(req.body?.sentenceId || '').trim();
  const sentence = db.prepare('SELECT * FROM corpus_sentences WHERE id = ?').get(sentenceId);
  if (!sentence) {
    return res.status(404).json({ error: '未找到对应的语料句子' });
  }

  const existing = db
    .prepare('SELECT * FROM recordings WHERE collector_id = ? AND sentence_id = ?')
    .get(collector.id, sentence.id);
  if (existing && existing.status !== 'skipped') {
    return res.json({ recording: mapRecordingRow(existing) });
  }

  const now = new Date().toISOString();
  const recId = existing?.id || `skip-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  const regionCode = REGION_CODES[collector.region] || 'ML';
  const storagePath = `recordings/${regionCode}/${collector.id}_${sanitizeSegment(collector.name)}/${sentence.id}_skipped`;

  if (!existing) {
    db.prepare(
      `INSERT INTO recordings (
        id, sentence_id, sentence_text, collector_id, collector_name, region,
        status, version, duration_sec, storage_path, peaks_json, is_demo_synthetic,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'skipped', 0, 0, ?, '[]', 0, ?, ?)`
    ).run(recId, sentence.id, sentence.text, collector.id, collector.name, collector.region, storagePath, now, now);
  }

  const recording = mapRecordingRow(db.prepare('SELECT * FROM recordings WHERE id = ?').get(recId));
  broadcastToAdmins('recording_submitted', { recording }, recording.region);
  res.json({ recording });
});

// ======================================================
mountShared(app, requireAdmin, upload);
updateLocalLogins();
// ======================================================
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/media')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  console.error('[Server Error]', err);
  res.status(500).json({ error: err?.message || '服务器内部错误' });
});

app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log(`方言语料收集平台服务已启动：http://localhost:${PORT}`);
});




