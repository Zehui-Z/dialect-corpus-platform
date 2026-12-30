import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('./vad/worker.py',import.meta.url));
const python=process.env.VAD_PYTHON || (process.platform==='win32'?'python':'python3');
const queue=[];
let child, active, timer;
const offline={code:'offline'};
function stop(proc){
  if(proc!==child)return;
  child=null;
  clearTimeout(timer);
  proc.kill();
  active?.resolve(offline);
  active=null;
  while(queue.length)queue.shift().resolve(offline);
}
function pump(){
  if(active||!queue.length)return;
  if(!child){
    const proc=child=spawn(python,['-B','-u',script],{stdio:['pipe','pipe','inherit'],windowsHide:true});
    proc.on('error',()=>stop(proc));
    proc.stdin.on('error',()=>stop(proc));
    proc.on('exit',()=>stop(proc));
    createInterface({input:proc.stdout}).on('line',line=>{
      if(proc!==child||!active)return;
      let result;
      try{result=JSON.parse(line)}catch{return stop(proc)}
      clearTimeout(timer);
      active.resolve(result);
      active=null;
      pump();
    });
  }
  const proc=child;
  active=queue.shift();
  const header=Buffer.alloc(4);
  header.writeUInt32BE(active.bytes.length);
  timer=setTimeout(()=>stop(proc),20000);
  proc.stdin.write(header);
  proc.stdin.write(active.bytes);
}

export async function inspectVoice(bytes){
  if(queue.length>=32 || queue.reduce((s,q)=>s+q.bytes.length,0)+bytes.length>64*1024*1024)
    throw Object.assign(new Error('检测繁忙，请稍后重新提交。'),{status:503});
  const result=await new Promise(resolve=>{queue.push({bytes,resolve});pump()});
  if(result?.code==='speech')return result.duration;
  const errors={
    silent:'录音不合格：没有录到声音，请检查麦克风后重录。',
    noise:'录音不合格：未检测到足够的人声，请靠近麦克风，完整朗读后重录。',
    invalid:'录音无法解码，请重新录制。',
    length:'录音时长异常，请在两分钟内读完并重录。'
  };
  const message=errors[result?.code];
  throw Object.assign(new Error(message||'语音检测暂不可用，请稍后重新提交。'),{status:message?422:503});
}
