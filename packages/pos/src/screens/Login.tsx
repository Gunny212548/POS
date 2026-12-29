import { useState } from 'react';
import { login, reconnectNow, rememberedUsername, type HubState } from '../hub.ts';

export function Login({ hub }: { hub: HubState }) {
  const remembered = rememberedUsername();
  const [username, setUsername] = useState(remembered);
  const [password, setPassword] = useState('');
  const canSubmit = !hub.loggingIn && username.trim() !== '' && password !== '';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    void login(username, password);
    setPassword('');
  };

  const connLabel =
    hub.conn === 'connecting' ? 'กำลังเชื่อมต่อ Hub…' : hub.conn === 'offline' ? 'ขาดการเชื่อมต่อกับ Hub' : 'พร้อมเชื่อมต่อหน้าร้าน';

  const logoSrc = hub.storeInfo?.store_logo || '/logo.png';
  const title = hub.storeInfo?.store_name || 'Fair Fae POS';

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <img className="login-logo" src={logoSrc} alt={title} />
          <h1>{title}</h1>
          <div className={`conn-pill ${hub.conn}`}>
            <span className={`dot ${hub.conn === 'unauthenticated' ? 'ready' : hub.conn}`} />
            <span>{connLabel}</span>
            {hub.conn === 'offline' && (
              <button type="button" className="text-btn" onClick={reconnectNow}>
                เชื่อมต่อใหม่
              </button>
            )}
          </div>
        </div>

        <form className="login-form" onSubmit={submit}>
          <label className="field">
            <span>ชื่อผู้ใช้</span>
            <input
              type="text"
              placeholder="เช่น owner, cashier, employee"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus={remembered === ''}
            />
          </label>
          <label className="field">
            <span>รหัสผ่าน</span>
            <input
              type="password"
              placeholder="กรอกรหัสผ่าน"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus={remembered !== ''}
            />
          </label>
          {hub.loginError && (
            <div className="alert-error" role="alert">
              {hub.loginError}
            </div>
          )}
          <button type="submit" className="btn-checkout login-btn" disabled={!canSubmit}>
            {hub.loggingIn ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ'}
          </button>
        </form>
      </div>
    </div>
  );
}
