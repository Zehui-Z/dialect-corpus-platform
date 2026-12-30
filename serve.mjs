const origin=new URL(process.env.PUBLIC_ORIGIN||'http://localhost');
if(origin.protocol!=='https:'|| origin.origin!==process.env.PUBLIC_ORIGIN ||
  !/^1\d{10}$/.test(process.env.INIT_ADMIN_PHONE||'')) {
  throw Error('Set PUBLIC_ORIGIN to a bare https origin and INIT_ADMIN_PHONE to the admin phone.');
}
Object.assign(process.env,{NODE_ENV:'production',SEED_DEMO:'false',HOST:process.env.MILUO_CONTAINER==='1'?'0.0.0.0':'127.0.0.1',PORT:'3001'});
process.env.INIT_ADMIN_NAME ||= '蒋校长';
await import('./server/index.mjs');

