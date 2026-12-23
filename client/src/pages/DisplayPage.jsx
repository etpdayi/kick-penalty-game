import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import StadiumCanvas from '../components/StadiumCanvas.jsx';
import { createDisplaySocket } from '../lib/socket.js';
import { soundEngine } from '../lib/soundEngine.js';

export default function DisplayPage() {
  const [searchParams] = useSearchParams();
  const transparent = searchParams.get('transparent') === '1';

  const [connected, setConnected] = useState(false);
  const [gameState, setGameState] = useState(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(!transparent);
  const [remainingMs, setRemainingMs] = useState(null);

  const [channelInput, setChannelInput] = useState('https://kick.com/pristagna');
  const [actionError, setActionError] = useState('');
  const [connectingChannel, setConnectingChannel] = useState(false);
  const [localDiveZone, setLocalDiveZone] = useState(5);

  const socketRef = useRef(null);
  const serverOffsetRef = useRef(0);
  const prevPhaseRef = useRef(null);
  const lastTickSecRef = useRef(null);
  const heldKeysRef = useRef({ left: false, right: false, up: false });

  useEffect(() => {
    if (transparent) {
      document.body.classList.add('transparent-mode');
      setSidebarOpen(false);
    } else {
      document.body.classList.remove('transparent-mode');
    }
    return () => document.body.classList.remove('transparent-mode');
  }, [transparent]);

  useEffect(() => {
    const socket = createDisplaySocket();
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    socket.on('display:state', ({ state }) => {
      if (!state) return;

      if (typeof state.serverNow === 'number') {
        serverOffsetRef.current = state.serverNow - Date.now();
      }

      const prevPhase = prevPhaseRef.current;
      if (prevPhase !== 'SHOOTER_TURN' && state.phase === 'SHOOTER_TURN') {
        soundEngine.playWhistle();
        setLocalDiveZone(5);
      }

      if (state.phase === 'IDLE' || state.phase === 'JOIN_QUEUE') {
        setLocalDiveZone(5);
      }

      prevPhaseRef.current = state.phase;
      setGameState(state);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  // Geri sayım sayacı & son 3 saniye tık sesi
  useEffect(() => {
    const phase = gameState?.phase;
    const deadline = gameState?.deadline;

    if ((phase !== 'JOIN_QUEUE' && phase !== 'SHOOTER_TURN') || !deadline) {
      setRemainingMs(null);
      lastTickSecRef.current = null;
      return;
    }

    const tick = () => {
      const serverNow = Date.now() + serverOffsetRef.current;
      const left = Math.max(0, deadline - serverNow);
      setRemainingMs(left);

      if (phase === 'SHOOTER_TURN') {
        const sec = Math.ceil(left / 1000);
        if (sec >= 1 && sec <= 3 && sec !== lastTickSecRef.current) {
          lastTickSecRef.current = sec;
          soundEngine.playTick();
        }
      }
    };

    tick();
    const id = setInterval(tick, 75);
    return () => clearInterval(id);
  }, [gameState?.phase, gameState?.deadline]);

  const emitAction = useCallback((event, payload = {}, cb) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      setActionError('Sunucu bağlantısı bekleniyor...');
      return;
    }
    socket.emit(event, payload, (res) => {
      if (res && !res.ok && res.error) {
        setActionError(res.error);
      } else {
        setActionError('');
      }
      if (typeof cb === 'function') cb(res);
    });
  }, []);

  const handleToggleAudio = useCallback(async () => {
    const next = !audioEnabled;
    await soundEngine.setEnabled(next);
    setAudioEnabled(next);
  }, [audioEnabled]);

  const handleStart = useCallback(
    (e) => {
      if (e) e.preventDefault();
      setConnectingChannel(true);
      emitAction('game:start', { channelUrl: channelInput }, () => {
        setConnectingChannel(false);
      });
    },
    [emitAction, channelInput]
  );

  const handleSkipJoin = useCallback(() => {
    emitAction('game:skip_join');
  }, [emitAction]);

  const handleReset = useCallback(() => {
    emitAction('game:reset');
  }, [emitAction]);

  const handleSetting = useCallback(
    (patch) => {
      emitAction('game:update_settings', patch);
    },
    [emitAction]
  );

  const sendDive = useCallback(
    (zone) => {
      setLocalDiveZone(zone);
      emitAction('game:dive', { zone });
    },
    [emitAction]
  );

  // Fun on Stream Klavye Kontrolleri:
  // Boşluk: başlat / beklemeyi geç | ← ↑ → veya A W D: uç | R: yeni oyun | M: ses
  useEffect(() => {
    const computeZoneFromKeys = () => {
      const { left, right, up } = heldKeysRef.current;
      if (left && up) return 1;
      if (right && up) return 3;
      if (up) return 2;
      if (left) return 4;
      if (right) return 6;
      return 5;
    };

    const onKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const phase = gameState?.phase || 'IDLE';
      const key = e.key.toLowerCase();

      if (e.code === 'Space') {
        e.preventDefault();
        if (phase === 'IDLE' || phase === 'MATCH_OVER') {
          handleStart();
        } else if (phase === 'JOIN_QUEUE') {
          handleSkipJoin();
        }
        return;
      }

      if (key === 'm') {
        e.preventDefault();
        handleToggleAudio();
        return;
      }

      if (key === 'r') {
        e.preventDefault();
        handleReset();
        return;
      }

      if (phase === 'RUNUP' || phase === 'SHOOTER_TURN') {
        if (key >= '1' && key <= '6') {
          e.preventDefault();
          sendDive(Number(key));
          return;
        }

        let changed = false;
        if (e.key === 'ArrowLeft' || key === 'a') {
          heldKeysRef.current.left = true;
          changed = true;
        } else if (e.key === 'ArrowRight' || key === 'd') {
          heldKeysRef.current.right = true;
          changed = true;
        } else if (e.key === 'ArrowUp' || key === 'w') {
          heldKeysRef.current.up = true;
          changed = true;
        }

        if (changed) {
          e.preventDefault();
          sendDive(computeZoneFromKeys());
        }
      }
    };

    const onKeyUp = (e) => {
      const key = e.key.toLowerCase();
      if (e.key === 'ArrowLeft' || key === 'a') heldKeysRef.current.left = false;
      if (e.key === 'ArrowRight' || key === 'd') heldKeysRef.current.right = false;
      if (e.key === 'ArrowUp' || key === 'w') heldKeysRef.current.up = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [gameState?.phase, handleStart, handleSkipJoin, handleReset, handleToggleAudio, sendDive]);

  const handleShotKick = useCallback(() => {
    soundEngine.playKick();
  }, []);

  const handleShotImpact = useCallback((res) => {
    if (!res) return;
    if (res.outcome === 'GOAL') soundEngine.playGoal();
    else soundEngine.playSave(false);
  }, []);

  const phase = gameState?.phase || 'IDLE';
  const settings = gameState?.settings || {
    joinCommand: 'join',
    joinDurationSec: 20,
    maxPlayers: 10,
    shotSpeed: 1.0,
    shotDurationSec: 10,
    botMode: false,
  };
  const score = gameState?.score || { chatGoals: 0, keeperSaves: 0, misses: 0 };
  const queue = gameState?.queue || [];
  const kickChat = gameState?.kickChat || null;
  const remainingSec = remainingMs !== null ? Math.ceil(remainingMs / 1000) : null;

  const winnerTitle =
    score.chatGoals > score.keeperSaves
      ? 'Chat kazandı!'
      : score.keeperSaves > score.chatGoals
        ? 'Kaleci kazandı!'
        : 'Berabere!';

  return (
    <div className={`fos-layout ${transparent ? 'is-transparent' : ''}`}>
      {/* SOL: ANA STADYUM SAHNESİ */}
      <main className="fos-stage">
        <StadiumCanvas
          gameState={gameState}
          transparent={transparent}
          localDiveZone={localDiveZone}
          onShotKick={handleShotKick}
          onShotImpact={handleShotImpact}
        />

        <div className="fos-hud">
          {/* ÜST ARAÇ ÇUBUĞU */}
          <div className="fos-topbar">
            <div className="fos-topbar-left">
              <button
                type="button"
                className={`fos-pill-btn ${audioEnabled ? 'lime-outline' : ''}`}
                onClick={handleToggleAudio}
              >
                {audioEnabled ? 'Ses açık' : 'Ses kapalı'}
              </button>

              {settings.botMode ? (
                <div className="fos-pill-btn lime-outline">Test modu · botlar</div>
              ) : (
                <div className="fos-channel-pill">
                  <span className={`live-dot ${kickChat?.connected ? 'connected' : ''}`} />
                  <span>
                    {kickChat?.connected
                      ? `Kick: ${kickChat.channelName}`
                      : connected
                        ? 'Kanal bekleniyor'
                        : 'Bağlanıyor...'}
                  </span>
                </div>
              )}
            </div>

            <div className="fos-topbar-right">
              {gameState?.totalShots > 0 && (
                <span className="fos-shot-counter tabular">
                  Şut {Math.min(gameState.shotNumber, gameState.totalShots)} /{' '}
                  {gameState.totalShots}
                </span>
              )}

              <div className="fos-score-pill tabular">
                <span className="fos-score-chat">{score.chatGoals}</span>
                <span className="fos-score-sep">:</span>
                <span className="fos-score-keeper">{score.keeperSaves}</span>
              </div>

              {!transparent && (
                <button
                  type="button"
                  className="fos-pill-btn"
                  title={sidebarOpen ? 'Paneli gizle' : 'Paneli aç'}
                  onClick={() => setSidebarOpen((v) => !v)}
                >
                  {sidebarOpen ? '›' : '‹ Panel'}
                </button>
              )}
            </div>
          </div>

          {/* ORTA ALAN: ATICI VS KALECİ BAŞLIĞI + SONUÇ FLAŞI */}
          <div className="fos-center">
            {(phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING') &&
              gameState?.currentShooter && (
                <div className="vs-header">
                  <div className="vs-card shooter">
                    <div>
                      <div className="vs-role">TOPUN BAŞINDA</div>
                      <div className="vs-name">{gameState.currentShooter}</div>
                    </div>
                  </div>
                  <div className="vs-badge">VS</div>
                  <div className="vs-card keeper">
                    <div>
                      <div className="vs-role">KALECİ</div>
                      <div className="vs-name">Yayıncı</div>
                    </div>
                  </div>
                </div>
              )}

            {phase === 'RESOLVING' && gameState?.lastResult && (
              <div
                className={`result-flash ${
                  gameState.lastResult.outcome === 'GOAL' ? 'goal' : 'save'
                }`}
              >
                {gameState.lastResult.outcome === 'GOAL' ? 'GOL!' : 'KURTARIŞ!'}
              </div>
            )}
          </div>

          {/* ALT ALAN: SIRA ŞERİDİ + ALT AKSİYON HAPI */}
          <div className="fos-bottom">
            <div className="bottom-queue-strip">
              {queue.slice(0, 8).map((p, idx) => (
                <div
                  key={`${p.key}-${idx}`}
                  className={`queue-mini-pill ${idx === gameState?.currentIndex ? 'active' : ''}`}
                >
                  <span style={{ opacity: 0.6 }}>{idx + 1}</span>
                  {p.status === 'GOAL' && <span>⚽</span>}
                  {p.status === 'SAVE' && <span>🧤</span>}
                  <span style={{ color: p.color }}>{p.username}</span>
                </div>
              ))}
            </div>

            {phase === 'SHOOTER_TURN' && (
              <div className="bottom-action-pill">
                {remainingSec !== null && (
                  <span
                    className={`bottom-timer-badge tabular ${
                      remainingSec <= 3 ? 'urgent' : ''
                    }`}
                  >
                    {remainingSec}
                  </span>
                )}
                <span>Köşeni seç · Chat&apos;e 1–6 yaz</span>
              </div>
            )}

            {phase === 'RUNUP' && (
              <div className="bottom-action-pill" style={{ borderColor: 'var(--lime)' }}>
                <span style={{ color: 'var(--lime)', fontWeight: 800 }}>Koşu…</span>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  ← ↑ → veya A W D ile uç!
                </span>
              </div>
            )}
          </div>
        </div>

        {/* IDLE OVERLAY (BAŞLANGIÇ) */}
        {phase === 'IDLE' && (
          <div className="stage-overlay">
            <h1 className="overlay-title">Penaltı Atışları</h1>
            <p className="overlay-sub">
              Sağdan Kick kanal linkini yapıştır (veya Botlarla Test Modu&apos;nu aç), başlat ve
              chatinle penaltı kapışmasına başla!
            </p>
            <button
              type="button"
              className="fos-cta-btn"
              disabled={connectingChannel}
              onClick={handleStart}
            >
              <span>{connectingChannel ? 'Bağlanıyor...' : 'Başlat'}</span>
              <span className="kbd-chip">Boşluk</span>
            </button>
          </div>
        )}

        {/* JOIN_QUEUE OVERLAY (KATILIM BEKLEME) */}
        {phase === 'JOIN_QUEUE' && (
          <div className="stage-overlay">
            <h2 className="overlay-title">
              Oynamak için {settings.joinCommand} yaz!
            </h2>
            <div className="join-countdown-big tabular">
              {remainingSec !== null ? `${remainingSec} sn` : ''}
            </div>
            <div className="join-count-pill tabular">
              Sırada {queue.length} / {settings.maxPlayers} kişi
            </div>

            {queue.length > 0 && (
              <div className="summary-players" style={{ marginBottom: 18 }}>
                {queue.map((p, idx) => (
                  <span key={`${p.key}-${idx}`} className="player-chip">
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: p.color,
                        display: 'inline-block',
                      }}
                    />
                    <span>{p.username}</span>
                  </span>
                ))}
              </div>
            )}

            <button type="button" className="fos-cta-btn" onClick={handleSkipJoin}>
              <span>Hemen başla</span>
              <span className="kbd-chip">Boşluk</span>
            </button>
          </div>
        )}

        {/* MATCH_OVER OVERLAY (MAÇ ÖZETİ) */}
        {phase === 'MATCH_OVER' && (
          <div className="stage-overlay">
            <h2
              className={`overlay-title ${
                score.keeperSaves > score.chatGoals ? 'coral' : ''
              }`}
            >
              {winnerTitle}
            </h2>
            <p className="overlay-sub">
              {queue.length} şutta {score.keeperSaves} kurtarış
            </p>

            <div className="summary-stats">
              <div className="summary-card">
                <div className="summary-num lime tabular">{score.chatGoals}</div>
                <div className="summary-label">GOL</div>
              </div>
              <div className="summary-card">
                <div className="summary-num coral tabular">{score.keeperSaves}</div>
                <div className="summary-label">KURTARIŞ</div>
              </div>
              <div className="summary-card">
                <div className="summary-num tabular">{score.misses || 0}</div>
                <div className="summary-label">KAÇAN</div>
              </div>
            </div>

            <div className="summary-players">
              {queue.map((p, idx) => (
                <span key={`${p.key}-${idx}`} className="player-chip">
                  <span>{p.status === 'GOAL' ? '⚽' : '🧤'}</span>
                  <span style={{ color: p.color }}>{p.username}</span>
                </span>
              ))}
            </div>

            <button type="button" className="fos-cta-btn" onClick={handleStart}>
              <span>Tekrar oyna</span>
              <span className="kbd-chip">Boşluk</span>
            </button>
          </div>
        )}
      </main>

      {/* SAĞ: GİZLENEBİLİR KONTROL KENAR ÇUBUĞU (Fun on Stream stili) */}
      {!transparent && sidebarOpen && (
        <aside className="fos-sidebar">
          <form className="sb-section" onSubmit={handleStart}>
            <label className="sb-label" htmlFor="kick-channel-input">
              <span>Kanalın</span>
              {kickChat?.connected && (
                <span className="sb-val-lime">● {kickChat.channelName}</span>
              )}
            </label>
            <input
              id="kick-channel-input"
              type="text"
              className="sb-input"
              placeholder="kick.com/pristagna"
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
            />
            <span className="sb-hint">
              Kick kanal linkini yapıştır, ör. kick.com/pristagna
            </span>
            <button type="submit" className="sb-btn-lime" disabled={connectingChannel}>
              {connectingChannel ? 'Bağlanıyor...' : 'Başlat'}
            </button>
            {actionError && <div className="sb-error">{actionError}</div>}
          </form>

          <div className="sb-section">
            <label className="sb-check-row">
              <div>
                <div className="sb-label">Test modu (Botlar)</div>
                <div className="sb-hint">
                  Botlar katılıp şut çeker, chat olmadan deneyebilirsin.
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(settings.botMode)}
                onChange={(e) => handleSetting({ botMode: e.target.checked })}
              />
            </label>
          </div>

          <div className="sb-section">
            <label className="sb-label" htmlFor="sb-join-cmd">
              Katılma komutu
            </label>
            <input
              id="sb-join-cmd"
              type="text"
              className="sb-input"
              value={settings.joinCommand}
              onChange={(e) => handleSetting({ joinCommand: e.target.value })}
            />

            <label className="sb-label">
              <span>Katılma süresi</span>
              <span className="sb-val-lime tabular">{settings.joinDurationSec} sn</span>
            </label>
            <input
              type="range"
              className="sb-range"
              min={5}
              max={60}
              step={5}
              value={settings.joinDurationSec}
              onChange={(e) => handleSetting({ joinDurationSec: Number(e.target.value) })}
            />

            <label className="sb-label">
              <span>En fazla oyuncu</span>
              <span className="sb-val-lime tabular">{settings.maxPlayers}</span>
            </label>
            <input
              type="range"
              className="sb-range"
              min={2}
              max={30}
              step={1}
              value={settings.maxPlayers}
              onChange={(e) => handleSetting({ maxPlayers: Number(e.target.value) })}
            />
          </div>

          <div className="sb-section">
            <label className="sb-label">
              <span>Şut hızı</span>
              <span className="sb-val-lime tabular">
                {Number(settings.shotSpeed).toFixed(1)}×
              </span>
            </label>
            <input
              type="range"
              className="sb-range"
              min={0.5}
              max={2.0}
              step={0.1}
              value={settings.shotSpeed}
              onChange={(e) => handleSetting({ shotSpeed: Number(e.target.value) })}
            />
            <div className="sb-range-labels">
              <span>YAVAŞ</span>
              <span>HIZLI</span>
            </div>

            <label className="sb-label">
              <span>Şut süresi</span>
              <span className="sb-val-lime tabular">{settings.shotDurationSec} sn</span>
            </label>
            <input
              type="range"
              className="sb-range"
              min={4}
              max={30}
              step={1}
              value={settings.shotDurationSec}
              onChange={(e) => handleSetting({ shotDurationSec: Number(e.target.value) })}
            />
          </div>

          <div className="sb-section">
            <div className="sb-label">Tuşlar</div>
            <div className="sb-keys-list">
              <span>Boşluk: başlat / beklemeyi geç</span>
              <span>← ↑ → ya da A W D: kaleci uç</span>
              <span>1–6: doğrudan köşeye uç</span>
              <span>R: yeni oyun · M: ses aç/kapat</span>
            </div>
            <button type="button" className="sb-btn-secondary" onClick={handleReset}>
              Yeni oyun
            </button>
          </div>

          <div className="sb-section">
            <div className="sb-label">
              <span>Sıra</span>
              <span className="sb-val-lime tabular">{queue.length}</span>
            </div>
            <div className="sb-queue-list">
              {queue.length === 0 ? (
                <span className="sb-hint">Henüz katılan oyuncu yok.</span>
              ) : (
                queue.map((p, idx) => (
                  <div
                    key={`${p.key}-${idx}`}
                    className={`sb-queue-item ${
                      idx === gameState?.currentIndex ? 'active' : ''
                    }`}
                  >
                    <span>
                      {idx === gameState?.currentIndex ? '▶ ' : `${idx + 1}. `}
                      <span style={{ color: p.color }}>{p.username}</span>
                    </span>
                    <span>
                      {p.status === 'GOAL' ? '⚽' : p.status === 'SAVE' ? '🧤' : ''}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
