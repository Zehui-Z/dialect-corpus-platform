import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AdminAccount,
  CollectorProfile,
  CorpusSentence,
  CreateAdminInput,
  CreateCollectorInput,
  REGIONS,
  REGION_MAP,
  RecordingItem,
  RecordingStatus,
  RegionId,
  UpdateAdminInput,
  UpdateCollectorInput,
  buildCollectorShareUrl,
  formatRegionList,
} from '../../types';
import { resolveAudioUrl } from '../../services/api';
import { copyTextToClipboard, formatDateTime, formatTime } from '../../utils/audio';
import { CheckIcon, CopyIcon, LinkIcon, PauseIcon, PlayIcon, PlusIcon } from '../../components/Icons';
import { Modal } from '../../components/Modal';
import { RejectActionButton } from '../../components/RejectActionButton';
import { ReviewListenView } from '../reviewer/ReviewListenView';

export type AdminTab = 'review' | 'members';

interface AdminPanelProps {
  activeTab: AdminTab;
  admin: AdminAccount;
  collectors: CollectorProfile[];
  recordings: RecordingItem[];
  admins: AdminAccount[];
  corpus: CorpusSentence[];
  onCreateCollector: (input: CreateCollectorInput) => Promise<CollectorProfile>;
  onUpdateCollector: (input: UpdateCollectorInput) => Promise<void>;
  onDeleteCollector: (id: string) => Promise<void>;
  onCreateAdmin: (input: CreateAdminInput) => Promise<void>;
  onUpdateAdmin: (input: UpdateAdminInput) => Promise<void>;
  onDeleteAdmin: (id: string) => Promise<void>;
  onSubmitDecision: (params: {
    recordingId: string;
    action: 'approved' | 'rejected';
    reasons?: string[];
    note?: string;
  }) => Promise<void>;
  onNotify: (msg: string) => void;
}

const STATUS_META: Record<RecordingStatus, { label: string; className: string }> = {
  pending: { label: '待审核', className: 'tag-pending' },
  approved: { label: '合格', className: 'tag-approved' },
  rejected: { label: '不合格', className: 'tag-rejected' },
  skipped: { label: '已跳过', className: 'tag-skipped' },
};

interface CollectorStatSummary {
  collector: CollectorProfile;
  recorded: number;
  pending: number;
  approved: number;
  rejected: number;
  skipped: number;
  totalDurationSec: number;
  lastUpdatedAt: string | null;
  progressPct: number;
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  activeTab,
  admin,
  collectors,
  recordings,
  admins,
  corpus,
  onCreateCollector,
  onUpdateCollector,
  onDeleteCollector,
  onCreateAdmin,
  onUpdateAdmin,
  onDeleteAdmin,
  onSubmitDecision,
  onNotify,
}) => {
  const allowedRegions = useMemo(
    () => REGIONS.filter((r) => admin.regions.includes(r.id)),
    [admin.regions]
  );

  // ===== Tab 1: Review (By Collector) =====
  const [collectorSearch, setCollectorSearch] = useState('');
  const [regionFilter, setRegionFilter] = useState<'all' | RegionId>('all');
  const [sortBy, setSortBy] = useState<'pending' | 'recent' | 'recorded'>('pending');

  // Selected collector drill-down
  const [selectedCollectorId, setSelectedCollectorId] = useState<string | null>(null);
  const [recKeyword, setRecKeyword] = useState('');
  const [recStatusFilter, setRecStatusFilter] = useState<'all' | RecordingStatus>('all');
  const [listeningRecId, setListeningRecId] = useState<string | null>(null);
  const [listenOnlyPending, setListenOnlyPending] = useState(true);

  // Inline audio playback on list
  const [playingRecId, setPlayingRecId] = useState<string | null>(null);
  const [busyRecId, setBusyRecId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Copy link feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // ===== Tab 2: Members & Links =====
  const [membersSubTab, setMembersSubTab] = useState<'collectors' | 'admins'>('collectors');
  const [memberKeyword, setMemberKeyword] = useState('');

  // Create/Edit Collector Modal
  const [collectorModalOpen, setCollectorModalOpen] = useState(false);
  const [editingCollector, setEditingCollector] = useState<CollectorProfile | null>(null);
  const [generatedCollector, setGeneratedCollector] = useState<CollectorProfile | null>(null);
  const [colName, setColName] = useState('');
  const [colRegion, setColRegion] = useState<RegionId>(admin.regions[0] ?? 'miluo');
  const [colError, setColError] = useState<string | null>(null);
  const [colSubmitting, setColSubmitting] = useState(false);

  // Create/Edit Admin Modal
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [editingAdmin, setEditingAdmin] = useState<AdminAccount | null>(null);
  const [admPhone, setAdmPhone] = useState('');
  const [admName, setAdmName] = useState('');
  const [admRegions, setAdmRegions] = useState<RegionId[]>(admin.regions);
  const [admError, setAdmError] = useState<string | null>(null);
  const [admSubmitting, setAdmSubmitting] = useState(false);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  // Stop inline audio when entering continuous listening or switching tab
  useEffect(() => {
    if (listeningRecId || activeTab !== 'review') {
      audioRef.current?.pause();
      setPlayingRecId(null);
    }
  }, [activeTab, listeningRecId]);

  const handleCopyShareLink = async (collector: CollectorProfile, withShareMessage = false) => {
    const url = buildCollectorShareUrl(collector.token);
    const regionName = REGION_MAP[collector.region].name;
    const content = withShareMessage
      ? `【汨罗方言语料采集】${collector.name}您好，请点开您的${regionName}专属链接开始录制（无需登录，打开即录）：\n${url}`
      : url;
    const ok = await copyTextToClipboard(content);
    if (ok) {
      setCopiedId(withShareMessage ? `${collector.id}-msg` : collector.id);
      onNotify(withShareMessage ? '已复制微信分享文案' : `已复制「${collector.name}」的专属录制链接`);
      window.setTimeout(() => setCopiedId((cur) => (cur?.startsWith(collector.id) ? null : cur)), 2000);
    } else {
      onNotify('复制失败，请手动长按复制链接');
    }
  };

  // Per-collector stats map
  const collectorStatsList = useMemo<CollectorStatSummary[]>(() => {
    const byCollector = new Map<string, RecordingItem[]>();
    for (const r of recordings) {
      const arr = byCollector.get(r.collectorId) ?? [];
      arr.push(r);
      byCollector.set(r.collectorId, arr);
    }

    return collectors.map((col) => {
      const list = byCollector.get(col.id) ?? [];
      let recorded = 0;
      let pending = 0;
      let approved = 0;
      let rejected = 0;
      let skipped = 0;
      let totalDurationSec = 0;
      let lastUpdatedAt: string | null = null;

      for (const r of list) {
        if (!lastUpdatedAt || r.updatedAt > lastUpdatedAt) {
          lastUpdatedAt = r.updatedAt;
        }
        if (r.status === 'skipped') {
          skipped += 1;
        } else {
          recorded += 1;
          totalDurationSec += r.durationSec;
          if (r.status === 'pending') pending += 1;
          else if (r.status === 'approved') approved += 1;
          else if (r.status === 'rejected') rejected += 1;
        }
      }

      const progressPct =
        corpus.length > 0 ? Math.min(100, Math.round((recorded / corpus.length) * 100)) : 0;

      return {
        collector: col,
        recorded,
        pending,
        approved,
        rejected,
        skipped,
        totalDurationSec,
        lastUpdatedAt,
        progressPct,
      };
    });
  }, [collectors, corpus.length, recordings]);

  const filteredCollectorStats = useMemo(() => {
    const q = collectorSearch.trim().toLowerCase();
    const list = collectorStatsList.filter((item) => {
      if (regionFilter !== 'all' && item.collector.region !== regionFilter) return false;
      if (q && !item.collector.name.toLowerCase().includes(q)) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'pending') {
        if (b.pending !== a.pending) return b.pending - a.pending;
        return (b.lastUpdatedAt ?? '').localeCompare(a.lastUpdatedAt ?? '');
      }
      if (sortBy === 'recorded') {
        if (b.recorded !== a.recorded) return b.recorded - a.recorded;
        return b.pending - a.pending;
      }
      return (b.lastUpdatedAt ?? b.collector.createdAt).localeCompare(
        a.lastUpdatedAt ?? a.collector.createdAt
      );
    });
  }, [collectorSearch, collectorStatsList, regionFilter, sortBy]);

  // Global metrics (within admin's allowed regions)
  const globalMetrics = useMemo(() => {
    let totalRecorded = 0;
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const r of recordings) {
      if (r.status === 'skipped') continue;
      totalRecorded += 1;
      if (r.status === 'pending') pending += 1;
      else if (r.status === 'approved') approved += 1;
      else if (r.status === 'rejected') rejected += 1;
    }
    return {
      collectorCount: collectors.filter((c) => c.status === 'active').length,
      totalRecorded,
      pending,
      approved,
      rejected,
    };
  }, [collectors, recordings]);

  // Selected collector details
  const selectedCollectorStat = useMemo(() => {
    if (!selectedCollectorId) return null;
    return collectorStatsList.find((s) => s.collector.id === selectedCollectorId) ?? null;
  }, [collectorStatsList, selectedCollectorId]);

  const selectedCollectorRecordings = useMemo(() => {
    if (!selectedCollectorId) return [];
    return recordings.filter((r) => r.collectorId === selectedCollectorId);
  }, [recordings, selectedCollectorId]);

  const filteredSelectedRecordings = useMemo(() => {
    const q = recKeyword.trim().toLowerCase();
    return selectedCollectorRecordings.filter((r) => {
      if (recStatusFilter !== 'all' && r.status !== recStatusFilter) return false;
      if (
        q &&
        !r.sentenceText.toLowerCase().includes(q) &&
        !r.sentenceId.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [recKeyword, recStatusFilter, selectedCollectorRecordings]);

  // Continuous listening queue for selected collector
  const listenQueue = useMemo(() => {
    return selectedCollectorRecordings.filter((r) => {
      if (r.status === 'skipped') return false;
      if (listenOnlyPending && r.status !== 'pending') return false;
      return true;
    });
  }, [listenOnlyPending, selectedCollectorRecordings]);

  const activeListeningItem = useMemo(() => {
    if (!listeningRecId) return null;
    return listenQueue.find((r) => r.id === listeningRecId) ?? null;
  }, [listenQueue, listeningRecId]);

  const activeListenIndex = useMemo(() => {
    if (!activeListeningItem) return -1;
    return listenQueue.findIndex((r) => r.id === activeListeningItem.id);
  }, [activeListeningItem, listenQueue]);

  const advanceListenNext = (currentId: string, removedFromQueue: boolean) => {
    const idx = listenQueue.findIndex((r) => r.id === currentId);
    if (removedFromQueue) {
      const rest = listenQueue.filter((r) => r.id !== currentId);
      if (rest.length === 0) {
        setListeningRecId(null);
        onNotify('该录制人的待审录音已全部处理完毕');
        return;
      }
      const next = rest[idx % rest.length] ?? rest[0];
      setListeningRecId(next.id);
    } else {
      if (listenQueue.length <= 1) {
        onNotify('列表中只有这一条音频');
        return;
      }
      const next = listenQueue[(idx + 1) % listenQueue.length];
      setListeningRecId(next.id);
    }
  };

  const togglePlayInline = (item: RecordingItem) => {
    if (playingRecId === item.id) {
      audioRef.current?.pause();
      setPlayingRecId(null);
      return;
    }
    const url = resolveAudioUrl(item);
    if (!url) return;
    if (audioRef.current) audioRef.current.pause();
    const audio = new Audio(url);
    audio.onended = () => setPlayingRecId(null);
    audioRef.current = audio;
    audio.play().then(() => setPlayingRecId(item.id)).catch(() => setPlayingRecId(null));
  };

  const handleQuickDecision = async (
    item: RecordingItem,
    action: 'approved' | 'rejected',
    reasons?: string[]
  ) => {
    if (busyRecId) return;
    setBusyRecId(item.id);
    try {
      await onSubmitDecision({ recordingId: item.id, action, reasons });
      if (action === 'approved') {
        onNotify(`已判定「合格」：${item.collectorName} · ${item.sentenceId}`);
      } else if (reasons && reasons.length > 0) {
        onNotify(`已判定「不合格」（${reasons.join('、')}）：${item.sentenceId}`);
      } else {
        onNotify(`已判定「不合格」并退回重录：${item.collectorName} · ${item.sentenceId}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '审核提交失败');
    } finally {
      setBusyRecId(null);
    }
  };

  const openCollectorDetail = (collectorId: string) => {
    setSelectedCollectorId(collectorId);
    setRecKeyword('');
    setRecStatusFilter('all');
    setListeningRecId(null);
  };

  const startCollectorContinuousReview = (onlyPending: boolean, startId?: string) => {
    const pool = selectedCollectorRecordings.filter((r) => {
      if (r.status === 'skipped') return false;
      if (onlyPending && r.status !== 'pending') return false;
      return true;
    });
    if (pool.length === 0) {
      onNotify(onlyPending ? '该录制人当前没有待审核的音频' : '该录制人暂无可听审的音频');
      return;
    }
    setListenOnlyPending(onlyPending);
    setListeningRecId(startId ?? pool[0].id);
  };

  // ===== Collector Modal Handlers =====
  const openCreateCollectorModal = () => {
    setEditingCollector(null);
    setGeneratedCollector(null);
    setColName('');
    setColRegion(admin.regions[0] ?? 'miluo');
    setColError(null);
    setCollectorModalOpen(true);
  };

  const openEditCollectorModal = (col: CollectorProfile) => {
    setEditingCollector(col);
    setGeneratedCollector(null);
    setColName(col.name);
    setColRegion(col.region);
    setColError(null);
    setCollectorModalOpen(true);
  };

  const handleSaveCollector = async (e: React.FormEvent) => {
    e.preventDefault();
    setColError(null);
    setColSubmitting(true);
    try {
      if (editingCollector) {
        await onUpdateCollector({
          id: editingCollector.id,
          name: colName,
          region: colRegion,
        });
        onNotify(`已更新录制人「${colName.trim() || editingCollector.name}」`);
        setCollectorModalOpen(false);
      } else {
        const created = await onCreateCollector({ name: colName, region: colRegion });
        setGeneratedCollector(created);
        onNotify(`已生成「${created.name}」的专属录制链接`);
      }
    } catch (err) {
      setColError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setColSubmitting(false);
    }
  };

  const handleToggleCollectorStatus = async (col: CollectorProfile) => {
    const nextStatus = col.status === 'active' ? 'disabled' : 'active';
    await onUpdateCollector({ id: col.id, status: nextStatus });
    onNotify(nextStatus === 'active' ? `已启用「${col.name}」的录制链接` : `已停用「${col.name}」的录制链接`);
  };

  const handleDeleteCollector = async (col: CollectorProfile) => {
    if (
      !window.confirm(
        `确认删除录制人「${col.name}」？其专属链接将立即失效（已上传的物理音频文件仍保留在服务器 storage 目录）。`
      )
    ) {
      return;
    }
    await onDeleteCollector(col.id);
    if (selectedCollectorId === col.id) {
      setSelectedCollectorId(null);
      setListeningRecId(null);
    }
    onNotify(`已删除录制人「${col.name}」`);
  };

  // ===== Admin Modal Handlers =====
  const openCreateAdminModal = () => {
    setEditingAdmin(null);
    setAdmPhone('');
    setAdmName('');
    setAdmRegions([...admin.regions]);
    setAdmError(null);
    setAdminModalOpen(true);
  };

  const openEditAdminModal = (target: AdminAccount) => {
    setEditingAdmin(target);
    setAdmPhone(target.phone);
    setAdmName(target.name);
    setAdmRegions([...target.regions]);
    setAdmError(null);
    setAdminModalOpen(true);
  };

  const toggleAdminRegion = (regionId: RegionId) => {
    setAdmRegions((prev) =>
      prev.includes(regionId) ? prev.filter((r) => r !== regionId) : [...prev, regionId]
    );
    setAdmError(null);
  };

  const handleSaveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdmError(null);
    if (admRegions.length === 0) {
      setAdmError('请至少选择一个负责的方言片区');
      return;
    }
    setAdmSubmitting(true);
    try {
      if (editingAdmin) {
        await onUpdateAdmin({
          id: editingAdmin.id,
          name: admName,
          regions: admRegions,
        });
        onNotify(`已更新管理员「${admName.trim() || editingAdmin.name}」`);
      } else {
        await onCreateAdmin({
          phone: admPhone,
          name: admName,
          regions: admRegions,
        });
        onNotify(`已添加管理员「${admName.trim()}」（${formatRegionList(admRegions)}）`);
      }
      setAdminModalOpen(false);
    } catch (err) {
      setAdmError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setAdmSubmitting(false);
    }
  };

  const handleToggleAdminStatus = async (target: AdminAccount) => {
    if (target.id === admin.id) {
      onNotify('不能停用当前登录的管理员账号');
      return;
    }
    const nextStatus = target.status === 'active' ? 'disabled' : 'active';
    await onUpdateAdmin({ id: target.id, status: nextStatus });
    onNotify(nextStatus === 'active' ? `已启用管理员 ${target.name}` : `已停用管理员 ${target.name}`);
  };

  const handleDeleteAdmin = async (target: AdminAccount) => {
    if (target.id === admin.id) {
      onNotify('不能删除当前登录的管理员账号');
      return;
    }
    if (!window.confirm(`确认删除管理员「${target.name}（${target.phone}）」？`)) return;
    await onDeleteAdmin(target.id);
    onNotify(`已删除管理员 ${target.name}`);
  };

  // Filtered lists for Members tab
  const filteredMembersCollectors = useMemo(() => {
    const q = memberKeyword.trim().toLowerCase();
    return collectorStatsList.filter((item) => {
      if (!q) return true;
      return (
        item.collector.name.toLowerCase().includes(q) ||
        REGION_MAP[item.collector.region].name.includes(q)
      );
    });
  }, [collectorStatsList, memberKeyword]);

  const filteredAdmins = useMemo(() => {
    const q = memberKeyword.trim().toLowerCase();
    return admins.filter((a) => {
      if (!q) return true;
      return a.name.toLowerCase().includes(q) || a.phone.includes(q);
    });
  }, [admins, memberKeyword]);

  // ===== Render Level 3: Continuous Listening View =====
  if (activeTab === 'review' && selectedCollectorStat && activeListeningItem) {
    return (
      <main className="main-wrap wide">
        <ReviewListenView
          recording={activeListeningItem}
          backLabel={`← 返回 ${selectedCollectorStat.collector.name} 的音频列表`}
          positionLabel={`第 ${activeListenIndex + 1} / ${listenQueue.length} 条 · ${
            listenOnlyPending ? '待审队列' : '全部音频'
          }`}
          onBack={() => setListeningRecId(null)}
          onSkip={() => advanceListenNext(activeListeningItem.id, false)}
          onApprove={async () => {
            const id = activeListeningItem.id;
            const sid = activeListeningItem.sentenceId;
            await onSubmitDecision({ recordingId: id, action: 'approved' });
            onNotify(`已判定「合格」：${sid}`);
            advanceListenNext(id, listenOnlyPending);
          }}
          onReject={async (reasons, note) => {
            const id = activeListeningItem.id;
            const sid = activeListeningItem.sentenceId;
            await onSubmitDecision({
              recordingId: id,
              action: 'rejected',
              reasons,
              note,
            });
            onNotify(`已判定「不合格」并退回重录：${sid}`);
            advanceListenNext(id, listenOnlyPending);
          }}
        />
      </main>
    );
  }

  return (
    <main className="main-wrap wide">
      {/* ===== TAB 1: AUDIO REVIEW (BY COLLECTOR) ===== */}
      {activeTab === 'review' && !selectedCollectorStat && (
        <>
          <div className="page-head">
            <h1 className="page-title">
              <span>音频审核</span>
              <span className="page-count">{formatRegionList(admin.regions)}</span>
            </h1>
          </div>

          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">待审核音频</span>
              <span className="metric-value">{globalMetrics.pending}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">已录音频总数</span>
              <span className="metric-value">{globalMetrics.totalRecorded}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">审核合格</span>
              <span className="metric-value">{globalMetrics.approved}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">在用录制人</span>
              <span className="metric-value">{globalMetrics.collectorCount}</span>
            </div>
          </div>

          <div className="filters-bar">
            <input
              type="search"
              className="input input-search"
              placeholder="搜索录制人姓名"
              value={collectorSearch}
              onChange={(e) => setCollectorSearch(e.target.value)}
            />
            {allowedRegions.length > 1 ? (
              <select
                className="select"
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value as 'all' | RegionId)}
                aria-label="按方言片区筛选"
              >
                <option value="all">全部负责片区</option>
                {allowedRegions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="tag tag-region">负责片区：{formatRegionList(admin.regions)}</span>
            )}
            <select
              className="select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'pending' | 'recent' | 'recorded')}
              aria-label="排序方式"
            >
              <option value="pending">待审核优先</option>
              <option value="recent">最近上传优先</option>
              <option value="recorded">已录最多优先</option>
            </select>
            <button
              type="button"
              className="btn btn-dark filters-cta"
              onClick={openCreateCollectorModal}
            >
              <LinkIcon size={16} />
              生成录制链接
            </button>
          </div>

          {filteredCollectorStats.length === 0 ? (
            <div className="sheet">
              <div className="empty-state">
                <p style={{ margin: '0 0 14px' }}>
                  {collectors.length === 0
                    ? '当前负责片区还没有录制人，点击下方按钮生成第一个专属录制链接。'
                    : '没有符合筛选条件的录制人。'}
                </p>
                {collectors.length === 0 && (
                  <button type="button" className="btn btn-dark btn-sm" onClick={openCreateCollectorModal}>
                    <LinkIcon size={14} />
                    生成录制链接
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="collector-cards-grid">
              {filteredCollectorStats.map((item) => {
                const { collector } = item;
                const isCopied = copiedId === collector.id;
                return (
                  <div
                    className={`collector-stat-card${item.pending > 0 ? ' has-pending' : ''}`}
                    key={collector.id}
                  >
                    <div className="collector-card-top">
                      <div className="collector-card-name">
                        <span>{collector.name}</span>
                        <span className="tag tag-region">{REGION_MAP[collector.region].name}</span>
                        {collector.status === 'disabled' && (
                          <span className="tag tag-disabled">链接已停用</span>
                        )}
                      </div>

                      {item.pending > 0 && (
                        <span className="pending-pill-highlight">待审 {item.pending}</span>
                      )}
                    </div>

                    <div className="collector-progress-block">
                      <div className="collector-progress-head">
                        <span>
                          已录 <strong>{item.recorded}</strong> / {corpus.length} 条
                        </span>
                        <span>累计 {formatTime(item.totalDurationSec)}</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${item.progressPct}%` }} />
                      </div>
                    </div>

                    <div className="collector-card-actions">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => handleCopyShareLink(collector, false)}
                      >
                        {isCopied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                        {isCopied ? '已复制链接' : '复制链接'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-dark btn-sm"
                        onClick={() => openCollectorDetail(collector.id)}
                      >
                        {item.pending > 0 ? `审核音频 (${item.pending})` : '查看音频'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ===== TAB 1 LEVEL 2: SELECTED COLLECTOR AUDIO AUDIT ===== */}
      {activeTab === 'review' && selectedCollectorStat && (
        <>
          <div className="page-head">
            <div className="detail-head-left">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectedCollectorId(null)}
              >
                ← 返回录制人列表
              </button>
              <div className="detail-title-row">
                <h1 className="page-title" style={{ fontSize: 26 }}>
                  <span>{selectedCollectorStat.collector.name}</span>
                </h1>
                <span className="tag tag-region">
                  {REGION_MAP[selectedCollectorStat.collector.region].name}
                </span>
                <span className="page-count">
                  已录 {selectedCollectorStat.recorded}/{corpus.length} 条 · 累计{' '}
                  {formatTime(selectedCollectorStat.totalDurationSec)}
                </span>
              </div>
            </div>

            <div className="toolbar-actions">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => handleCopyShareLink(selectedCollectorStat.collector, false)}
              >
                {copiedId === selectedCollectorStat.collector.id ? <CheckIcon /> : <CopyIcon />}
                复制专属链接
              </button>
              <button
                type="button"
                className="btn btn-dark"
                onClick={() =>
                  startCollectorContinuousReview(selectedCollectorStat.pending > 0)
                }
              >
                {selectedCollectorStat.pending > 0
                  ? `连续听审（待审 ${selectedCollectorStat.pending}）→`
                  : '连续听审全部 →'}
              </button>
            </div>
          </div>

          <div className="filters-bar">
            <input
              type="search"
              className="input input-search"
              placeholder="搜索句子内容或编号（如 S001）"
              value={recKeyword}
              onChange={(e) => setRecKeyword(e.target.value)}
            />
            <select
              className="select"
              value={recStatusFilter}
              onChange={(e) => setRecStatusFilter(e.target.value as 'all' | RecordingStatus)}
              aria-label="按审核状态筛选"
            >
              <option value="all">全部状态（{selectedCollectorRecordings.length}）</option>
              <option value="pending">待审核（{selectedCollectorStat.pending}）</option>
              <option value="approved">合格（{selectedCollectorStat.approved}）</option>
              <option value="rejected">不合格（{selectedCollectorStat.rejected}）</option>
              <option value="skipped">已跳过（{selectedCollectorStat.skipped}）</option>
            </select>
          </div>

          <div className="sheet">
            <div className="sheet-head sheet-row collector-audit-grid">
              <div>语料句子与音频信息</div>
              <div>状态</div>
              <div style={{ textAlign: 'right' }}>快捷审核操作</div>
            </div>

            {filteredSelectedRecordings.length === 0 ? (
              <div className="empty-state">
                {selectedCollectorRecordings.length === 0
                  ? '该录制人还没有上传任何录音，可将专属链接发给对方，录完后此处会自动实时出现。'
                  : '当前筛选条件下没有音频记录。'}
              </div>
            ) : (
              filteredSelectedRecordings.map((item) => {
                const meta = STATUS_META[item.status];
                const isPlaying = playingRecId === item.id;
                const hasAudio = item.status !== 'skipped' && Boolean(resolveAudioUrl(item));
                const isBusy = busyRecId === item.id;
                return (
                  <div className="sheet-row collector-audit-grid" key={item.id}>
                    <div className="row-primary">
                      <div className="row-text" title={item.sentenceText.replace(/\n/g, '')}>
                        {item.sentenceText.replace(/\n/g, ' ')}
                      </div>
                      <div className="row-meta">
                        <span>{item.sentenceId}</span>
                        <span>·</span>
                        <span>
                          {item.status === 'skipped'
                            ? '跳过未录'
                            : `${formatTime(item.durationSec)} · V${item.version}`}
                        </span>
                        <span>·</span>
                        <span>{formatDateTime(item.updatedAt)}</span>
                      </div>
                      {item.status === 'rejected' && (item.rejectReasons?.length || item.rejectNote) && (
                        <div className="row-reason">
                          退回说明：
                          {item.rejectReasons?.join('、')}
                          {item.rejectNote
                            ? `${item.rejectReasons?.length ? ' · ' : ''}${item.rejectNote}`
                            : ''}
                        </div>
                      )}
                    </div>

                    <div>
                      <span className={`tag ${meta.className}`}>{meta.label}</span>
                    </div>

                    <div className="row-actions audit-row-actions">
                      {hasAudio ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => togglePlayInline(item)}
                          >
                            {isPlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
                            {isPlaying ? '暂停' : '试听'}
                          </button>
                          <button
                            type="button"
                            className={`btn btn-sm ${
                              item.status === 'approved' ? 'btn-success-solid' : 'btn-outline'
                            }`}
                            disabled={isBusy}
                            onClick={() => handleQuickDecision(item, 'approved')}
                          >
                            合格
                          </button>
                          <RejectActionButton
                            label="不合格"
                            className={`btn btn-sm ${
                              item.status === 'rejected' ? 'btn-danger' : 'btn-danger-text'
                            }`}
                            disabled={isBusy}
                            align="right"
                            onReject={(reasons) => handleQuickDecision(item, 'rejected', reasons)}
                          />
                          <button
                            type="button"
                            className="btn btn-dark btn-sm"
                            onClick={() =>
                              startCollectorContinuousReview(false, item.id)
                            }
                            title="进入详细听审页（支持倍速、波形拖动及选填退回原因）"
                          >
                            听审
                          </button>
                        </>
                      ) : (
                        <span style={{ fontSize: 15, color: 'var(--text-muted)' }}>无音频</span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {/* ===== TAB 2: MEMBERS & SHARE LINKS ===== */}
      {activeTab === 'members' && (
        <>
          <div className="page-head">
            <div className="sub-tabs" role="tablist" aria-label="成员分类">
              <button
                type="button"
                role="tab"
                aria-selected={membersSubTab === 'collectors'}
                className={`sub-tab${membersSubTab === 'collectors' ? ' active' : ''}`}
                onClick={() => {
                  setMembersSubTab('collectors');
                  setMemberKeyword('');
                }}
              >
                录制人链接 ({collectors.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={membersSubTab === 'admins'}
                className={`sub-tab${membersSubTab === 'admins' ? ' active' : ''}`}
                onClick={() => {
                  setMembersSubTab('admins');
                  setMemberKeyword('');
                }}
              >
                管理员账号 ({admins.length})
              </button>
            </div>

            <div className="toolbar-actions">
              {membersSubTab === 'collectors' ? (
                <button type="button" className="btn btn-dark" onClick={openCreateCollectorModal}>
                  <LinkIcon size={15} />
                  生成录制链接
                </button>
              ) : (
                <button type="button" className="btn btn-dark" onClick={openCreateAdminModal}>
                  <PlusIcon />
                  添加管理员
                </button>
              )}
            </div>
          </div>

          <div className="notice-bar">
            {membersSubTab === 'collectors' ? (
              <span>
                填写录制人名称与方言片区即可生成专属录制链接，发给录制人后无需注册登录、点开即录；录完的音频实时同步到「音频审核」。
              </span>
            ) : (
              <span>
                管理员使用手机号 + 验证码登录后台；添加其他管理员时需指定其负责的方言片区，登录后仅查看与审核所负责片区的音频。
              </span>
            )}
          </div>

          <div className="filters-bar">
            <input
              type="search"
              className="input input-search"
              placeholder={
                membersSubTab === 'collectors' ? '搜索录制人姓名或片区' : '搜索管理员姓名或手机号'
              }
              value={memberKeyword}
              onChange={(e) => setMemberKeyword(e.target.value)}
            />
          </div>

          {membersSubTab === 'collectors' ? (
            <div className="sheet">
              <div className="sheet-head sheet-row collectors-manage-grid">
                <div>录制人名称</div>
                <div>方言片区</div>
                <div>录制统计</div>
                <div style={{ textAlign: 'right' }}>专属链接与操作</div>
              </div>

              {filteredMembersCollectors.length === 0 ? (
                <div className="empty-state">暂无录制人链接，点击右上角「生成录制链接」创建。</div>
              ) : (
                filteredMembersCollectors.map((item) => {
                  const col = item.collector;
                  const shareUrl = buildCollectorShareUrl(col.token);
                  const isCopied = copiedId === col.id;
                  return (
                    <div className="sheet-row collectors-manage-grid" key={col.id}>
                      <div className="row-primary">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600 }}>{col.name}</span>
                          {col.status === 'disabled' && (
                            <span className="tag tag-disabled">已停用</span>
                          )}
                        </div>
                        <div className="storage-path" title={shareUrl}>
                          {shareUrl}
                        </div>
                      </div>

                      <div>
                        <span className="tag tag-region">{REGION_MAP[col.region].name}</span>
                      </div>

                      <div style={{ fontSize: 15.5, color: 'var(--text-dim)' }}>
                        已录 <strong>{item.recorded}</strong>/{corpus.length} · 合格 {item.approved}
                        {item.pending > 0 ? ` · 待审 ${item.pending}` : ''}
                      </div>

                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-dark btn-sm"
                          onClick={() => handleCopyShareLink(col, false)}
                        >
                          {isCopied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                          {isCopied ? '已复制' : '复制链接'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => openEditCollectorModal(col)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => handleToggleCollectorStatus(col)}
                        >
                          {col.status === 'active' ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-text btn-sm"
                          onClick={() => handleDeleteCollector(col)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="sheet">
              <div className="sheet-head sheet-row admins-manage-grid">
                <div>管理员姓名</div>
                <div>登录手机号</div>
                <div>负责方言片区</div>
                <div style={{ textAlign: 'right' }}>操作</div>
              </div>

              {filteredAdmins.length === 0 ? (
                <div className="empty-state">没有匹配的管理员账号。</div>
              ) : (
                filteredAdmins.map((acc) => (
                  <div className="sheet-row admins-manage-grid" key={acc.id}>
                    <div className="row-primary">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600 }}>{acc.name}</span>
                        {acc.id === admin.id && <span className="tag tag-approved">当前登录</span>}
                        {acc.status === 'disabled' && (
                          <span className="tag tag-disabled">已停用</span>
                        )}
                      </div>
                      <div className="row-meta">
                        <span>创建于 {formatDateTime(acc.createdAt)}</span>
                      </div>
                    </div>

                    <div style={{ fontVariantNumeric: 'tabular-nums', fontSize: 16.5 }}>
                      {acc.phone}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {acc.regions.length === REGIONS.length ? (
                        <span className="tag tag-version">全部片区</span>
                      ) : (
                        acc.regions.map((rid) => (
                          <span className="tag tag-region" key={rid}>
                            {REGION_MAP[rid]?.name ?? rid}
                          </span>
                        ))
                      )}
                    </div>

                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => openEditAdminModal(acc)}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={acc.id === admin.id}
                        onClick={() => handleToggleAdminStatus(acc)}
                      >
                        {acc.status === 'active' ? '停用' : '启用'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-text btn-sm"
                        disabled={acc.id === admin.id}
                        onClick={() => handleDeleteAdmin(acc)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}

      {/* ===== MODAL: CREATE / EDIT COLLECTOR SHARE LINK ===== */}
      <Modal
        open={collectorModalOpen}
        title={
          generatedCollector
            ? '专属录制链接已生成'
            : editingCollector
              ? '编辑录制人信息'
              : '生成专属录制链接'
        }
        wide
        onClose={() => setCollectorModalOpen(false)}
      >
        {generatedCollector ? (
          <div className="generated-link-panel">
            <div className="generated-summary">
              <strong>{generatedCollector.name}</strong>
              <span className="tag tag-region">{REGION_MAP[generatedCollector.region].name}</span>
            </div>
            <p className="form-hint" style={{ margin: '0 0 12px' }}>
              将下方专属链接直接发给录制人，手机或电脑点开即可录音并查看自己的历史记录，无需注册或输入手机号：
            </p>
            <div className="share-url-box">{buildCollectorShareUrl(generatedCollector.token)}</div>

            <div className="share-actions-stack">
              <button
                type="button"
                className="btn btn-dark"
                style={{ width: '100%' }}
                onClick={() => handleCopyShareLink(generatedCollector, false)}
              >
                {copiedId === generatedCollector.id ? <CheckIcon /> : <CopyIcon />}
                {copiedId === generatedCollector.id ? '已复制专属链接' : '一键复制专属链接'}
              </button>
              <button
                type="button"
                className="btn btn-outline"
                style={{ width: '100%' }}
                onClick={() => handleCopyShareLink(generatedCollector, true)}
              >
                {copiedId === `${generatedCollector.id}-msg` ? <CheckIcon /> : <CopyIcon />}
                复制微信分享文案
              </button>
            </div>

            <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
              <a
                href={buildCollectorShareUrl(generatedCollector.token)}
                target="_blank"
                rel="noreferrer"
                className="btn btn-ghost btn-sm"
                style={{ textDecoration: 'none' }}
              >
                新窗口打开预览 ↗
              </a>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setCollectorModalOpen(false)}
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSaveCollector}>
            <div className="form-group">
              <label className="form-label" htmlFor="col-name">
                录制人名称
              </label>
              <input
                id="col-name"
                type="text"
                className="input input-full"
                maxLength={24}
                placeholder="例如：周建国、长乐镇王大伯"
                value={colName}
                onChange={(e) => {
                  setColName(e.target.value);
                  setColError(null);
                }}
              />
            </div>

            <div className="form-group">
              <span className="form-label">所属方言片区（锁定到专属链接，录制人不可更改）</span>
              <div className="choice-grid-3">
                {allowedRegions.map((reg) => (
                  <button
                    key={reg.id}
                    type="button"
                    className={`choice-card${colRegion === reg.id ? ' selected' : ''}`}
                    onClick={() => setColRegion(reg.id)}
                  >
                    <span className="choice-card-title">{reg.name}</span>
                    <span className="choice-card-desc">{reg.description}</span>
                  </button>
                ))}
              </div>
            </div>

            {colError && <div className="form-error">{colError}</div>}

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setCollectorModalOpen(false)}
              >
                取消
              </button>
              <button type="submit" className="btn btn-dark" disabled={colSubmitting}>
                {colSubmitting
                  ? '处理中…'
                  : editingCollector
                    ? '保存修改'
                    : '生成专属链接'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* ===== MODAL: CREATE / EDIT ADMIN ===== */}
      <Modal
        open={adminModalOpen}
        title={editingAdmin ? '编辑管理员' : '添加管理员'}
        wide
        onClose={() => setAdminModalOpen(false)}
      >
        <form onSubmit={handleSaveAdmin}>
          <div className="form-group">
            <label className="form-label" htmlFor="adm-name">
              管理员姓名
            </label>
            <input
              id="adm-name"
              type="text"
              className="input input-full"
              maxLength={24}
              placeholder="例如：李主任、长乐片审核负责人"
              value={admName}
              onChange={(e) => {
                setAdmName(e.target.value);
                setAdmError(null);
              }}
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="adm-phone">
              登录手机号（用于短信验证码登录管理端）
            </label>
            <input
              id="adm-phone"
              type="tel"
              className="input input-full"
              inputMode="numeric"
              maxLength={11}
              placeholder="请输入 11 位手机号"
              value={admPhone}
              disabled={Boolean(editingAdmin)}
              onChange={(e) => {
                setAdmPhone(e.target.value.replace(/\D/g, ''));
                setAdmError(null);
              }}
            />
          </div>

          <div className="form-group">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <span className="form-label" style={{ margin: 0 }}>
                负责方言片区（可多选）
              </span>
              {allowedRegions.length > 1 && (
                <button
                  type="button"
                  className="btn-link"
                  style={{ fontSize: 15, padding: '4px 10px', color: 'var(--accent)' }}
                  onClick={() => {
                    const allIds = allowedRegions.map((r) => r.id);
                    setAdmRegions(admRegions.length === allIds.length ? [allIds[0]] : allIds);
                  }}
                >
                  {admRegions.length === allowedRegions.length ? '仅选首个片区' : '全选全部片区'}
                </button>
              )}
            </div>
            <div className="choice-grid-3">
              {allowedRegions.map((reg) => {
                const selected = admRegions.includes(reg.id);
                return (
                  <button
                    key={reg.id}
                    type="button"
                    className={`choice-card${selected ? ' selected' : ''}`}
                    onClick={() => toggleAdminRegion(reg.id)}
                  >
                    <span className="choice-card-title">
                      {selected ? `✓ ${reg.name}` : reg.name}
                    </span>
                    <span className="choice-card-desc">{reg.description}</span>
                  </button>
                );
              })}
            </div>
            <p className="form-hint">
              该管理员登录后仅可查看、审核与生成所负责片区的录制链接。
            </p>
          </div>

          {admError && <div className="form-error">{admError}</div>}

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setAdminModalOpen(false)}
            >
              取消
            </button>
            <button type="submit" className="btn btn-dark" disabled={admSubmitting}>
              {admSubmitting ? '保存中…' : editingAdmin ? '保存修改' : '确认添加管理员'}
            </button>
          </div>
        </form>
      </Modal>
    </main>
  );
};
