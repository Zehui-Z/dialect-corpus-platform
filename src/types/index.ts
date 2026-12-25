export type RegionId = 'miluo' | 'changle' | 'huangbai';

export type AccountStatus = 'active' | 'disabled';

export type RecordingStatus = 'pending' | 'approved' | 'rejected' | 'skipped';

export interface RegionInfo {
  id: RegionId;
  name: string;
  code: string;
  description: string;
}

export const REGIONS: RegionInfo[] = [
  { id: 'miluo', name: '汨罗片', code: 'ML', description: '汨罗城关及周边方言片区' },
  { id: 'changle', name: '长乐片', code: 'CL', description: '长乐镇及周边方言片区' },
  { id: 'huangbai', name: '黄柏片', code: 'HB', description: '黄柏及周边方言片区' },
];

export const REGION_MAP: Record<RegionId, RegionInfo> = {
  miluo: REGIONS[0],
  changle: REGIONS[1],
  huangbai: REGIONS[2],
};

export const REJECT_REASONS = [
  '背景太吵 / 有杂音',
  '漏字、多字或读错字',
  '声音太小听不清',
  '不是家乡话',
  '发音含糊 / 停顿过长',
] as const;

export interface AdminAccount {
  id: string;
  phone: string;
  name: string;
  regions: RegionId[];
  status: AccountStatus;
  createdAt: string;
}

export interface CollectorProfile {
  id: string;
  token: string;
  name: string;
  region: RegionId;
  status: AccountStatus;
  createdBy?: string;
  createdAt: string;
}

export interface CorpusSentence {
  id: string;
  order: number;
  text: string;
  category: string;
  meaning?: string | null;
}

export interface RecordingItem {
  id: string;
  sentenceId: string;
  sentenceText: string;
  collectorId: string;
  collectorName: string;
  region: RegionId;
  status: RecordingStatus;
  version: number;
  durationSec: number;
  audioUrl?: string;
  storagePath: string;
  peaks: number[];
  isDemoSynthetic?: boolean;
  createdAt: string;
  updatedAt: string;
  rejectReasons?: string[];
  rejectNote?: string;
  reviewedBy?: string;
  reviewedAt?: string;
}

export interface AdminBootstrapData {
  admin: AdminAccount;
  corpusTotal: number;
  collectors: CollectorProfile[];
  recordings: RecordingItem[];
  admins: AdminAccount[];
}

export interface CollectorBootstrapData {
  collector: CollectorProfile;
  queue: CorpusSentence[];
  corpusTotal: number;
  recordings: RecordingItem[];
}

export interface CreateCollectorInput {
  name: string;
  region: RegionId;
}

export interface UpdateCollectorInput {
  id: string;
  name?: string;
  region?: RegionId;
  status?: AccountStatus;
}

export interface CreateAdminInput {
  phone: string;
  name: string;
  regions: RegionId[];
}

export interface UpdateAdminInput {
  id: string;
  phone?: string;
  name?: string;
  regions?: RegionId[];
  status?: AccountStatus;
}

export function formatRegionList(regions: RegionId[]): string {
  if (regions.length === REGIONS.length) return '全部片区';
  return regions.map((r) => REGION_MAP[r]?.name ?? r).join('、');
}

export function buildCollectorShareUrl(token: string): string {
  if (typeof window === 'undefined') return `/c/${token}`;
  return `${window.location.origin}/c/${encodeURIComponent(token)}`;
}
