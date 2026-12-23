import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import StadiumCanvas from '../components/StadiumCanvas.jsx';
import { createDisplaySocket } from '../lib/socket.js';
import { soundEngine } from '../lib/soundEngine.js';

export default function DisplayPage() {
  const [searchParams] = useSearchParams();
  const transparent = searchParams.get('transparent') === '1';

  const [connected, setConnected] = useState(false);
  const [gameState, setGameState] = useState(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [remainingMs, setRemainingMs] = useState(null);

  const serverOffsetRef = useRef(0);
  const prevPhaseRef = useRef(null);
  const lastTickSecRef = useRef(null);

  useEffect(() => {
    if (transparent) {
      document.body.classList.add('transparent-mode');
    } else {
      document.body.classList.remove('transparent-mode');
    }
    return () => document.body.classList.remove('transparent-mode');
  }, [transparent]);

  useEffect(() => {
    const socket = createDisplaySocket();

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
      }

      prevPhaseRef.current = state.phase;
      setGameState(state);
    });

    return () => {
      socket.disconnect();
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

  const handleToggleAudio = useCallback(async () => {
    const next = !audioEnabled;
    await soundEngine.setEnabled(next);
    setAudioEnabled(next);
  }, [audioEnabled]);

  // M tuşu ile ses aç/kapat
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key.toLowerCase() === 'm') {
        handleToggleAudio();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleAudio]);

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
    maxPlayers: 10,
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

  const isActiveShotPhase =
    phase === 'KEEPER_PICK' ||
    phase === 'SHOOTER_TURN' ||
    phase === 'RUNUP' ||
    phase === 'RESOLVING';

  return (
    <div className={`fos-layout ${transparent ? 'is-transparent' : ''}`}>
      {/* TAM EKRAN STADYUM SAHNESİ (Kontrol paneli sadece /panel ek penceresinde!) */}
      <main className="fos-stage">
        <StadiumCanvas
          gameState={gameState}
          transparent={transparent}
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
                <Link
                  to="/panel"
                  target="_blank"
                  rel="noreferrer"
                  className="fos-pill-btn lime-outline"
                  title="Kontrol panelini ayrı pencerede aç"
                >
                  Kontrol Paneli ↗
                </Link>
              )}
            </div>
          </div>

          {/* ORTA ALAN: TOPUN BAŞINDA VS KALECİ + SONUÇ FLAŞI */}
          <div className="fos-center">
            {isActiveShotPhase && gameState?.currentShooter && (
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

          {/* ALT ALAN: SIRA ŞERİDİ + AŞAMA DURUM HAPI */}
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

            {phase === 'KEEPER_PICK' && (
              <div className="bottom-action-pill" style={{ borderColor: 'var(--coral)' }}>
                <span style={{ color: 'var(--coral)', fontWeight: 800 }}>🧤</span>
                <span>Yayıncı nereye atlayacağını seçiyor...</span>
              </div>
            )}

            {phase === 'SHOOTER_TURN' && (
              <div className="bottom-action-pill" style={{ borderColor: 'var(--lime)' }}>
                {remainingSec !== null && (
                  <span
                    className={`bottom-timer-badge tabular ${
                      remainingSec <= 3 ? 'urgent' : ''
                    }`}
                  >
                    {remainingSec}
                  </span>
                )}
                <span>
                  <strong style={{ color: gameState?.currentShooterColor || '#fff' }}>
                    {gameState?.currentShooter}
                  </strong>{' '}
                  nereye vuracağını seçiyor... (Chat&apos;e 1–6 yaz)
                </span>
              </div>
            )}

            {phase === 'RUNUP' && (
              <div className="bottom-action-pill" style={{ borderColor: 'var(--lime)' }}>
                <span style={{ color: 'var(--lime)', fontWeight: 800 }}>Koşu…</span>
                <span>
                  <strong>{gameState?.currentShooter}</strong> şutunu çekiyor!
                </span>
              </div>
            )}
          </div>
        </div>

        {/* IDLE OVERLAY */}
        {phase === 'IDLE' && (
          <div className="stage-overlay">
            <h1 className="overlay-title">Penaltı Atışları</h1>
            <p className="overlay-sub">
              Yayıncı kontrol panelinden yeni maç başlattığında oyun burada canlı olarak oynanır.
            </p>
            {!transparent && (
              <Link
                to="/panel"
                target="_blank"
                rel="noreferrer"
                className="fos-cta-btn"
                style={{ textDecoration: 'none' }}
              >
                Kontrol Panelini Aç ↗
              </Link>
            )}
          </div>
        )}

        {/* JOIN_QUEUE OVERLAY */}
        {phase === 'JOIN_QUEUE' && (
          <div className="stage-overlay">
            <h2 className="overlay-title">Oynamak için {settings.joinCommand} yaz!</h2>
            <div className="join-countdown-big tabular">
              {remainingSec !== null ? `${remainingSec} sn` : ''}
            </div>
            <div className="join-count-pill tabular">
              Sırada {queue.length} / {settings.maxPlayers} kişi
            </div>

            {queue.length > 0 && (
              <div className="summary-players">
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
          </div>
        )}

        {/* MATCH_OVER OVERLAY */}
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
          </div>
        )}
      </main>
    </div>
  );
}
