import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import GoalGridButtons from '../components/GoalGridButtons.jsx';
import { createPanelSocket } from '../lib/socket.js';

const STORAGE_KEY = 'kick_penalty_panel_secret';

export default function PanelPage() {
  const [secretInput, setSecretInput] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [activeSecret, setActiveSecret] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [remember, setRemember] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [authError, setAuthError] = useState('');
  const [state, setState] = useState(null);
  const [channelUrl, setChannelUrl] = useState('https://kick.com/pristagna');
  const [simUser, setSimUser] = useState('TestIzleyici');

  const socketRef = useRef(null);

  useEffect(() => {
    if (!activeSecret) return;
    const socket = createPanelSocket(activeSecret);
    socketRef.current = socket;

    socket.on('panel:authenticated', () => {
      setAuthenticated(true);
      setAuthError('');
    });
    socket.on('panel:auth_error', ({ message }) => {
      setAuthenticated(false);
      setAuthError(message || 'Hatalı panel şifresi.');
      setActiveSecret('');
    });
    socket.on('panel:state', ({ state: next }) => {
      if (next) setState(next);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [activeSecret]);

  const emit = useCallback((ev, payload = {}) => {
    socketRef.current?.emit(ev, payload);
  }, []);

  if (!authenticated) {
    return (
      <div className="panel-page">
        <div className="panel-auth-wrap">
          <form
            className="panel-auth-card"
            onSubmit={(e) => {
              e.preventDefault();
              const s = secretInput.trim();
              if (!s) return;
              if (remember) localStorage.setItem(STORAGE_KEY, s);
              setActiveSecret(s);
            }}
          >
            <h1 style={{ margin: '0 0 8px', fontFamily: 'var(--font-display)', fontSize: 30 }}>
              Mobil / 2. Ekran Paneli
            </h1>
            <p className="sb-hint" style={{ marginBottom: 16 }}>
              Oyunu doğrudan ana ekrandan (<Link to="/" style={{ color: 'var(--lime)' }}>/</Link>)
              yönetebilir veya buradan şifreyle uzaktan kontrol edebilirsiniz.
            </p>
            {authError && <div className="sb-error" style={{ marginBottom: 12 }}>{authError}</div>}
            <input
              type="password"
              className="sb-input"
              placeholder="PANEL_SECRET şifresi"
              value={secretInput}
              onChange={(e) => setSecretInput(e.target.value)}
              style={{ marginBottom: 12 }}
            />
            <label className="sb-check-row" style={{ marginBottom: 16 }}>
              <span className="sb-hint">Şifreyi hatırla</span>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            </label>
            <button type="submit" className="sb-btn-lime">
              Giriş Yap
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="panel-page">
      <div className="panel-container">
        <div className="panel-card" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
          <strong style={{ fontFamily: 'var(--font-display)', fontSize: 24 }}>
            KALECİ UZAKTAN KONTROL ({state?.phase || 'IDLE'})
          </strong>
          <div style={{ display: 'flex', gap: 8 }}>
            <Link to="/" className="fos-pill-btn">Ana Ekran (/)</Link>
            <button type="button" className="fos-pill-btn" onClick={() => emit('game:start', { channelUrl })}>
              Başlat
            </button>
            <button type="button" className="fos-pill-btn" onClick={() => emit('game:skip_join')}>
              Hemen Başla
            </button>
          </div>
        </div>

        <div className="panel-card">
          <div className="sb-label">Kick Kanal Linki</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="sb-input"
              value={channelUrl}
              onChange={(e) => setChannelUrl(e.target.value)}
            />
            <button
              type="button"
              className="sb-btn-lime"
              style={{ width: 'auto', padding: '0 18px' }}
              onClick={() => emit('game:connect_kick', { channelUrl })}
            >
              Bağlan
            </button>
          </div>
        </div>

        <div className="panel-card">
          <div className="sb-label">Canlı Kaleci Dalışı (1–6)</div>
          <GoalGridButtons
            selectedZone={state?.keeperDiveZone}
            onSelect={(zone) => emit('game:dive', { zone })}
          />
        </div>

        <div className="panel-card">
          <div className="sb-label">Test Simülasyonu</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="sb-input"
              value={simUser}
              onChange={(e) => setSimUser(e.target.value)}
            />
            <button
              type="button"
              className="sb-btn-secondary"
              style={{ width: 'auto' }}
              onClick={() => emit('game:simulate_chat', { username: simUser, content: 'join' })}
            >
              Sahte join
            </button>
          </div>
        </div>

        <div className="panel-card">
          <div className="sb-label">Canlı Chat Logu (Son 25)</div>
          <div className="chat-log-box">
            {(state?.chatLog || []).slice().reverse().map((m) => (
              <div key={m.id}>
                <strong>{m.username}:</strong> {m.content}{' '}
                {m.note && <span style={{ color: 'var(--lime)' }}>({m.note})</span>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
