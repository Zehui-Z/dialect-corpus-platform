import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CollectorProfile, CorpusSentence, REGION_MAP, RecordingItem } from '../../types';
import { createDemoWavBlob, formatTime, pickSupportedAudioMimeType } from '../../utils/audio';
import { LockIcon, MicIcon, PauseIcon, PlayIcon, RotateCcwIcon, StarIcon } from '../../components/Icons';

interface CollectorStudioProps {
  collector: CollectorProfile;
  corpus: CorpusSentence[];
  userRecordings: RecordingItem[];
  focusedSentenceId: string | null;
  onClearFocusedSentence: () => void;
  onSubmitRecording: (sentence: CorpusSentence, blob: Blob, durationSec: number) => Promise<void>;
  onSkipSentence: (sentence: CorpusSentence) => Promise<void>;
  onGoHistory: () => void;
  onNotify: (msg: string) => void;
}

type StudioPhase = 'idle' | 'recording' | 'saved';

const IDLE_LEVELS = [12, 24, 34, 20, 14];

export const CollectorStudio: React.FC<CollectorStudioProps> = ({
  collector,
  corpus,
  userRecordings,
  focusedSentenceId,
  onClearFocusedSentence,
  onSubmitRecording,
  onSkipSentence,
  onGoHistory,
  onNotify,
}) => {
  const regionName = REGION_MAP[collector.region].name;

  const recordingMap = useMemo(() => {
    const map = new Map<string, RecordingItem>();
    for (const r of userRecordings) {
      map.set(r.sentenceId, r);
    }
    return map;
  }, [userRecordings]);

  const rejectedList = useMemo(
    () => userRecordings.filter((r) => r.status === 'rejected'),
    [userRecordings]
  );

  // Pin current sentence while recording / just auto-saved so user can replay or re-record before clicking "下一条"
  const [pinnedSentenceId, setPinnedSentenceId] = useState<string | null>(null);

  useEffect(() => {
    if (focusedSentenceId) {
      setPinnedSentenceId(null);
    }
  }, [focusedSentenceId]);

  const currentSentence = useMemo<CorpusSentence | null>(() => {
    if (pinnedSentenceId) {
      const pinned = corpus.find((s) => s.id === pinnedSentenceId);
      if (pinned) return pinned;
    }
    if (focusedSentenceId) {
      const found = corpus.find((s) => s.id === focusedSentenceId);
      if (found) return found;
    }
    const nextFresh = corpus.find((s) => !recordingMap.has(s.id));
    if (nextFresh) return nextFresh;
    if (rejectedList.length > 0) {
      const firstRejected = corpus.find((s) => s.id === rejectedList[0].sentenceId);
      if (firstRejected) return firstRejected;
    }
    return null;
  }, [corpus, focusedSentenceId, pinnedSentenceId, recordingMap, rejectedList]);

  const existingRecord = currentSentence ? recordingMap.get(currentSentence.id) : undefined;
  const isRedo = existingRecord?.status === 'rejected';

  const [phase, setPhase] = useState<StudioPhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(IDLE_LEVELS);
  const [micError, setMicError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Auto-saved recording playback state
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [savedDuration, setSavedDuration] = useState(0);
  const [playbackSec, setPlaybackSec] = useState(0);
  const [isPlayingBack, setIsPlayingBack] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const chunksRef = useRef<Blob[]>([]);
  const simulatedModeRef = useRef<boolean>(false);
  const replayAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeSentenceRef = useRef<CorpusSentence | null>(currentSentence);

  useEffect(() => {
    activeSentenceRef.current = currentSentence;
  }, [currentSentence]);

  const cleanupRecordingHandles = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    mediaRecorderRef.current = null;
    setLevels(IDLE_LEVELS);
  }, []);

  const stopPlayback = useCallback(() => {
    if (replayAudioRef.current) {
      replayAudioRef.current.pause();
      replayAudioRef.current.currentTime = 0;
    }
    setIsPlayingBack(false);
    setPlaybackSec(0);
  }, []);

  const resetLocalState = useCallback(() => {
    stopPlayback();
    if (replayAudioRef.current) {
      replayAudioRef.current = null;
    }
    if (savedUrl) {
      URL.revokeObjectURL(savedUrl);
    }
    setSavedUrl(null);
    setSavedDuration(0);
    setElapsedSec(0);
    setPhase('idle');
    setMicError(null);
  }, [savedUrl, stopPlayback]);

  useEffect(() => {
    cleanupRecordingHandles();
    resetLocalState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSentence?.id]);

  useEffect(() => {
    return () => {
      cleanupRecordingHandles();
      if (savedUrl) URL.revokeObjectURL(savedUrl);
      if (replayAudioRef.current) replayAudioRef.current.pause();
    };
  }, [cleanupRecordingHandles, savedUrl]);

  const finalizeAndAutoSave = useCallback(
    async (sentence: CorpusSentence, blob: Blob, durationSec: number, previewUrl: string) => {
      setPinnedSentenceId(sentence.id);
      setSavedUrl((prev) => {
        if (prev && prev !== previewUrl) URL.revokeObjectURL(prev);
        return previewUrl;
      });
      if (replayAudioRef.current) {
        replayAudioRef.current.pause();
        replayAudioRef.current = null;
      }
      setSavedDuration(durationSec);
      setElapsedSec(durationSec);
      setPlaybackSec(0);
      setIsPlayingBack(false);
      setPhase('saved');

      setIsSaving(true);
      try {
        await onSubmitRecording(sentence, blob, durationSec);
        onNotify('已上传并同步至后台，可回放或点击「下一条」');
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '上传保存失败，请点击麦克风重试');
      } finally {
        setIsSaving(false);
      }
    },
    [onNotify, onSubmitRecording]
  );

  const startSimulatedRecording = useCallback(() => {
    if (!currentSentence) return;
    stopPlayback();
    setMicError(null);
    setPinnedSentenceId(currentSentence.id);
    simulatedModeRef.current = true;
    startTimeRef.current = performance.now();
    setElapsedSec(0);
    setPhase('recording');

    timerRef.current = window.setInterval(() => {
      const sec = (performance.now() - startTimeRef.current) / 1000;
      setElapsedSec(sec);
      setLevels([
        10 + Math.round(Math.random() * 22),
        14 + Math.round(Math.random() * 24),
        18 + Math.round(Math.random() * 20),
        12 + Math.round(Math.random() * 24),
        10 + Math.round(Math.random() * 20),
      ]);
    }, 120);
  }, [currentSentence, stopPlayback]);

  const startRecording = useCallback(async () => {
    if (!currentSentence || phase === 'recording') return;
    stopPlayback();
    setMicError(null);
    simulatedModeRef.current = false;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      setMicError(
        import.meta.env.DEV
          ? '当前环境不支持麦克风录音（手机非 HTTPS 访问会受浏览器限制），开发环境可用下方「模拟录音体验」测试。'
          : '当前浏览器无法调用麦克风，请确认网址为 https:// 开头，或改用系统自带浏览器（Safari / Chrome）打开。'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const mimeType = pickSupportedAudioMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      mediaRecorderRef.current = recorder;

      const recordingSentence = currentSentence;
      setPinnedSentenceId(recordingSentence.id);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const duration = Math.max(0.5, (performance.now() - startTimeRef.current) / 1000);
        const actualType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: actualType });
        const url = URL.createObjectURL(blob);
        cleanupRecordingHandles();
        void finalizeAndAutoSave(recordingSentence, blob, duration, url);
      };

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        const tickWave = () => {
          analyser.getByteFrequencyData(data);
          const pick = [2, 5, 9, 14, 20].map((idx) => {
            const v = data[idx] ?? 0;
            return Math.max(8, Math.min(38, Math.round(8 + (v / 255) * 32)));
          });
          setLevels(pick);
          rafRef.current = requestAnimationFrame(tickWave);
        };
        tickWave();
      } catch {
        // Fallback if AudioContext unavailable
      }

      startTimeRef.current = performance.now();
      setElapsedSec(0);
      setPhase('recording');
      recorder.start();

      timerRef.current = window.setInterval(() => {
        setElapsedSec((performance.now() - startTimeRef.current) / 1000);
      }, 100);
    } catch {
      setMicError(
        import.meta.env.DEV
          ? '未获取到麦克风权限（请允许浏览器使用麦克风，或点击「模拟录音体验」测试上传）。'
          : '请点击浏览器提示中的「允许」打开麦克风权限，然后重新点击话筒按钮开始录音。'
      );
    }
  }, [cleanupRecordingHandles, currentSentence, finalizeAndAutoSave, phase, stopPlayback]);

  const stopRecording = useCallback(async () => {
    if (phase !== 'recording') return;
    if (simulatedModeRef.current) {
      const sentence = activeSentenceRef.current;
      const duration = Math.max(1.5, (performance.now() - startTimeRef.current) / 1000);
      cleanupRecordingHandles();
      if (!sentence) return;
      const blob = createDemoWavBlob(Date.now() % 997, duration);
      const url = URL.createObjectURL(blob);
      await finalizeAndAutoSave(sentence, blob, duration, url);
      return;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }, [cleanupRecordingHandles, finalizeAndAutoSave, phase]);

  const handleCancelCurrentRecording = useCallback(() => {
    if (phase === 'recording') {
      if (mediaRecorderRef.current) {
        mediaRecorderRef.current.onstop = null;
        if (mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      }
      cleanupRecordingHandles();
    }
    if (savedUrl) {
      setElapsedSec(savedDuration);
      setPhase('saved');
    } else {
      setElapsedSec(0);
      setPhase('idle');
    }
  }, [cleanupRecordingHandles, phase, savedDuration, savedUrl]);

  const toggleReplay = useCallback(() => {
    if (!savedUrl) return;
    if (isPlayingBack && replayAudioRef.current) {
      replayAudioRef.current.pause();
      setIsPlayingBack(false);
      return;
    }
    if (!replayAudioRef.current) {
      const audio = new Audio(savedUrl);
      audio.ontimeupdate = () => {
        setPlaybackSec(audio.currentTime);
      };
      audio.onended = () => {
        setIsPlayingBack(false);
        setPlaybackSec(0);
      };
      replayAudioRef.current = audio;
    }
    if (replayAudioRef.current.ended) {
      replayAudioRef.current.currentTime = 0;
    }
    replayAudioRef.current
      .play()
      .then(() => setIsPlayingBack(true))
      .catch(() => setIsPlayingBack(false));
  }, [isPlayingBack, savedUrl]);

  const handleNextSentence = useCallback(() => {
    if (isSaving) return;
    stopPlayback();
    if (currentSentence && focusedSentenceId === currentSentence.id) {
      onClearFocusedSentence();
    }
    setPinnedSentenceId(null);
    resetLocalState();
  }, [currentSentence, focusedSentenceId, isSaving, onClearFocusedSentence, resetLocalState, stopPlayback]);

  const handleSkip = useCallback(async () => {
    if (!currentSentence || phase === 'recording') return;
    try {
      await onSkipSentence(currentSentence);
      if (focusedSentenceId === currentSentence.id) {
        onClearFocusedSentence();
      }
      setPinnedSentenceId(null);
      resetLocalState();
      onNotify(`已跳过 ${currentSentence.id}，后续可在录音记录中补录`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '跳过失败，请重试');
    }
  }, [currentSentence, focusedSentenceId, onClearFocusedSentence, onNotify, onSkipSentence, phase, resetLocalState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (phase === 'idle') {
          void startRecording();
        } else if (phase === 'recording') {
          void stopRecording();
        } else if (phase === 'saved') {
          toggleReplay();
        }
      } else if (e.code === 'ArrowRight' && phase === 'saved') {
        e.preventDefault();
        handleNextSentence();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleNextSentence, phase, startRecording, stopRecording, toggleReplay]);

  const completedCount = useMemo(
    () => userRecordings.filter((r) => r.status !== 'skipped').length,
    [userRecordings]
  );

  const totalDurationSec = useMemo(
    () => userRecordings.reduce((acc, r) => acc + (r.status === 'skipped' ? 0 : r.durationSec), 0),
    [userRecordings]
  );

  const promptLines = currentSentence ? currentSentence.text.split('\n') : [];

  return (
    <>
      <main className="main-wrap">
        <section className="studio">
          {rejectedList.length > 0 && !isRedo && phase !== 'saved' && (
            <div className="redo-banner">
              <span>你有 {rejectedList.length} 条录音被退回，需要重新录制</span>
              <button type="button" onClick={onGoHistory}>
                去查看
              </button>
            </div>
          )}

          {!currentSentence ? (
            <div className="hero-stage">
              <div className="halo" />
              <h1 className="prompt-title">
                <span className="prompt-line">
                  <span className="prompt-line-inner">当前语料已全部完成</span>
                </span>
              </h1>
              <p className="studio-subhint">
                感谢你的录制！你可以在「录音记录」中查看审核进度或补录跳过的条目。
              </p>
              <div className="studio-actions">
                <button type="button" className="btn btn-dark" onClick={onGoHistory}>
                  查看录音记录 →
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="breadcrumb">
                <span className="region-locked" title="所属方言片区已绑定到您的专属链接">
                  <StarIcon className="brand-star" />
                  <span>{regionName}</span>
                  <LockIcon />
                </span>
                <span className="sep">/</span>
                <span>{currentSentence.category}</span>
                <span className="sep">/</span>
                <span>
                  {isRedo
                    ? `退回重录 · ${currentSentence.id}`
                    : `第 ${String(currentSentence.order).padStart(3, '0')} 条`}
                </span>
              </div>

              <div className="hero-stage">
                <div className={`halo${phase === 'recording' || isPlayingBack ? ' active-pulse' : ''}`} />
                <h1
                  className={`prompt-title${currentSentence.text.length > 22 ? ' long' : ''}`}
                  key={currentSentence.id}
                >
                  {promptLines.map((line, i) => (
                    <span className="prompt-line" key={i}>
                      <span className="prompt-line-inner">{line}</span>
                    </span>
                  ))}
                </h1>

                {currentSentence.meaning && (
                  <div className="meaning-hint">
                    <span>普通话意思：{currentSentence.meaning}</span>
                  </div>
                )}

                {isRedo &&
                  existingRecord &&
                  phase !== 'saved' &&
                  ((existingRecord.rejectReasons && existingRecord.rejectReasons.length > 0) ||
                    Boolean(existingRecord.rejectNote)) && (
                    <div className="redo-reason-pill">
                      <strong>不合格理由：</strong>
                      {existingRecord.rejectReasons?.join('、')}
                      {existingRecord.rejectNote
                        ? `${existingRecord.rejectReasons?.length ? ' · ' : ''}${existingRecord.rejectNote}`
                        : ''}
                    </div>
                  )}
              </div>

              <div className="studio-subhint">
                {phase === 'idle' && `请用${regionName}家乡话自然朗读上面这句话`}
                {phase === 'recording' && '正在录音中，读完后点击停止图标即可自动上传保存'}
                {phase === 'saved' && (
                  <span className="saved-badge">
                    {isSaving ? '正在上传同步至后台…' : '✓ 已自动保存并同步 · 可回放或点麦克风重录覆盖'}
                  </span>
                )}
              </div>

              <div className="capsule-wrap">
                <div className={`capsule-row${phase === 'saved' ? ' saved-layout' : ''}`}>
                  <div className={`capsule${phase === 'recording' ? ' recording' : ''}`}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      {phase === 'recording' && <span className="rec-dot" aria-label="录音中" />}
                      <div className="levels" aria-hidden="true">
                        {levels.map((h, i) => (
                          <span key={i} className="level-bar" style={{ height: `${h}px` }} />
                        ))}
                      </div>
                    </div>

                    <span className="capsule-timer">
                      {phase === 'saved' ? formatTime(savedDuration) : formatTime(elapsedSec)}
                    </span>

                    {phase !== 'recording' ? (
                      <button
                        type="button"
                        className="mic-btn"
                        onClick={startRecording}
                        aria-label={phase === 'saved' ? '重新录音（覆盖）' : '开始录音'}
                        title={phase === 'saved' ? '重新录音（覆盖当前录音）' : '开始录音'}
                      >
                        <MicIcon size={34} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="stop-btn"
                        onClick={stopRecording}
                        aria-label="完成本句录音"
                        title="完成本句录音并自动上传"
                      >
                        <span className="stop-square" />
                      </button>
                    )}
                  </div>

                  {phase === 'saved' && (
                    <div className="saved-side-actions">
                      <button
                        type="button"
                        className={`replay-pill${isPlayingBack ? ' playing' : ''}`}
                        onClick={toggleReplay}
                        aria-label={isPlayingBack ? '暂停回放' : '回放录音'}
                      >
                        <span className="replay-icon-circle">
                          {isPlayingBack ? <PauseIcon size={24} /> : <PlayIcon size={24} />}
                        </span>
                        <span className="replay-text-col">
                          <span className="replay-label">{isPlayingBack ? '暂停' : '回放'}</span>
                          <span className="replay-sub">
                            {isPlayingBack
                              ? `${formatTime(playbackSec)} / ${formatTime(savedDuration)}`
                              : formatTime(savedDuration)}
                          </span>
                        </span>
                      </button>

                      <button
                        type="button"
                        className="next-big-btn"
                        onClick={handleNextSentence}
                        disabled={isSaving}
                      >
                        下一条 →
                      </button>
                    </div>
                  )}
                </div>

                {micError && (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, maxWidth: 480 }}>
                    <div className="form-error" style={{ margin: 0 }}>{micError}</div>
                    {import.meta.env.DEV && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={startSimulatedRecording}
                      >
                        使用模拟录音体验（仅本地开发可见）
                      </button>
                    )}
                  </div>
                )}

                {phase === 'idle' && (
                  <div className="studio-actions">
                    <button type="button" className="btn-link" onClick={handleSkip}>
                      跳过本条 ↗
                    </button>
                  </div>
                )}

                {phase === 'recording' && (
                  <div className="studio-actions">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={handleCancelCurrentRecording}>
                      <RotateCcwIcon />
                      放弃重录
                    </button>
                  </div>
                )}

                <div className="studio-shortcut desktop-only">
                  {phase === 'idle' && '点击麦克风或按空格键开始录音'}
                  {phase === 'recording' && '点击停止图标或按空格键完成本句录音'}
                  {phase === 'saved' && '空格 回放 / 暂停　　点击麦克风重录覆盖　　→ 下一条'}
                </div>
              </div>
            </>
          )}
        </section>
      </main>

      <footer className="bottom-footer">
        <div>
          录制人：{collector.name}（{regionName}）
        </div>
        <div className="footer-center">
          已录制 {completedCount} / {corpus.length} 条
        </div>
        <div className="footer-right">累计 {formatTime(totalDurationSec)}</div>
      </footer>
    </>
  );
};
