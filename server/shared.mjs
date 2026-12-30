
import { inspectVoice } from './voice.mjs';
import { db, DATA_DIR, getCorpusTotal } from './db.mjs';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.join(DATA_DIR, 'shared-audio');
fs.mkdirSync(dir, { recursive: true });
db.exec(`
 CREATE TABLE IF NOT EXISTS pools(
 id TEXT PRIMARY KEY, name TEXT, region TEXT, step INTEGER, active INTEGER DEFAULT 1,
 cursor INTEGER DEFAULT 0, submitted INTEGER DEFAULT 0, approved INTEGER DEFAULT 0, pending INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS slots(
 pool TEXT, n INTEGER, owner TEXT, ticket TEXT UNIQUE, expires INTEGER, PRIMARY KEY(pool,n));
 CREATE INDEX IF NOT EXISTS recycle ON slots(pool, expires);
 CREATE UNIQUE INDEX IF NOT EXISTS occupied ON slots(pool,owner) WHERE owner IS NOT NULL;
 CREATE TABLE IF NOT EXISTS takes(
 id TEXT PRIMARY KEY, pool TEXT, n INTEGER, sentence TEXT, owner TEXT, mime TEXT, duration INTEGER,
 created INTEGER, status TEXT DEFAULT 'pending', reviewer TEXT, reviewed INTEGER,
 prize INTEGER, contact TEXT, paid INTEGER, payer TEXT, UNIQUE(pool,prize));
 CREATE INDEX IF NOT EXISTS mine ON takes(pool,owner,created);
 CREATE INDEX IF NOT EXISTS queue ON takes(pool,status,created);
 CREATE INDEX IF NOT EXISTS prizes ON takes(pool,prize) WHERE prize IS NOT NULL;
`);
db.exec('CREATE TABLE IF NOT EXISTS teams(pool TEXT,member TEXT,area TEXT,code TEXT UNIQUE,PRIMARY KEY(pool,member,area))');
for(const table of ['slots','takes']){
  const columns=db.prepare('PRAGMA table_info('+table+')').all();
  for(const field of ['area','member'])if(!columns.some(c=>c.name===field))db.exec('ALTER TABLE '+table+' ADD COLUMN '+field+' TEXT');
}
db.exec('CREATE INDEX IF NOT EXISTS team_queue ON takes(pool,member,status,created)');
const fields=db.prepare('PRAGMA table_info(takes)').all();
if(!fields.some(c=>c.name==='claim_name'))db.exec('ALTER TABLE takes ADD COLUMN claim_name TEXT');
if(!fields.some(c=>c.name==='claim_phone'))db.exec('ALTER TABLE takes ADD COLUMN claim_phone TEXT');
if(!fields.some(c=>c.name==='claim_alipay'))db.exec('ALTER TABLE takes ADD COLUMN claim_alipay TEXT');
const poolFields=db.prepare('PRAGMA table_info(pools)').all();
if(!poolFields.some(c=>c.name==='milestones'))db.exec('ALTER TABLE pools ADD COLUMN milestones TEXT');
if(!poolFields.some(c=>c.name==='ruleVersion'))db.exec('ALTER TABLE pools ADD COLUMN ruleVersion INTEGER NOT NULL DEFAULT 0');
if(!poolFields.some(c=>c.name==='lottery'))db.exec('ALTER TABLE pools ADD COLUMN lottery INTEGER NOT NULL DEFAULT 0');
if(!poolFields.some(c=>c.name==='awarded'))db.exec('ALTER TABLE pools ADD COLUMN awarded INTEGER NOT NULL DEFAULT 0');
if(!fields.some(c=>c.name==='yuan'))db.exec('ALTER TABLE takes ADD COLUMN yuan INTEGER');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_campaign ON pools(lottery) WHERE lottery=1');
const one = (sql,...args) => db.prepare(sql).get(...args);
const all = (sql,...args) => db.prepare(sql).all(...args);
const run = (sql,...args) => db.prepare(sql).run(...args);

function check(ok, message, status=409) {
  if(!ok) throw Object.assign(new Error(message), {status});
}
// No asynchronous work between checking a lease and committing its replacement.
function atomic(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch(e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function route(fn) {
  return async (req,res,next) => {
    try { res.set('Cache-Control','no-store'); await fn(req,res); }
    catch(e) { if(e.status) res.status(e.status).json({error:e.message}); else next(e); }
  };
}
const lead=req=>req.admin.id==='adm-root';
const areas=['miluo','changle','huangbai'];
function seedRoster(){
  db.exec('CREATE TABLE IF NOT EXISTS roster_init(version INTEGER PRIMARY KEY)');
  if(!run('INSERT OR IGNORE INTO roster_init VALUES(1)').changes)return;
  const current=all("SELECT regions_json FROM admins WHERE id!='adm-root' AND status='active'");
  const add=db.prepare("INSERT INTO admins(id,phone,name,regions_json,status,created_at) VALUES(?,?,?,?,'active',?)");
  for(let i=current.length+1;i<=15;i++){
    const id=randomUUID();
    add.run(id,'reserved:'+id,'分管理员'+String(i).padStart(2,'0'),'[]',new Date().toISOString());
  }
}
function groups(pool,includeReserved=false){
  return all(`SELECT t.member,t.area,t.code,a.name FROM teams t JOIN admins a ON a.id=t.member
    WHERE t.pool=? AND (?=1 OR a.phone NOT LIKE 'reserved:%') AND a.status='active' AND (t.area='' OR EXISTS (SELECT 1 FROM json_each(a.regions_json) WHERE value=t.area))
    ORDER BY a.rowid,t.rowid`,pool,Number(includeReserved));
}
// One share per active account, even when it covers multiple areas.
export function syncTeams(){
  const insert=db.prepare('INSERT OR IGNORE INTO teams(pool,member,area,code) VALUES(?,?,?,?)');
  for(const a of all("SELECT id,regions_json FROM admins WHERE id!='adm-root' AND status='active' ORDER BY rowid")){
    const existing=JSON.parse(a.regions_json);
    for(const area of existing.length?existing:['']){
      for(const p of all('SELECT id FROM pools'))insert.run(p.id,a.id,area,randomUUID());
    }
  }
}
db.exec('CREATE INDEX IF NOT EXISTS member_leases ON slots(pool,member,expires)');
function allocation(pool){
  const members=[...new Set(groups(pool,true).map(g=>g.member))];
  const rows=members.map(member=>{
    const counts=one("SELECT count(*) FILTER(WHERE status='approved') approved,count(*) FILTER(WHERE status='pending') pending FROM takes WHERE pool=? AND member=?",pool,member);
    const held=one("SELECT count(*) n FROM slots WHERE pool=? AND member=? AND expires>?",pool,member,Date.now()).n;
    return {member,...counts,used:counts.approved+counts.pending+held,quota:0};
  });
  // Protect existing recordings and non-expired reservations during a change of staff.
  const total=getCorpusTotal();
  let free=total,open=rows;
  while(open.length){
    const fixed=open.filter(r=>r.used>Math.floor(free/open.length));
    if(!fixed.length){
      const each=Math.floor(free/open.length),extra=free%open.length;
      open.forEach((r,i)=>r.quota=each+Number(i<extra));
      break;
    }
    for(const r of fixed){r.quota=r.used;free-=r.used}
    open=open.filter(r=>!fixed.includes(r));
  }
  // Historical or inactive owners keep their recordings. Share their occupied
  // slots as evenly as possible without changing anyone's actual review count.
  const load=one("SELECT approved+pending AS taken FROM pools WHERE id=?",pool).taken+
    one("SELECT count(*) n FROM slots WHERE pool=? AND expires>?",pool,Date.now()).n;
  let reserve=Math.max(0,load-rows.reduce((n,r)=>n+r.used,0));
  for(const r of rows)r.remaining=Math.max(0,r.quota-r.used);
  while(reserve>0){
    const eligible=rows.filter(r=>r.remaining>0);
    if(!eligible.length)break;
    const share=Math.floor(reserve/eligible.length),extra=reserve%eligible.length;
    for(const [i,r] of eligible.entries()){const n=Math.min(r.remaining,share+Number(i<extra));r.remaining-=n;reserve-=n}
  }
  return rows;
}
function scoped(req,p){
  if(lead(req))return {id:p.id,name:p.name,active:p.active,region:p.region,submitted:p.submitted,approved:p.approved,pending:p.pending};
  const stats=one("SELECT count(*) submitted,count(*) FILTER(WHERE status='pending') pending,count(*) FILTER(WHERE status='approved') approved FROM takes WHERE pool=? AND member=?",p.id,req.admin.id);
  return {id:p.id,name:p.name,active:p.active,region:p.region,...stats};
}
function canView(req,p){
  return lead(req)||!!one('SELECT 1 FROM teams WHERE pool=? AND member=?',p.id,req.admin.id);
}
function poolOf(req) {
  const p = one('SELECT * FROM pools WHERE id=?',req.params.pool);
  check(p, '通用链接不存在',404);
  if(req.admin)check(canView(req,p),'未分配此活动',403);
  return p;
}
function ownerOf(req) {
  const key=req.get('X-Participant');
  check(/^[a-f0-9-]{36}$/i.test(key||''),'请允许浏览器保存参与记录',400);
  return createHash('sha256').update(req.params.pool+key).digest('hex');
}
const base='/api/shared/:pool';
const admin='/api/admin/pools';
export function mountShared(app, requireAdmin, upload) {
  if(!one('SELECT 1 FROM pools LIMIT 1'))run('INSERT INTO pools(id,name,region,step) VALUES(?,?,?,0)',randomUUID(),'汨罗乡音','miluo');
  if(process.env.SEED_ROSTER!=='false')atomic(seedRoster);
  syncTeams();
  app.use(admin, requireAdmin);
  app.get(admin,route((req,res)=>{
    res.json(all('SELECT * FROM pools ORDER BY rowid DESC').filter(p=>canView(req,p)).map(p=>scoped(req,p)));
  }));
  app.post(admin,route((req,res)=>{
    check(lead(req),'仅总管理员可建活动',403);
    const {region='miluo',name}=req.body;
    check(req.admin.regions.includes(region),'无该片区权限',403);
    check(typeof name==='string'&&name.trim()&&name.length<=40,'请检查活动名称',400);
    const id=randomUUID();
    run('INSERT INTO pools(id,name,region,step,lottery) VALUES(?,?,?,0,0)',id,name.trim(),region);
    syncTeams();
    res.json({id});
  }));
  app.get(admin+'/:pool',route((req,res)=>{
    const p=poolOf(req);
    check(lead(req)||req.query.view!=='prize','仅总管理员可查看发放信息',403);
    const state=['approved','rejected'].includes(req.query.state)?req.query.state:'pending';
    const offset=Math.max(0,Number.parseInt(req.query.offset)||0);
    const shares=allocation(p.id);
    const links=groups(p.id,true);
    for(const share of shares)share.code=links.find(g=>g.member===share.member)?.code;
    const member=lead(req)&&typeof req.query.member==='string'?req.query.member:'';
    const mine=shares.find(s=>s.member===req.admin.id);
    res.json({p:scoped(req,p),shares:lead(req)?shares:undefined,total:lead(req)?getCorpusTotal():mine?.quota??0,
      remaining:mine?.remaining??0,code:lead(req)?undefined:mine?.code,
      publicOrigin:process.env.PUBLIC_ORIGIN||'',
      rows:all(`SELECT t.id,t.n,t.sentence,t.duration,t.created,t.status,coalesce(nullif(t.area,''),?) area,a.name AS manager
        FROM takes t LEFT JOIN admins a ON a.id=t.member WHERE t.pool=? AND t.status=? AND (?='' OR t.member=? OR (?='legacy' AND (t.member IS NULL OR NOT EXISTS (SELECT 1 FROM teams x JOIN admins u ON u.id=x.member WHERE x.pool=t.pool AND x.member=t.member AND u.status='active')))) AND (? OR t.member=?) ORDER BY t.created,t.rowid LIMIT 20 OFFSET ?`,
        p.region,p.id,state,member,member,member,Number(lead(req)),req.admin.id,offset),
    });
  }));
  app.get(admin+'/:pool/sample',route((req,res)=>{
    const p=poolOf(req);
    check(lead(req),'仅总管理员可抽查',403);
    const rows=all(`SELECT t.id,t.n,t.sentence,t.area,t.duration,t.status,t.reviewed,a.name AS reviewer
      FROM takes t LEFT JOIN admins a ON a.id=t.reviewer
      WHERE t.pool=? AND t.status IN ('approved','rejected') AND t.reviewer!='adm-root'
      AND (?='' OR t.reviewer=?) ORDER BY random() LIMIT 5`,p.id,req.query.member||'',req.query.member||'');
    res.json({rows});
  }));
  app.get(admin+'/:pool/audio/:id',route((req,res)=>{
    const p=poolOf(req);
    const t=one('SELECT * FROM takes WHERE id=? AND pool=?',req.params.id,p.id);
    check(t,'未找到录音',404);
    check(lead(req)||t.member===req.admin.id,'无此录音权限',403);
    check(fs.existsSync(path.join(dir,t.id)),'录音文件不存在',404);
    res.set({'Content-Type':t.mime,'X-Content-Type-Options':'nosniff'});
    res.sendFile(t.id,{root:dir,dotfiles:'allow'});
  }));
  app.post(admin+'/:pool',route((req,res)=>res.json(atomic(()=>{
    const p=poolOf(req);
    const {action,id}=req.body;
    check(lead(req)||['approved','rejected'].includes(action),'仅总管理员可操作',403);
    if(action==='team'){
      const {member,area,enabled}=req.body;
      const row=one("SELECT regions_json FROM admins WHERE id=? AND id!='adm-root'",member);
      check(row&&areas.includes(area)&&typeof enabled==='boolean','请检查分管理员和片区',400);
      if(enabled){
        check(JSON.parse(row.regions_json).includes(area),'不属于该片区',400);
        run('INSERT OR IGNORE INTO teams(pool,member,area,code) VALUES(?,?,?,?)',p.id,member,area,randomUUID());
      }else{
        run('DELETE FROM teams WHERE pool=? AND member=? AND area=?',p.id,member,area);
        run("UPDATE takes SET member=NULL WHERE pool=? AND member=? AND area=? AND status='pending'",p.id,member,area);
      }
      return {ok:true};
    }
    check(action!=='rule'&&action!=='paid','该功能已停用',410);
    if(action==='pause'||action==='resume'){
      run('UPDATE pools SET active=? WHERE id=?',Number(action==='resume'),p.id);
      return {ok:true};
    }
    const t=one('SELECT * FROM takes WHERE pool=? AND id=?',p.id,id);
    check(t,'未找到记录',404);
    check(lead(req)||t.member===req.admin.id,'无此录音权限',403);
    check(t.status==='pending' && ['approved','rejected'].includes(action),'该录音已处理，请刷新');
    const pass=Number(action==='approved');
    run('UPDATE takes SET status=?,reviewer=?,reviewed=? WHERE id=?',action,req.admin.id,Date.now(),id);
    run('UPDATE pools SET pending=pending-1,approved=approved+? WHERE id=?',pass,p.id);
    if(!pass) run('INSERT INTO slots(pool,n,expires) VALUES(?,?,0)',p.id,t.n);
    return {ok:true};
  }))));
  app.get(base+'/areas',route((req,res)=>{
    const p=poolOf(req);
    res.json([]);
  }));
  app.get(base,route((req,res)=>{
    const p=poolOf(req), owner=ownerOf(req);
    res.json({p:{active:p.active},total:getCorpusTotal(),
      rows:all('SELECT id,n,status,created FROM takes WHERE pool=? AND owner=? ORDER BY created DESC LIMIT 20',p.id,owner)});
  }));
  app.post(base+'/contact',route((_req,res)=>res.status(410).json({error:'登记已关闭'})));
  app.post(base+'/next',route((req,res)=>res.json(atomic(()=>{
    const p=poolOf(req),owner=ownerOf(req),now=Date.now();
    check(p.active,'该活动已暂停');
    const team=groups(p.id);
    let slot=one('SELECT * FROM slots WHERE pool=? AND owner=?',p.id,owner);
    let choice;
    if(req.body.code!=null){
      choice=groups(p.id,true).find(x=>x.code===req.body.code);
      check(choice&&(!req.body.area||choice.area===req.body.area),'链接已失效，请联系管理员',400);
    }else if(req.body.area!=null){
      check(areas.includes(req.body.area)&&team.filter(x=>x.area===req.body.area).length<=1,'请使用管理员分享的链接',400);
    }
    const area=choice?.area||req.body.area||p.region;
    const member=choice?.member??null;
    if(member&&!(slot&&slot.member===member&&slot.expires>now)){
      const share=allocation(p.id).find(x=>x.member===member);
      check(share&&share.remaining>0,'该管理员的语料已领完，请稍后再试');
    }
    if(!slot){
      const free=one('SELECT n FROM slots WHERE pool=? AND expires<=? ORDER BY expires LIMIT 1',p.id,now);
      const n=free?.n ?? p.cursor+1;
      if(n>getCorpusTotal()) return {task:null};
      if(!free) run('UPDATE pools SET cursor=? WHERE id=?',n,p.id);
      slot={n,ticket:randomUUID()};
    }
    if((slot.area&&slot.area!==area)||(slot.member??null)!==member)slot.ticket=randomUUID();
    const expires=now+600000;
    run('INSERT OR REPLACE INTO slots(pool,n,owner,ticket,expires,area,member) VALUES(?,?,?,?,?,?,?)',p.id,slot.n,owner,slot.ticket,expires,area,member);
    const sentence=one('SELECT text,meaning,category FROM corpus_sentences WHERE sort_order=?',slot.n);
    check(sentence,'语料不存在');
    return {task:{...sentence,n:slot.n,ticket:slot.ticket,expires}};
  }))));
  app.post([base+'/check',base+'/submit'],upload.single('audio'),route(async (req,res)=>{
    const preview=req.path.endsWith('/check');
    const owner=ownerOf(req), {ticket}=req.body;
    let duration=Math.round(Number(req.body.duration));
    const file=req.file;
    check(file && file.size>=1024 && /^audio\/(webm|mp4|ogg|wav)$/.test(file.mimetype) && duration>=1000 && duration<=125000,'请提交 1 至 120 秒的有效录音',400);
    const magic = file.buffer.toString('hex',0,4);
    const valid = {'audio/webm':magic==='1a45dfa3','audio/ogg':magic==='4f676753',
      'audio/mp4':file.buffer.toString('ascii',4,8)==='ftyp',
      'audio/wav':magic==='52494646' && file.buffer.toString('ascii',8,12)==='WAVE'};
    check(valid[file.mimetype],'无法识别音频格式',400);
    // Avoid decoding unauthorized retries. Recheck the lease after inference.
    const pool=poolOf(req);
    const args=[ticket,pool.id,owner];
    check(typeof ticket==='string','请重新领取任务',400);
    if(!preview && one('SELECT id FROM takes WHERE id=? AND pool=? AND owner=?',...args))return res.json({ok:true});
    check(pool.active,'该活动已暂停');
    check(one('SELECT 1 FROM slots WHERE ticket=? AND pool=? AND owner=? AND expires>?',...args,Date.now()),'任务已过期或已提交，请重新领取');
    duration=await inspectVoice(file.buffer);
    check(duration>=950,'录音不足一秒，请重新录制',422);
    if(preview)return res.json({ok:true});
    let written;
    try {
      const result=atomic(()=>{
        const p=poolOf(req);
        if(one('SELECT id FROM takes WHERE id=? AND pool=? AND owner=?',ticket,p.id,owner)) return {ok:true};
        check(p.active,'该活动已暂停');
        const s=one('SELECT * FROM slots WHERE ticket=? AND pool=? AND owner=?',ticket,p.id,owner);
        check(s && s.expires>Date.now(),'任务已过期或已提交，请重新领取');
        if(s.member&&!groups(p.id,true).some(g=>g.member===s.member))s.member=null;
        const {text}=one('SELECT text FROM corpus_sentences WHERE sort_order=?',s.n);
        fs.writeFileSync(path.join(dir,s.ticket),file.buffer,{flag:'wx'});
        written=path.join(dir,s.ticket);
        run('INSERT INTO takes(id,pool,n,sentence,owner,mime,duration,created,area,member) VALUES(?,?,?,?,?,?,?,?,?,?)',s.ticket,p.id,s.n,text,owner,file.mimetype,duration,Date.now(),s.area||p.region,s.member);
        run('DELETE FROM slots WHERE ticket=?',s.ticket);
        run('UPDATE pools SET submitted=submitted+1,pending=pending+1 WHERE id=?',p.id);
        return {ok:true};
      });
      res.json(result);
    } catch(e) { if(written) fs.unlinkSync(written); throw e; }
  }));
}










