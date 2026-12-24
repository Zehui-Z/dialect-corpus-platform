import React from 'react';
import { StarIcon } from './Icons';

export interface NavTabItem {
  id: string;
  label: string;
  badge?: number;
}

interface HeaderProps {
  identityBadge: string;
  identityName?: string;
  tabs: NavTabItem[];
  activeTab: string;
  onTabChange: (id: string) => void;
  liveConnected?: boolean;
  onLogout?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  identityBadge,
  identityName,
  tabs,
  activeTab,
  onTabChange,
  liveConnected,
  onLogout,
}) => {
  return (
    <header className="top-header">
      <div className="brand">
        <StarIcon className="brand-star" />
        <span>方言语料收集平台</span>
        <span className="brand-sub">湖南汨罗</span>
      </div>

      <nav className="nav-pills" aria-label="主导航">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`nav-pill${activeTab === tab.id ? ' active' : ''}`}
            onClick={() => onTabChange(tab.id)}
          >
            <span>{tab.label}</span>
            {tab.badge !== undefined && tab.badge > 0 && (
              <span className="nav-badge">{tab.badge}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="header-actions">
        {liveConnected !== undefined && (
          <span
            className={`live-pill${liveConnected ? ' online' : ''}`}
            title={liveConnected ? '已连接实时同步，录制端上传后自动更新' : '正在重新连接实时同步…'}
          >
            <span className="live-dot" />
            <span className="live-text">{liveConnected ? '实时同步' : '重连中'}</span>
          </span>
        )}

        <div className="user-chip static" title={identityName || identityBadge}>
          <span className="user-chip-role">{identityBadge}</span>
          {identityName && <span className="user-chip-meta">{identityName}</span>}
        </div>

        {onLogout && (
          <button type="button" className="btn btn-outline btn-sm" onClick={onLogout}>
            退出
          </button>
        )}
      </div>
    </header>
  );
};
