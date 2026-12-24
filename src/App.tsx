import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AdminAccount,
  CollectorProfile,
  CorpusSentence,
  CreateAdminInput,
  CreateCollectorInput,
  REGION_MAP,
  RecordingItem,
  UpdateAdminInput,
  UpdateCollectorInput,
  formatRegionList,
} from './types';
import { api, getAdminToken } from './services/api';
import { Header, NavTabItem } from './components/Header';
import { StarIcon } from './components/Icons';
import { AdminLoginGate } from './features/auth/LoginView';
import { CollectorStudio } from './features/collector/CollectorStudio';
import { CollectorHistory } from './features/collector/CollectorHistory';
import { AdminPanel, AdminTab } from './features/admin/AdminPanel';

function extractCollectorTokenFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const pathMatch = window.location.pathname.match(/^\/c\/([^/]+)\/?$/);
  if (pathMatch && pathMatch[1]) {
    return decodeURIComponent(pathMatch[1]);
  }
  const params = new URLSearchParams(window.location.search);
  const queryToken = params.get('c') || params.get('token');
  return queryToken ? queryToken.trim() : null;
}

function upsertRecording(list: RecordingItem[], next: RecordingItem): RecordingItem[] {
  const rest = list.filter((r) => r.id !== next.id);
  return [next, ...rest];
}

// ======================================================
// Strictly Isolated Collector App (Dedicated Share Link)
// ======================================================
const CollectorApp: React.FC<{ token: string; onNotify: (msg: string) => void }> = ({
  token,
  onNotify,
}) => {
  const [loading, setLoading] = useState(true);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [collector, setCollector] = useState<CollectorProfile | null>(null);
  const [corpus, setCorpus] = useState<CorpusSentence[]>([]);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [activeTab, setActiveTab] = useState<'studio' | 'history'>('studio');
  const [focusedSentenceId, setFocusedSentenceId] = useState<string | null>(null);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await api.getCollectorBootstrap(token);
      setCollector(data.collector);
      setCorpus(data.corpus);
      setRecordings(data.recordings);
      setFatalError(null);
    } catch (err) {
      setFatalError(err instanceof Error ? err.message : '录制链接无法访问，请联系管理员');
      setCollector(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    document.body.classList.remove('desk');
    void loadBootstrap();
  }, [loadBootstrap]);

  // Real-time SSE for review decisions pushed from admin desk
  useEffect(() => {
    if (!collector) return;
    const unsubscribe = api.subscribeCollectorEvents(token, {
      onRecordingReviewed: (updated) => {
        setRecordings((prev) => upsertRecording(prev, updated));
        if (updated.status === 'rejected') {
          onNotify(`提示：${updated.sentenceId} 审核未通过，请重新录制`);
        }
      },
      onCollectorUpdated: (updated) => {
        if (updated.status !== 'active') {
          setFatalError('该录制链接已被管理员停用，请联系管理员开启');
          setCollector(null);
        } else {
          setCollector(updated);
        }
      },
      onCollectorDisabled: () => {
        setFatalError('该录制链接已失效，请联系管理员获取新链接');
        setCollector(null);
      },
    });
    return unsubscribe;
  }, [collector, onNotify, token]);

  const rejectedCount = useMemo(
    () => recordings.filter((r) => r.status === 'rejected').length,
    [recordings]
  );

  const tabs = useMemo<NavTabItem[]>(
    () => [
      { id: 'studio', label: '语料采集' },
      { id: 'history', label: '录音记录', badge: rejectedCount },
    ],
    [rejectedCount]
  );

  const handleSubmitRecording = async (
    sentence: CorpusSentence,
    blob: Blob,
    durationSec: number
  ) => {
    const saved = await api.uploadCollectorRecording({
      token,
      sentenceId: sentence.id,
      blob,
      durationSec,
    });
    setRecordings((prev) => upsertRecording(prev, saved));
  };

  const handleSkipSentence = async (sentence: CorpusSentence) => {
    const saved = await api.skipCollectorSentence(token, sentence.id);
    setRecordings((prev) => upsertRecording(prev, saved));
  };

  if (loading) {
    return (
      <div className="login-gate">
        <div className="status-card">
          <div className="brand" style={{ justifyContent: 'center', marginBottom: 10 }}>
            <StarIcon className="brand-star" />
            <span>方言语料收集平台</span>
          </div>
          <p style={{ margin: 0, color: 'var(--text-dim)' }}>正在加载专属录制空间…</p>
        </div>
      </div>
    );
  }

  if (fatalError || !collector) {
    return (
      <div className="login-gate">
        <div className="halo" style={{ width: 'min(90vw, 480px)', height: 'min(90vw, 480px)' }} />
        <div className="status-card">
          <div className="brand" style={{ justifyContent: 'center', marginBottom: 12 }}>
            <StarIcon className="brand-star" />
            <span>方言语料收集平台</span>
          </div>
          <h2 style={{ margin: '0 0 10px', fontSize: 23 }}>无法打开录制链接</h2>
          <p style={{ margin: 0, fontSize: 16.5, color: 'var(--text-dim)' }}>
            {fatalError || '录制链接无效或已停用，请联系管理员获取新的专属链接。'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Header
        identityBadge={REGION_MAP[collector.region].name}
        identityName={collector.name}
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={(id) => setActiveTab(id as 'studio' | 'history')}
      />

      {activeTab === 'studio' ? (
        <CollectorStudio
          collector={collector}
          corpus={corpus}
          userRecordings={recordings}
          focusedSentenceId={focusedSentenceId}
          onClearFocusedSentence={() => setFocusedSentenceId(null)}
          onSubmitRecording={handleSubmitRecording}
          onSkipSentence={handleSkipSentence}
          onGoHistory={() => setActiveTab('history')}
          onNotify={onNotify}
        />
      ) : (
        <CollectorHistory
          collector={collector}
          corpusCount={corpus.length}
          recordings={recordings}
          onReRecord={(sentenceId) => {
            setFocusedSentenceId(sentenceId);
            setActiveTab('studio');
          }}
          onContinueCollect={() => {
            setFocusedSentenceId(null);
            setActiveTab('studio');
          }}
        />
      )}
    </>
  );
};

// ======================================================
// Admin App (Region-Scoped Review & Link Management)
// ======================================================
const AdminApp: React.FC<{ onNotify: (msg: string) => void }> = ({ onNotify }) => {
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [admin, setAdmin] = useState<AdminAccount | null>(null);
  const [corpus, setCorpus] = useState<CorpusSentence[]>([]);
  const [collectors, setCollectors] = useState<CollectorProfile[]>([]);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [activeTab, setActiveTab] = useState<AdminTab>('review');
  const [liveConnected, setLiveConnected] = useState(false);

  const loadAdminBootstrap = useCallback(async (silent = false) => {
    try {
      const data = await api.getAdminBootstrap();
      setAdmin(data.admin);
      setCorpus(data.corpus);
      setCollectors(data.collectors);
      setRecordings(data.recordings);
      setAdmins(data.admins);
    } catch {
      if (!silent) {
        setAdmin(null);
      }
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    if (getAdminToken()) {
      void loadAdminBootstrap();
    } else {
      setCheckingAuth(false);
    }
  }, [loadAdminBootstrap]);

  useEffect(() => {
    document.body.classList.toggle('desk', Boolean(admin));
    return () => document.body.classList.remove('desk');
  }, [admin]);

  // Real-time SSE sync so mobile recordings appear immediately on desktop
  useEffect(() => {
    if (!admin) return;
    const unsubscribe = api.subscribeAdminEvents({
      onConnectionChange: setLiveConnected,
      onRecordingSubmitted: (rec) => {
        setRecordings((prev) => upsertRecording(prev, rec));
        if (rec.status !== 'skipped') {
          onNotify(`新录音同步：${rec.collectorName} 提交了 ${rec.sentenceId}`);
        }
      },
      onRecordingReviewed: (rec) => {
        setRecordings((prev) => upsertRecording(prev, rec));
      },
      onCollectorChanged: () => {
        void loadAdminBootstrap(true);
      },
      onAdminChanged: () => {
        void loadAdminBootstrap(true);
      },
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadAdminBootstrap(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [admin, loadAdminBootstrap, onNotify]);

  const pendingCount = useMemo(
    () => recordings.filter((r) => r.status === 'pending').length,
    [recordings]
  );

  const tabs = useMemo<NavTabItem[]>(
    () => [
      { id: 'review', label: '音频审核', badge: pendingCount },
      { id: 'members', label: '成员与链接' },
    ],
    [pendingCount]
  );

  const handleLoginSuccess = async (loggedAdmin: AdminAccount) => {
    setAdmin(loggedAdmin);
    setActiveTab('review');
    await loadAdminBootstrap();
    onNotify(`已登录：${loggedAdmin.name}（${formatRegionList(loggedAdmin.regions)}）`);
  };

  const handleLogout = async () => {
    await api.logoutAdmin();
    setAdmin(null);
    setCollectors([]);
    setRecordings([]);
    setAdmins([]);
    setLiveConnected(false);
    onNotify('已退出管理后台');
  };

  const handleCreateCollector = async (input: CreateCollectorInput) => {
    const created = await api.createCollector(input);
    setCollectors((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
    return created;
  };

  const handleUpdateCollector = async (input: UpdateCollectorInput) => {
    await api.updateCollector(input);
    await loadAdminBootstrap(true);
  };

  const handleDeleteCollector = async (id: string) => {
    await api.deleteCollector(id);
    setCollectors((prev) => prev.filter((c) => c.id !== id));
    setRecordings((prev) => prev.filter((r) => r.collectorId !== id));
  };

  const handleCreateAdmin = async (input: CreateAdminInput) => {
    const created = await api.createAdmin(input);
    setAdmins((prev) => [...prev, created]);
  };

  const handleUpdateAdmin = async (input: UpdateAdminInput) => {
    const updated = await api.updateAdmin(input);
    setAdmins((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    if (admin && updated.id === admin.id) {
      await loadAdminBootstrap(true);
    }
  };

  const handleDeleteAdmin = async (id: string) => {
    await api.deleteAdmin(id);
    setAdmins((prev) => prev.filter((a) => a.id !== id));
  };

  const handleSubmitDecision = async (params: {
    recordingId: string;
    action: 'approved' | 'rejected';
    reasons?: string[];
    note?: string;
  }) => {
    const updated = await api.submitReviewDecision(params);
    setRecordings((prev) => upsertRecording(prev, updated));
  };

  if (checkingAuth) {
    return (
      <div className="login-gate">
        <div className="status-card">
          <div className="brand" style={{ justifyContent: 'center', marginBottom: 10 }}>
            <StarIcon className="brand-star" />
            <span>方言语料收集平台</span>
          </div>
          <p style={{ margin: 0, color: 'var(--text-dim)' }}>正在验证登录状态…</p>
        </div>
      </div>
    );
  }

  if (!admin) {
    return <AdminLoginGate onSuccess={handleLoginSuccess} onNotify={onNotify} />;
  }

  return (
    <>
      <Header
        identityBadge="管理员"
        identityName={`${admin.name} · ${formatRegionList(admin.regions)}`}
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={(id) => setActiveTab(id as AdminTab)}
        liveConnected={liveConnected}
        onLogout={handleLogout}
      />

      <AdminPanel
        activeTab={activeTab}
        admin={admin}
        collectors={collectors}
        recordings={recordings}
        admins={admins}
        corpus={corpus}
        onCreateCollector={handleCreateCollector}
        onUpdateCollector={handleUpdateCollector}
        onDeleteCollector={handleDeleteCollector}
        onCreateAdmin={handleCreateAdmin}
        onUpdateAdmin={handleUpdateAdmin}
        onDeleteAdmin={handleDeleteAdmin}
        onSubmitDecision={handleSubmitDecision}
        onNotify={onNotify}
      />
    </>
  );
};

// ======================================================
// Root App Router
// ======================================================
export const App: React.FC = () => {
  const [toast, setToast] = useState<string | null>(null);
  const collectorToken = useMemo(() => extractCollectorTokenFromLocation(), []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  return (
    <div className="app-shell">
      {collectorToken ? (
        <CollectorApp token={collectorToken} onNotify={notify} />
      ) : (
        <AdminApp onNotify={notify} />
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
