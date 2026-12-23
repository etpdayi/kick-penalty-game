import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import GoalGridButtons, { GOAL_ZONES } from '../components/GoalGridButtons.jsx';
import { createPanelSocket } from '../lib/socket.js';

const STORAGE_KEY = 'kick_penalty_panel_secret';

const PHASE_TR = {
  PICKING: 'KALECİ SEÇİMİ',
  WAITING_JOIN: 'KATILIM AÇIK',
  JOIN_POOL: '5 SN HAVUZ',
  SHOOTER_TURN: 'ŞUT SÜRESİ',
  RESOLVING: 'SONUÇLANIYOR',
};

function getZoneLabel(zone) {
  const found = GOAL_ZONES.find((z) => z.id === zone);
  return found ? `${found.id} - ${found.label}` : '-';
}

export default function PanelPage() {
  const [secretInput, setSecretInput] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [rememberSecret, setRememberSecret] = useState(() => {
    try {
      return Boolean(localStorage.getItem(STORAGE_KEY));
    } catch {
      return false;
    }
  });

  const [activeSecret, setActiveSecret] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const [authenticated, setAuthenticated] = useState(false);
  const [connected, setConnected] = useState(false);
  const [authError, setAuthError] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [panelState, setPanelState] = useState(null);

  // Gizlilik koruması: varsayılan olarak seçilen köşe sayısı gizlidir
  const [revealChoice, setRevealChoice] = useState(false);

  // Simülasyon alanı
  const [simUsername, setSimUsername] = useState('TestIzleyici');

  // Kick kanal linki bağlantısı
  const [channelInput, setChannelInput] = useState('https://kick.com/pristagna');
  const [channelBusy, setChannelBusy] = useState(false);

  const socketRef = useRef(null);

  useEffect(() => {
    if (!activeSecret) {
      setAuthenticated(false);
      setConnected(false);
      setPanelState(null);
      return;
    }

    const socket = createPanelSocket(activeSecret);
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('panel:authenticated', () => {
      setAuthenticated(true);
      setAuthError('');
    });

    socket.on('panel:auth_error', ({ message }) => {
      setAuthenticated(false);
      setAuthError(message || 'Panel yetkilendirmesi başarısız.');
      setActiveSecret('');
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // yoksay
      }
    });

    socket.on('panel:state', ({ state }) => {
      if (!state) return;
      setPanelState(state);
      // Yeni turda köşe gizlilik durumunu tekrar gizliye çek
      if (state.phase === 'PICKING') {
        setRevealChoice(false);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [activeSecret]);

  const emitAction = useCallback((eventName, payload = {}) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      setStatusNote('Sunucu bağlantısı yok.');
      return;
    }
    socket.emit(eventName, payload, (res) => {
      if (res && !res.ok && res.error) {
        setStatusNote(res.error);
      } else {
        setStatusNote('');
      }
    });
  }, []);

  const handlePickCorner = useCallback(
    (zone) => {
      setRevealChoice(false);
      emitAction('panel:pick_corner', { zone });
    },
    [emitAction]
  );

  const handleNextRound = useCallback(() => {
    emitAction('panel:next_round');
  }, [emitAction]);

  const handleFinishTimer = useCallback(() => {
    emitAction('panel:finish_timer');
  }, [emitAction]);

  const handleResetScores = useCallback(() => {
    if (window.confirm('Tüm skorlar ve en iyi şutörler tablosu sıfırlansın mı?')) {
      emitAction('panel:reset_scores');
    }
  }, [emitAction]);

  const handleExportScores = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) return;
    socket.emit('panel:export_scores', {}, (res) => {
      if (!res?.ok || !res.data) return;
      const blob = new Blob([JSON.stringify(res.data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kick-penalti-skorlar-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }, []);

  const handleSettingChange = useCallback(
    (patch) => {
      emitAction('panel:update_settings', patch);
    },
    [emitAction]
  );

  const handleSimJoin = useCallback(() => {
    emitAction('panel:simulate_chat', {
      username: simUsername.trim() || 'TestIzleyici',
      content: 'join',
    });
  }, [emitAction, simUsername]);

  const handleSimShot = useCallback(
    (zone) => {
      const shooterName =
        panelState?.currentShooter || simUsername.trim() || 'TestIzleyici';
      emitAction('panel:simulate_chat', {
        username: shooterName,
        content: String(zone),
      });
    },
    [emitAction, panelState?.currentShooter, simUsername]
  );

  const handleConnectKickChannel = useCallback(
    (e) => {
      if (e) e.preventDefault();
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        setStatusNote('Sunucu bağlantısı yok.');
        return;
      }
      setChannelBusy(true);
      setStatusNote('');
      socket.emit('panel:connect_kick_channel', { channelUrl: channelInput }, (res) => {
        setChannelBusy(false);
        if (res && !res.ok && res.error) {
          setStatusNote(res.error);
        }
      });
    },
    [channelInput]
  );

  const handleDisconnectKickChannel = useCallback(() => {
    emitAction('panel:disconnect_kick_channel');
  }, [emitAction]);

  // Klavye kısayolları: 1-6 köşe seçimi, Enter yeni penaltı
  useEffect(() => {
    if (!authenticated) return;

    const onKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key >= '1' && e.key <= '6') {
        const phase = panelState?.phase;
        if (phase === 'PICKING' || phase === 'WAITING_JOIN') {
          e.preventDefault();
          handlePickCorner(Number(e.key));
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleNextRound();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authenticated, panelState?.phase, handlePickCorner, handleNextRound]);

  const handleLoginSubmit = (e) => {
    e.preventDefault();
    const trimmed = secretInput.trim();
    if (!trimmed) {
      setAuthError('Lütfen PANEL_SECRET şifresini girin.');
      return;
    }
    setAuthError('');
    try {
      if (rememberSecret) {
        localStorage.setItem(STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // yoksay
    }
    setActiveSecret(trimmed);
  };

  const handleLogout = () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // yoksay
    }
    setActiveSecret('');
    setSecretInput('');
    setAuthenticated(false);
    setPanelState(null);
  };

  if (!authenticated) {
    return (
      <div className="panel-page">
        <div className="panel-auth-wrap">
          <form className="panel-auth-card" onSubmit={handleLoginSubmit}>
            <h1 className="panel-auth-title">Kaleci Kontrol Paneli</h1>
            <p className="panel-auth-sub">
              Bu ekran yalnızca yayıncıya özeldir. Devam etmek için sunucuda tanımlı{' '}
              <strong>PANEL_SECRET</strong> şifresini girin.
            </p>

            {authError && (
              <div className="alert-box" style={{ marginBottom: 14 }}>
                {authError}
              </div>
            )}

            <div className="field-group" style={{ marginBottom: 14 }}>
              <label className="field-label" htmlFor="panel-secret-input">
                Panel Şifresi (PANEL_SECRET)
              </label>
              <input
                id="panel-secret-input"
                type="password"
                className="text-input"
                placeholder="Şifreyi girin..."
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
                autoFocus
              />
            </div>

            <label className="checkbox-row" style={{ marginBottom: 18 }}>
              <input
                type="checkbox"
                checked={rememberSecret}
                onChange={(e) => setRememberSecret(e.target.checked)}
              />
              <span>Bu tarayıcıda şifreyi hatırla (localStorage)</span>
            </label>

            <div className="btn-row">
              <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>
                Panele Giriş Yap
              </button>
              <Link to="/" className="btn">
                Yayın Ekranı
              </Link>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const phase = panelState?.phase || 'PICKING';
  const score = panelState?.score || {
    keeperSaves: 0,
    chatGoals: 0,
    streak: 0,
    bestKeeperStreak: 0,
    bestChatStreak: 0,
  };
  const settings = panelState?.settings || {
    joinMode: 'first',
    shotDurationSec: 10,
    cooldownRounds: 1,
    timeoutZone: 5,
    saveRule: 'exact',
    autoNextRound: true,
  };
  const chatLog = panelState?.chatLog || [];
  const canPickCorner = phase === 'PICKING' || phase === 'WAITING_JOIN';
  const hasActiveTimer = phase === 'SHOOTER_TURN' || phase === 'JOIN_POOL';

  return (
    <div className="panel-page">
      <div className="panel-container">
        {/* ÜST BAŞLIK */}
        <header className="panel-header">
          <div className="panel-header-left">
            <span className={`live-dot ${connected ? 'connected' : ''}`} />
            <h1 className="panel-title">Kaleci Kontrol Paneli</h1>
            <span className="panel-phase-badge">{PHASE_TR[phase] || phase}</span>
          </div>

          <div className="panel-header-actions">
            <Link to="/" target="_blank" rel="noreferrer" className="btn">
              Yayın Ekranı (/)
            </Link>
            <Link to="/display?transparent=1" target="_blank" rel="noreferrer" className="btn">
              OBS Şeffaf Mod
            </Link>
            <button type="button" className="btn btn-danger" onClick={handleLogout}>
              Çıkış
            </button>
          </div>
        </header>

        {statusNote && <div className="alert-box">{statusNote}</div>}

        {/* KİCK KANAL LİNKİ İLE CANLI CHAT BAĞLANTISI */}
        <section className="panel-card">
          <div className="panel-card-header">
            <h2 className="panel-card-title">Kick Canlı Chat Bağlantısı</h2>
            <span style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                className={`live-dot ${panelState?.kickChat?.connected ? 'connected' : ''}`}
              />
              {panelState?.kickChat?.connected
                ? `Bağlı: ${panelState.kickChat.channelName} (Chat okunuyor)`
                : panelState?.kickChat?.connecting
                  ? `Bağlanıyor: ${panelState.kickChat.channelSlug}...`
                  : 'Bağlı değil'}
            </span>
          </div>

          <form onSubmit={handleConnectKickChannel} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              className="text-input"
              style={{ flex: 1, minWidth: 240 }}
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
              placeholder="Kick kanal linki yapıştırın (ör. https://kick.com/pristagna)"
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={channelBusy}
            >
              {channelBusy ? 'Bağlanıyor...' : 'Kanala Bağlan'}
            </button>
            {panelState?.kickChat?.connected && (
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleDisconnectKickChannel}
              >
                Bağlantıyı Kes
              </button>
            )}
          </form>

          {panelState?.kickChat?.error && (
            <div className="alert-box">{panelState.kickChat.error}</div>
          )}
        </section>

        {/* SKOR ÖZETİ */}
        <section className="panel-score-strip">
          <div className="metric-box">
            <div className="metric-label">Kaleci Kurtarış</div>
            <div className="metric-val tabular">{score.keeperSaves}</div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Chat Gol</div>
            <div className="metric-val tabular">{score.chatGoals}</div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Aktif Şutör</div>
            <div className="metric-val" style={{ fontSize: 20 }}>
              {panelState?.currentShooter || '—'}
            </div>
          </div>
          <div className="metric-box">
            <div className="metric-label">Tur</div>
            <div className="metric-val tabular">#{panelState?.roundNumber || 1}</div>
          </div>
        </section>

        {/* ANA 2 SÜTUNLU KONTROL ALANI */}
        <div className="panel-grid">
          {/* SOL: GİZLİ KALECİ SEÇİMİ + TUR KONTROLÜ + SİMÜLATÖR */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section className="panel-card">
              <div className="panel-card-header">
                <h2 className="panel-card-title">Gizli Kaleci Köşesi (1–6)</h2>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Klavye: 1–6 seç • Enter yeni tur
                </span>
              </div>

              {panelState?.keeperLocked ? (
                <div className="locked-shield">
                  <div>
                    <div className="locked-shield-title">SEÇİM KİLİTLENDİ</div>
                    <div className="locked-shield-sub">
                      {revealChoice
                        ? `Seçili köşe: ${getZoneLabel(panelState.keeperChoice)}`
                        : 'Ekran yansımasına karşı sayı gizlendi. Yayın ekranı sonucu göremez.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setRevealChoice((v) => !v)}
                  >
                    {revealChoice ? 'Gizle' : 'Göster / Gizle'}
                  </button>
                </div>
              ) : (
                <div className="info-box">
                  Yeni tur için atlayacağın köşeyi seç. Seçim kilitlendiğinde chat katılımı
                  açılır.
                </div>
              )}

              <GoalGridButtons
                onSelect={handlePickCorner}
                disabled={!canPickCorner}
                selectedZone={panelState?.keeperChoice}
                hideSelection={!revealChoice}
              />

              <div className="btn-row">
                <button type="button" className="btn btn-primary" onClick={handleNextRound}>
                  Yeni Penaltı (Enter)
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!hasActiveTimer}
                  onClick={handleFinishTimer}
                >
                  Süreyi Bitir
                </button>
                <button type="button" className="btn" onClick={handleExportScores}>
                  Skorları İndir (JSON)
                </button>
                <button type="button" className="btn btn-danger" onClick={handleResetScores}>
                  Skoru Sıfırla
                </button>
              </div>
            </section>

            {/* TEST / SİMÜLASYON MODU */}
            <section className="panel-card">
              <div className="panel-card-header">
                <h2 className="panel-card-title">Test / Simülasyon Modu</h2>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Webhook olmadan tüm akışı dene
                </span>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  className="text-input"
                  value={simUsername}
                  onChange={(e) => setSimUsername(e.target.value)}
                  placeholder="Sahte kullanıcı adı..."
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flexShrink: 0 }}
                  onClick={handleSimJoin}
                >
                  Sahte join
                </button>
              </div>

              <div className="field-group">
                <span className="field-label">
                  <span>Sahte Şut Gönder (1–6)</span>
                  <span style={{ opacity: 0.75 }}>
                    Hedef: {panelState?.currentShooter || simUsername || 'TestIzleyici'}
                  </span>
                </span>
                <GoalGridButtons onSelect={handleSimShot} compact />
              </div>
            </section>
          </div>

          {/* SAĞ: OYUN AYARLARI + SON 25 MESAJ CHAT LOGU */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section className="panel-card">
              <div className="panel-card-header">
                <h2 className="panel-card-title">Oyun Ayarları</h2>
              </div>

              <div className="settings-grid">
                <div className="field-group">
                  <label className="field-label" htmlFor="set-join-mode">
                    Katılım Modu
                  </label>
                  <select
                    id="set-join-mode"
                    className="select-input"
                    value={settings.joinMode}
                    onChange={(e) => handleSettingChange({ joinMode: e.target.value })}
                  >
                    <option value="first">İlk yazan (Anında)</option>
                    <option value="pool">5 sn rastgele havuz (JOIN_POOL)</option>
                  </select>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="set-save-rule">
                    Kurtarış Kuralı
                  </label>
                  <select
                    id="set-save-rule"
                    className="select-input"
                    value={settings.saveRule}
                    onChange={(e) => handleSettingChange({ saveRule: e.target.value })}
                  >
                    <option value="exact">Tam eşleşme (Varsayılan)</option>
                    <option value="column_parry">Aynı sütun %50 çelme</option>
                  </select>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="set-shot-sec">
                    <span>Şut Süresi (Kick gecikmesi)</span>
                    <strong className="tabular">{settings.shotDurationSec} sn</strong>
                  </label>
                  <input
                    id="set-shot-sec"
                    type="range"
                    min={5}
                    max={30}
                    value={settings.shotDurationSec}
                    onChange={(e) =>
                      handleSettingChange({ shotDurationSec: Number(e.target.value) })
                    }
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="set-cooldown">
                    <span>Oyuncu Cooldown</span>
                    <strong className="tabular">{settings.cooldownRounds} tur</strong>
                  </label>
                  <input
                    id="set-cooldown"
                    type="range"
                    min={0}
                    max={10}
                    value={settings.cooldownRounds}
                    onChange={(e) =>
                      handleSettingChange({ cooldownRounds: Number(e.target.value) })
                    }
                  />
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="set-timeout-zone">
                    Süre Dolunca Otomatik Şut
                  </label>
                  <select
                    id="set-timeout-zone"
                    className="select-input"
                    value={settings.timeoutZone}
                    onChange={(e) =>
                      handleSettingChange({ timeoutZone: Number(e.target.value) })
                    }
                  >
                    <option value={5}>5 - Alt Orta (Varsayılan)</option>
                    <option value={2}>2 - Üst Orta</option>
                  </select>
                </div>

                <div className="field-group" style={{ justifyContent: 'center' }}>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.autoNextRound)}
                      onChange={(e) =>
                        handleSettingChange({ autoNextRound: e.target.checked })
                      }
                    />
                    <span>Sonuçtan 4.5 sn sonra otomatik yeni tur</span>
                  </label>
                </div>
              </div>
            </section>

            {/* MİNİ CHAT LOG (SON 25 MESAJ) */}
            <section className="panel-card">
              <div className="panel-card-header">
                <h2 className="panel-card-title">Canlı Chat Logu (Son 25)</h2>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Son webhook:{' '}
                  {panelState?.lastWebhookAt
                    ? new Date(panelState.lastWebhookAt).toLocaleTimeString('tr-TR')
                    : 'Henüz yok'}
                </span>
              </div>

              <div className="chat-log-box">
                {chatLog.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Henüz chat mesajı gelmedi. Kick webhook bağlayabilir veya soldaki simülatörle
                    test edebilirsin.
                  </div>
                ) : (
                  [...chatLog].reverse().map((item) => (
                    <div key={item.id} className="chat-log-row">
                      <span
                        className={`chat-tag ${
                          item.source === 'sim'
                            ? 'sim'
                            : item.status === 'accepted'
                              ? 'accepted'
                              : item.status === 'cooldown'
                                ? 'cooldown'
                                : ''
                        }`}
                      >
                        {item.source === 'sim' ? 'TEST' : 'KICK'}
                      </span>
                      <span className="chat-user">{item.username}:</span>
                      <span className="chat-msg">{item.content}</span>
                      {item.note && <span className="chat-note">{item.note}</span>}
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
