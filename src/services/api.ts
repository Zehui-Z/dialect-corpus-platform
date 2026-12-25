import {
  AdminAccount,
  AdminBootstrapData,
  CollectorBootstrapData,
  CollectorProfile,
  CorpusSentence,
  CreateAdminInput,
  CreateCollectorInput,
  RecordingItem,
  UpdateAdminInput,
  UpdateCollectorInput,
} from '../types';
import { extractPeaksFromBlob, getAudioExtension } from '../utils/audio';

const ADMIN_TOKEN_KEY = 'miluo_dialect_admin_token_v2';

export function getAdminToken(): string | null {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAdminToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(ADMIN_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
    }
  } catch {
    // Ignore storage restriction
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  requireAuth = false
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (requireAuth) {
    const token = getAdminToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && requireAuth) {
      setAdminToken(null);
    }
    const fallbackMsg =
      res.status >= 500
        ? `后端服务未响应（${res.status}），请确认已重启 npm run dev 启动后端（端口 3001）`
        : `请求失败（${res.status}）`;
    throw new Error(data?.error || fallbackMsg);
  }
  return data as T;
}

export function resolveAudioUrl(recording: RecordingItem): string | undefined {
  if (!recording.audioUrl) return undefined;
  // Append version cache-buster so overwritten recordings always play fresh audio
  const sep = recording.audioUrl.includes('?') ? '&' : '?';
  return `${recording.audioUrl}${sep}v=${encodeURIComponent(recording.updatedAt)}`;
}

export const api = {
  // ===== Admin Auth =====
  async sendAdminSmsCode(phone: string): Promise<{ demoCode?: string }> {
    return requestJson('/api/auth/send-code', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
  },

  async loginAdmin(phone: string, code: string): Promise<{ token: string; admin: AdminAccount }> {
    const res = await requestJson<{ token: string; admin: AdminAccount }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, code }),
    });
    setAdminToken(res.token);
    return res;
  },

  async logoutAdmin(): Promise<void> {
    try {
      await requestJson('/api/auth/logout', { method: 'POST' }, true);
    } catch {
      // Ignore network errors on logout
    } finally {
      setAdminToken(null);
    }
  },

  // ===== Admin Workspace =====
  async getAdminBootstrap(): Promise<AdminBootstrapData> {
    return requestJson<AdminBootstrapData>('/api/admin/bootstrap', { method: 'GET' }, true);
  },

  async createCollector(input: CreateCollectorInput): Promise<CollectorProfile> {
    const res = await requestJson<{ collector: CollectorProfile }>(
      '/api/admin/collectors',
      { method: 'POST', body: JSON.stringify(input) },
      true
    );
    return res.collector;
  },

  async updateCollector(input: UpdateCollectorInput): Promise<CollectorProfile> {
    const { id, ...body } = input;
    const res = await requestJson<{ collector: CollectorProfile }>(
      `/api/admin/collectors/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      true
    );
    return res.collector;
  },

  async deleteCollector(id: string): Promise<void> {
    await requestJson(`/api/admin/collectors/${encodeURIComponent(id)}`, { method: 'DELETE' }, true);
  },

  async submitReviewDecision(params: {
    recordingId: string;
    action: 'approved' | 'rejected';
    reasons?: string[];
    note?: string;
  }): Promise<RecordingItem> {
    const res = await requestJson<{ recording: RecordingItem }>(
      `/api/admin/recordings/${encodeURIComponent(params.recordingId)}/review`,
      {
        method: 'POST',
        body: JSON.stringify({
          action: params.action,
          reasons: params.reasons ?? [],
          note: params.note ?? '',
        }),
      },
      true
    );
    return res.recording;
  },

  async createAdmin(input: CreateAdminInput): Promise<AdminAccount> {
    const res = await requestJson<{ admin: AdminAccount }>(
      '/api/admin/admins',
      { method: 'POST', body: JSON.stringify(input) },
      true
    );
    return res.admin;
  },

  async updateAdmin(input: UpdateAdminInput): Promise<AdminAccount> {
    const { id, ...body } = input;
    const res = await requestJson<{ admin: AdminAccount }>(
      `/api/admin/admins/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
      true
    );
    return res.admin;
  },

  async deleteAdmin(id: string): Promise<void> {
    await requestJson(`/api/admin/admins/${encodeURIComponent(id)}`, { method: 'DELETE' }, true);
  },

  // ===== Collector (Dedicated Share Link, No Login) =====
  async getCollectorBootstrap(token: string): Promise<CollectorBootstrapData> {
    return requestJson<CollectorBootstrapData>(
      `/api/collector/${encodeURIComponent(token)}/bootstrap`,
      { method: 'GET' }
    );
  },

  async getCollectorNextBatch(
    token: string,
    excludeIds: string[] = [],
    limit = 20
  ): Promise<CorpusSentence[]> {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (excludeIds.length > 0) {
      params.set('exclude', excludeIds.slice(-150).join(','));
    }
    const res = await requestJson<{ items: CorpusSentence[] }>(
      `/api/collector/${encodeURIComponent(token)}/next?${params.toString()}`,
      { method: 'GET' }
    );
    return res.items ?? [];
  },

  async getCollectorSentence(token: string, sentenceId: string): Promise<CorpusSentence> {
    const res = await requestJson<{ sentence: CorpusSentence }>(
      `/api/collector/${encodeURIComponent(token)}/sentences/${encodeURIComponent(sentenceId)}`,
      { method: 'GET' }
    );
    return res.sentence;
  },

  async uploadCollectorRecording(params: {
    token: string;
    sentenceId: string;
    blob: Blob;
    durationSec: number;
  }): Promise<RecordingItem> {
    const peaks = await extractPeaksFromBlob(params.blob);
    const ext = getAudioExtension(params.blob.type);
    const form = new FormData();
    form.append('audio', params.blob, `${params.sentenceId}.${ext}`);
    form.append('sentenceId', params.sentenceId);
    form.append('durationSec', String(Number(params.durationSec.toFixed(1))));
    form.append('peaks', JSON.stringify(peaks));

    const res = await requestJson<{ recording: RecordingItem }>(
      `/api/collector/${encodeURIComponent(params.token)}/recordings`,
      { method: 'POST', body: form }
    );
    return res.recording;
  },

  async skipCollectorSentence(token: string, sentenceId: string): Promise<RecordingItem> {
    const res = await requestJson<{ recording: RecordingItem }>(
      `/api/collector/${encodeURIComponent(token)}/skip`,
      { method: 'POST', body: JSON.stringify({ sentenceId }) }
    );
    return res.recording;
  },

  // ===== Real-Time SSE Subscriptions =====
  subscribeAdminEvents(handlers: {
    onConnectionChange?: (connected: boolean) => void;
    onRecordingSubmitted?: (recording: RecordingItem) => void;
    onRecordingReviewed?: (recording: RecordingItem) => void;
    onCollectorChanged?: () => void;
    onAdminChanged?: () => void;
  }): () => void {
    const token = getAdminToken();
    if (!token) return () => {};
    const es = new EventSource(`/api/admin/events?token=${encodeURIComponent(token)}`);

    es.addEventListener('connected', () => handlers.onConnectionChange?.(true));
    es.onopen = () => handlers.onConnectionChange?.(true);
    es.onerror = () => handlers.onConnectionChange?.(false);

    es.addEventListener('recording_submitted', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data?.recording) handlers.onRecordingSubmitted?.(data.recording);
      } catch {
        // ignore parse error
      }
    });

    es.addEventListener('recording_reviewed', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data?.recording) handlers.onRecordingReviewed?.(data.recording);
      } catch {
        // ignore parse error
      }
    });

    es.addEventListener('collector_changed', () => handlers.onCollectorChanged?.());
    es.addEventListener('admin_changed', () => handlers.onAdminChanged?.());

    return () => {
      handlers.onConnectionChange?.(false);
      es.close();
    };
  },

  subscribeCollectorEvents(
    token: string,
    handlers: {
      onRecordingReviewed?: (recording: RecordingItem) => void;
      onCollectorUpdated?: (collector: CollectorProfile) => void;
      onCollectorDisabled?: () => void;
    }
  ): () => void {
    const es = new EventSource(`/api/collector/${encodeURIComponent(token)}/events`);

    es.addEventListener('recording_reviewed', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data?.recording) handlers.onRecordingReviewed?.(data.recording);
      } catch {
        // ignore
      }
    });

    es.addEventListener('collector_updated', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data?.collector) handlers.onCollectorUpdated?.(data.collector);
      } catch {
        // ignore
      }
    });

    es.addEventListener('collector_disabled', () => handlers.onCollectorDisabled?.());

    return () => es.close();
  },
};
