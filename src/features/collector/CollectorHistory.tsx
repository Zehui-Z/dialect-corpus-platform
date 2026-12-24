import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CollectorProfile, REGION_MAP, RecordingItem, RecordingStatus } from '../../types';
import { resolveAudioUrl } from '../../services/api';
import { formatDateTime, formatTime } from '../../utils/audio';
import { PauseIcon, PlayIcon, RotateCcwIcon } from '../../components/Icons';

interface CollectorHistoryProps {
  collector: CollectorProfile;
  corpusCount: number;
  recordings: RecordingItem[];
  onReRecord: (sentenceId: string) => void;
  onContinueCollect: () => void;
}

const STATUS_META: Record<RecordingStatus, { label: string; className: string }> = {
  pending: { label: '待审核', className: 'tag-pending' },
  approved: { label: '合格', className: 'tag-approved' },
  rejected: { label: '不合格·需重录', className: 'tag-rejected' },
  skipped: { label: '已跳过', className: 'tag-skipped' },
};

export const CollectorHistory: React.FC<CollectorHistoryProps> = ({
  collector,
  corpusCount,
  recordings,
  onReRecord,
  onContinueCollect,
}) => {
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | RecordingStatus>('all');
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const stats = useMemo(() => {
    let recorded = 0;
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    let totalDuration = 0;
    for (const r of recordings) {
      if (r.status === 'skipped') continue;
      recorded += 1;
      totalDuration += r.durationSec;
      if (r.status === 'approved') approved += 1;
      else if (r.status === 'pending') pending += 1;
      else if (r.status === 'rejected') rejected += 1;
    }
    return { recorded, approved, pending, rejected, totalDuration };
  }, [recordings]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return recordings.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (q && !r.sentenceText.toLowerCase().includes(q) && !r.sentenceId.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [keyword, recordings, statusFilter]);

  const togglePlay = (item: RecordingItem) => {
    if (playingId === item.id) {
      audioRef.current?.pause();
      setPlayingId(null);
      return;
    }
    const url = resolveAudioUrl(item);
    if (!url) return;
    if (audioRef.current) {
      audioRef.current.pause();
    }
    const audio = new Audio(url);
    audio.onended = () => setPlayingId(null);
    audioRef.current = audio;
    audio.play().then(() => setPlayingId(item.id)).catch(() => setPlayingId(null));
  };

  const regionName = REGION_MAP[collector.region].name;

  return (
    <main className="main-wrap wide">
      <div className="page-head">
        <h1 className="page-title">
          <span>我的录音记录</span>
          <span className="page-count">
            已录 {stats.recorded} / {corpusCount} 条
          </span>
        </h1>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-dark" onClick={onContinueCollect}>
            继续采集 →
          </button>
        </div>
      </div>

      <div className="metrics-grid">
        <div className="metric-card dark">
          <span className="metric-label">已录音频</span>
          <span className="metric-value">
            {stats.recorded}
            <span style={{ fontSize: 20, fontWeight: 500, opacity: 0.7 }}> / {corpusCount}</span>
          </span>
          <span className="metric-sub">累计时长 {formatTime(stats.totalDuration)}</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">审核合格</span>
          <span className="metric-value" style={{ color: 'var(--success)' }}>
            {stats.approved}
          </span>
          <span className="metric-sub">已通过审核归档</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">等待审核</span>
          <span className="metric-value">{stats.pending}</span>
          <span className="metric-sub">已同步至管理员端</span>
        </div>
        <div className="metric-card">
          <span className="metric-label">不合格 · 需重录</span>
          <span className="metric-value" style={{ color: stats.rejected > 0 ? 'var(--danger)' : undefined }}>
            {stats.rejected}
          </span>
          <span className="metric-sub">点击下方「重新录音」即可补录</span>
        </div>
      </div>

      <div className="filters-bar">
        <input
          type="search"
          className="input input-search"
          placeholder="搜索句子内容或编号（如 S001）"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <select
          className="select"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | RecordingStatus)}
          aria-label="按状态筛选"
        >
          <option value="all">全部状态</option>
          <option value="rejected">需重录</option>
          <option value="pending">待审核</option>
          <option value="approved">合格</option>
          <option value="skipped">已跳过</option>
        </select>
        <span className="tag tag-region">所属片区：{regionName}</span>
      </div>

      <div className="sheet">
        <div className="sheet-head sheet-row history-grid">
          <div>语料句子与说明</div>
          <div>时长 / 版本</div>
          <div>状态</div>
          <div style={{ textAlign: 'right' }}>操作</div>
        </div>

        {filtered.length === 0 ? (
          <div className="empty-state">
            {recordings.length === 0
              ? '还没有录音记录，完成朗读后会自动同步到这里。'
              : '没有符合筛选条件的录音记录。'}
          </div>
        ) : (
          filtered.map((item) => {
            const meta = STATUS_META[item.status];
            const isPlaying = playingId === item.id;
            const hasAudio = item.status !== 'skipped' && Boolean(resolveAudioUrl(item));
            return (
              <div className="sheet-row history-grid" key={item.id}>
                <div className="row-primary">
                  <div className="row-text" title={item.sentenceText.replace(/\n/g, '')}>
                    {item.sentenceText.replace(/\n/g, ' ')}
                  </div>
                  <div className="row-meta">
                    <span>{item.sentenceId}</span>
                    <span>·</span>
                    <span>更新于 {formatDateTime(item.updatedAt)}</span>
                  </div>
                  {item.status === 'rejected' &&
                    ((item.rejectReasons && item.rejectReasons.length > 0) || Boolean(item.rejectNote)) && (
                      <div className="row-reason">
                        不合格理由：
                        {item.rejectReasons?.join('、')}
                        {item.rejectNote
                          ? `${item.rejectReasons?.length ? ' · ' : ''}${item.rejectNote}`
                          : ''}
                      </div>
                    )}
                </div>

                <div className="row-cell-meta">
                  {item.status === 'skipped' ? '—' : `${formatTime(item.durationSec)} · V${item.version}`}
                </div>

                <div>
                  <span className={`tag ${meta.className}`}>{meta.label}</span>
                </div>

                <div className="row-actions">
                  {hasAudio && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => togglePlay(item)}
                    >
                      {isPlaying ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
                      {isPlaying ? '暂停' : '回放'}
                    </button>
                  )}

                  {(item.status === 'rejected' || item.status === 'skipped' || item.status === 'pending') && (
                    <button
                      type="button"
                      className={`btn btn-sm ${item.status === 'rejected' ? 'btn-dark' : 'btn-outline'}`}
                      onClick={() => onReRecord(item.sentenceId)}
                    >
                      <RotateCcwIcon size={13} />
                      {item.status === 'skipped' ? '去补录' : '重新录音'}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </main>
  );
};
