import React, { useEffect, useState } from 'react';
import { AdminAccount } from '../../types';
import { api } from '../../services/api';
import { StarIcon } from '../../components/Icons';

interface AdminLoginGateProps {
  onSuccess: (admin: AdminAccount) => void;
  onNotify: (msg: string) => void;
}

export const AdminLoginGate: React.FC<AdminLoginGateProps> = ({ onSuccess, onNotify }) => {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setInterval(() => {
      setCountdown((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const handleSendCode = async () => {
    setError(null);
    try {
      const res = await api.sendAdminSmsCode(phone);
      setCountdown(60);
      onNotify(
        res.demoCode ? `验证码已发送（演示验证码：${res.demoCode}）` : '验证码已发送，请注意查收'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送验证码失败');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.loginAdmin(phone, code);
      onSuccess(res.admin);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-gate">
      <div className="halo" style={{ width: 'min(90vw, 540px)', height: 'min(90vw, 540px)' }} />
      <div className="login-card">
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div className="brand" style={{ justifyContent: 'center', fontSize: 25 }}>
            <StarIcon className="brand-star" />
            <span>方言语料收集平台</span>
          </div>
          <p style={{ margin: '10px 0 0', fontSize: 16.5, color: 'var(--text-dim)' }}>
            管理员登录 · 湖南汨罗（汨罗片 / 长乐片 / 黄柏片）
          </p>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="admin-phone">
              管理员手机号
            </label>
            <div className="input-row">
              <span className="phone-prefix">+86</span>
              <input
                id="admin-phone"
                type="tel"
                className="input"
                inputMode="numeric"
                autoComplete="tel"
                maxLength={11}
                placeholder="输入管理员 11 位手机号"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value.replace(/\D/g, ''));
                  setError(null);
                }}
              />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="admin-code">
              短信验证码
            </label>
            <div className="input-row">
              <input
                id="admin-code"
                type="text"
                className="input"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="6 位数字验证码"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, ''));
                  setError(null);
                }}
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm sms-btn"
                disabled={countdown > 0}
                onClick={handleSendCode}
              >
                {countdown > 0 ? `${countdown}s 后重试` : '获取验证码'}
              </button>
            </div>
          </div>

          {error && <div className="form-error">{error}</div>}

          <button
            type="submit"
            className="btn btn-dark"
            style={{ width: '100%', padding: '12px 18px', marginTop: 4 }}
            disabled={loading}
          >
            {loading ? '登录中…' : '登录管理后台'}
          </button>

          <p className="form-hint" style={{ textAlign: 'center', marginTop: 12 }}>
            录制人无需登录，直接打开管理员分享的专属录制链接即可开始录制
          </p>

          <div className="demo-accounts-box">
            <div className="demo-accounts-title">初始管理员测试账号（验证码 123456）：</div>
            <div className="demo-chips">
              <button
                type="button"
                className="demo-chip"
                onClick={() => {
                  setPhone('13700137001');
                  setCode('123456');
                  setError(null);
                }}
              >
                张管理员（全部片区 · 13700137001）
              </button>
              <button
                type="button"
                className="demo-chip"
                onClick={() => {
                  setPhone('13900139001');
                  setCode('123456');
                  setError(null);
                }}
              >
                刘芳（汨罗/长乐片 · 13900139001）
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
