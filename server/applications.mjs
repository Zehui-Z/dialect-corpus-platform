import crypto from 'node:crypto';
import {db,mapAdminRow} from './db.mjs';

const one=(sql,...p)=>db.prepare(sql).get(...p);
const run=(sql,...p)=>db.prepare(sql).run(...p);
const day=86400000;
const key='miluoEntry';
const options={path:'/api/auth',httpOnly:true,sameSite:'lax',secure:!!process.env.PUBLIC_ORIGIN};

const secret=req=>req.headers.cookie?.match(/(?:^|; *)miluoEntry=([a-zA-Z0-9_-]{32})(?=;|$)/)?.[1];
const fresh=()=>crypto.randomBytes(24).toString('base64url');
const remember=(res,value)=>res.cookie(key,value,{...options,maxAge:90*day});
export function forget(res){res.clearCookie(key,options)}
export function login(row,res,token=fresh(),redirect){
  run('INSERT INTO admin_sessions(token,admin_id,created_at) VALUES(?,?,?)',token,row.id,new Date().toISOString());
  if(row.id==='adm-root')remember(res,token);
  if(redirect)return res.redirect(303,redirect);
  res.set('Cache-Control','no-store').json({token,admin:mapAdminRow(row)});
}
export function mountApplications(app){
  app.post('/api/auth/entry',(req,res)=>{
    res.set('Cache-Control','no-store');
    if(!req.is('application/json'))return res.sendStatus(415);
    const token=secret(req);
    const row=token&&one("SELECT a.* FROM admins a JOIN admin_sessions s ON s.admin_id=a.id WHERE a.id='adm-root' AND s.token=? AND a.status='active' AND s.created_at>?",token,new Date(Date.now()-90*day).toISOString());
    res.json(row?{status:'active',token,admin:mapAdminRow(row)}:{status:'new'});
  });
}
