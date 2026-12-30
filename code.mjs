import {DatabaseSync} from 'node:sqlite';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
const data=process.env.DIALECT_DATA;
const db=new DatabaseSync(join(data,'dialect.db'),{readOnly:true});
const admin=db.prepare("SELECT phone FROM admins WHERE id='adm-root' AND status='active'").get();
db.close();
try {
  if(!/^1\d{10}$/.test(admin?.phone)) throw Error();
  const f=join(data,'login-'+admin.phone+'.txt');
  if(Date.now()-statSync(f).mtimeMs>=300000) throw Error();
  const code=readFileSync(f,'utf8').trim();
  if(!/^\d{6}$/.test(code)) throw Error();
  console.log('主管理员验证码　'+code+'　仅供本人使用');
} catch {
  console.error('暂无有效验证码，请先在登录页点击「获取验证码」。');
  process.exitCode=1;
}
