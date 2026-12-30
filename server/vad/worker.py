"""Silero VAD v6.2.0. One process, independent recurrent state per recording."""
import json, os, struct, subprocess, sys, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parents[1] / '.vad-runtime'))
import numpy as np
import onnxruntime as ort
import imageio_ffmpeg

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
options = ort.SessionOptions()
options.intra_op_num_threads = options.inter_op_num_threads = 1
model = ort.InferenceSession(str(ROOT / 'silero_vad.onnx'), options, providers=['CPUExecutionProvider'])
rate = np.array(16000, dtype=np.int64)

def detect(raw):
    # Write uploaded bytes to a private seekable temp file so MP4/M4A with trailing moov atoms decode reliably.
    # Restrict demuxers and protocols to local file input and pipe output only.
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(prefix='miluo-vad-', suffix='.bin', delete=False) as tmp:
            tmp.write(raw)
            tmp_path = tmp.name
        proc = subprocess.run([FFMPEG, '-nostdin','-v','error','-protocol_whitelist','file,pipe',
            '-format_whitelist','wav,ogg,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2',
            '-threads','1','-i',tmp_path,'-map','0:a:0','-t','126','-ac','1','-ar','16000',
            '-f','s16le','pipe:1'],capture_output=True,timeout=12)
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    if proc.returncode or not proc.stdout:
        return {'code':'invalid'}
    audio=np.frombuffer(proc.stdout,dtype='<i2').astype(np.float32)/32768
    ms=round(len(audio)/16)
    if ms < 500 or ms > 125000:
        return {'code':'length'}
    if np.max(np.abs(audio)) < 0.0005:
        return {'code':'silent'}
    state=np.zeros((2,1,128),dtype=np.float32)
    audio=np.pad(audio,(64,(-len(audio))%512))
    run=best=voices=gap=0
    for i in range(0,len(audio)-64,512):
        prob,state=model.run(None,{'input':audio[None,i:i+576], 'state':state,'sr':rate})
        if prob.item() >= 0.5:
            run+=1
            voices+=1
            gap=0
            best=max(best,run)
        else:
            gap+=1
            if gap>2:
                run=0
    # Eight positive 32 ms frames in one utterance. Long mostly-empty clips
    # need more than a token syllable. Borderline/noisy speech goes to humans.
    ok=best>=8 and voices*32>=min(1000,ms*0.08)
    return {'code':'speech' if ok else 'noise','duration':ms,'speechMs':voices*32}

if __name__=='__main__':
    stream=sys.stdin.buffer
    while True:
        header=stream.read(4)
        if not header:
            break
        size=struct.unpack('>I',header)[0]
        payload=stream.read(size)
        if len(payload)!=size:
            break
        try:
            result=detect(payload)
        except Exception as error:
            print(type(error).__name__,file=sys.stderr)
            result={'code':'offline'}
        print(json.dumps(result),flush=True)
