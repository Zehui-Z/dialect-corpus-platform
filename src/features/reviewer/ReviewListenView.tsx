import React, { useCallback, useEffect, useRef, useState } from 'react';
import { REGION_MAP, RecordingItem } from '../../types';
import { resolveAudioUrl } from '../../services/api';
import { formatTime } from '../../utils/audio';
import { PauseIcon, PlayIcon, RotateCcwIcon, StarIcon } from '../../components/Icons';
import { RejectActionButton } from '../../components/RejectActionButton';

interface ReviewListenViewProps {
  recording: RecordingItem;
  positionLabel: string;
  backLabel?: string;
  onBack: () => void;
  onSkip: () => void;
  onApprove: () => Promise<void>;
  onReject: (reasons: string[], note: string) => Promise<void>;
}

export const ReviewListenView: React.FC<ReviewListenViewProps> = ({
  recording,
  positionLabel,
  backLabel = '← 返回列表',
  onBack,
  onSkip,
  onApprove,
  onReject,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(recording.durationSec || 4);
  const [speed, setSpeed] = useState(1);
  const [autoPlayNext, setAutoPlayNext] = useState(true);
  const [busy, setBusy] = useState(false);

  const audioUrl = resolveAudioUrl(recording);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(recording.durationSec || 4);

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.playbackRate = speed;
      if (autoPlayNext && audioUrl) {
        audioRef.current
          .play()
          .then(() => setIsPlaying(true))
          .catch(() => setIsPlaying(false));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording.id, recording.updatedAt]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      if (el.ended || el.currentTime >= (el.duration || duration) - 0.05) {
        el.currentTime = 0;
      }
      el.play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    }
  }, [audioUrl, duration, isPlaying]);

  const replay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    el.currentTime = 0;
    setCurrentTime(0);
    el.play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false));
  }, [audioUrl]);

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextTime = Number(e.target.value);
    setCurrentTime(nextTime);
    if (audioRef.current) {
      audioRef.current.currentTime = nextTime;
    }
  };

  const handleApproveClick = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      audioRef.current?.pause();
      setIsPlaying(false);
      await onApprove();
    } finally {
      setBusy(false);
    }
  }, [busy, onApprove]);

  const handleRejectClick = useCallback(
    async (reasons: string[] = []) => {
      if (busy) return;
      setBusy(true);
      try {
        audioRef.current?.pause();
        setIsPlaying(false);
        await onReject(reasons, '');
      } finally {
        setBusy(false);
      }
    },
    [busy, onReject]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        void handleApproveClick();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        void handleRejectClick([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleApproveClick, handleRejectClick, togglePlay]);

  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const peaks = recording.peaks.length > 0 ? recording.peaks : Array(40).fill(0.45);
  const lines = recording.sentenceText.split('\n');

  return (
    <div className="listen-view">
      <div className="listen-topbar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
          {backLabel}
        </button>
        <span className="listen-position">{positionLabel}</span>
      </div>

      <div className="breadcrumb">
        <span className="region-locked">
          <StarIcon className="brand-star" />
          <span>{REGION_MAP[recording.region].name}</span>
        </span>
        <span className="sep">/</span>
        <span>{recording.collectorName}</span>
        <span className="sep">/</span>
        <span>
          {recording.sentenceId} · V{recording.version}
        </span>
        {recording.status === 'approved' && <span className="tag tag-approved">当前：合格</span>}
        {recording.status === 'rejected' && <span className="tag tag-rejected">当前：不合格</span>}
      </div>

      <div className="hero-stage listen-stage">
        <div className={`halo${isPlaying ? ' active-pulse' : ''}`} />
        <h1
          className={`prompt-title${recording.sentenceText.length > 22 ? ' long' : ''}`}
          key={`${recording.id}-${recording.updatedAt}`}
        >
          {lines.map((line, i) => (
            <span className="prompt-line" key={i}>
              <span className="prompt-line-inner">{line}</span>
            </span>
          ))}
        </h1>
      </div>

      <audio
        ref={audioRef}
        src={audioUrl}
        preload="auto"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => setIsPlaying(false)}
      />

      <div className="capsule review">
        <div className="review-track">
          <div className="waveform-bars" aria-label="音频波形进度条">
            {peaks.map((amp, idx) => {
              const ratio = idx / peaks.length;
              const played = ratio <= progress;
              return (
                <span
                  key={idx}
                  className={`wf-bar${played ? ' played' : ''}`}
                  style={{ height: `${Math.max(16, Math.round(amp * 100))}%` }}
                />
              );
            })}
            <input
              type="range"
              className="seek-input"
              min={0}
              max={duration || 1}
              step={0.05}
              value={currentTime}
              onChange={handleSeek}
              aria-label="拖动播放进度"
            />
          </div>
        </div>

        <span className="capsule-timer review-timer">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>

        <button
          type="button"
          className="mic-btn"
          onClick={togglePlay}
          aria-label={isPlaying ? '暂停播放' : '播放录音'}
        >
          {isPlaying ? <PauseIcon size={28} /> : <PlayIcon size={28} />}
        </button>
      </div>

      <div className="playback-controls">
        <button type="button" className="btn-link" onClick={replay}>
          <RotateCcwIcon size={16} />
          重播
        </button>
        <select
          className="select select-compact"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          aria-label="播放倍速"
        >
          <option value={0.75}>0.75 ×</option>
          <option value={1}>1.0 ×</option>
          <option value={1.25}>1.25 ×</option>
          <option value={1.5}>1.5 ×</option>
        </select>
        <label className="checkbox-inline">
          <input
            type="checkbox"
            checked={autoPlayNext}
            onChange={(e) => setAutoPlayNext(e.target.checked)}
          />
          <span>自动连播</span>
        </label>
      </div>

      <div className="decision-bar">
        <RejectActionButton
          label="不合格 · 退回"
          className="btn btn-danger decision-btn-lg"
          disabled={busy}
          align="center"
          large
          onReject={(reasons) => handleRejectClick(reasons)}
        />
        <button
          type="button"
          className="btn btn-dark decision-btn-lg"
          onClick={handleApproveClick}
          disabled={busy}
        >
          合格 →
        </button>
        <button type="button" className="btn btn-ghost decision-skip-btn" onClick={onSkip} disabled={busy}>
          跳过
        </button>
      </div>

      <div className="studio-shortcut desktop-only" style={{ marginTop: 14 }}>
        鼠标悬停「不合格」可点选理由直接退回，直接点击则不附理由退回　·　空格 播放　← 不合格　→ 合格
      </div>
    </div>
  );
};
