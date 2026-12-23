import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import StadiumCanvas from '../components/StadiumCanvas.jsx';
import { createDisplaySocket } from '../lib/socket.js';
import { soundEngine } from '../lib/soundEngine.js';

const ZONE_NAMES = {
  1: '1 - Üst Sol',
  2: '2 - Üst Orta',
  3: '3 - Üst Sağ',
  4: '4 - Alt Sol',
  5: '5 - Alt Orta',
  6: '6 - Alt Sağ',
};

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

    return () => socket.disconnect();
  }, []);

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

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key.toLowerCase() === 'm') handleToggleAudio();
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
    joinDurationSec: 20,
    shotDurationSec: 10,
    maxPlayers: 10,
    botMode: false,
  };
  const score = gameState?.score || { chatGoals: 0, keeperSaves: 0, misses: 0 };
  const queue = gameState?.queue || [];
  const kickChat = gameState?.kickChat || null;
  const remainingSec = remainingMs !== null ? Math.ceil(remainingMs / 1000) : null;

  const totalTimerMs =
    phase === 'JOIN_QUEUE'
      ? (settings.joinDurationSec || 20) * 1000
      : (settings.shotDurationSec || 10) * 1000;
  const progressPct =
    remainingMs !== null && totalTimerMs > 0
      ? Math.max(0, Math.min(100, (remainingMs / totalTimerMs) * 100))
      : 0;
  const isUrgent = remainingMs !== null && remainingMs <= 3000;

  const winnerTitle =
    score.chatGoals > score.keeperSaves
      ? 'CHAT KAZANDI!'
      : score.keeperSaves > score.chatGoals
        ? 'KALECİ KAZANDI!'
        : 'BERABERE!';

  const isActiveShotPhase =
    phase === 'KEEPER_PICK' ||
    phase === 'SHOOTER_TURN' ||
    phase === 'RUNUP' ||
    phase === 'RESOLVING';

  // Kaleci gerideyken ("yenilirken") tribünden uzak "Yönetim istifa" tezahüratı çalsın
  useEffect(() => {
    if (!audioEnabled) {
      soundEngine.stopLosingChant(0.2);
      return undefined;
    }

    const keeperLosing =
      score.chatGoals > score.keeperSaves && phase !== 'IDLE' && phase !== 'JOIN_QUEUE';

    if (!keeperLosing) {
      soundEngine.stopLosingChant(0.8);
      return undefined;
    }

    if (phase === 'MATCH_OVER') {
      soundEngine.startLosingChant(0.56);
      return undefined;
    }

    if (phase === 'RESOLVING' && gameState?.lastResult?.outcome === 'GOAL') {
      const timer = setTimeout(() => {
        soundEngine.startLosingChant(0.42);
      }, 1850);
      return () => clearTimeout(timer);
    }

    soundEngine.startLosingChant(0.38);
    return undefined;
  }, [audioEnabled, phase, score.chatGoals, score.keeperSaves, gameState?.lastResult?.outcome]);

  return (
    <div className={`arena-layout ${transparent ? 'is-transparent' : ''}`}>
      <StadiumCanvas
        gameState={gameState}
        transparent={transparent}
        onShotKick={handleShotKick}
        onShotImpact={handleShotImpact}
      />

      <div className="broadcast-hud">
        {/* ÜST SATIR: ÖZGÜN TV SCOREBUG + SAĞ AKSİYONLAR */}
        <div className="tv-top-bar">
          <div className="tv-scorebug">
            <div className="scorebug-channel">
              <span className={`live-dot ${connected ? 'connected' : ''}`} />
              <span>
                {settings.botMode
                  ? 'TEST ARENA'
                  : kickChat?.connected
                    ? `KICK • ${kickChat.channelName}`
                    : connected
                      ? 'CANLI YAYIN'
                      : 'BAĞLANIYOR'}
              </span>
            </div>

            <div className="scorebug-teams">
              <div className="scorebug-side">
                <span className="scorebug-side-tag">CHAT</span>
                <span className="scorebug-num chat tabular">{score.chatGoals}</span>
              </div>
              <div className="scorebug-dash" />
              <div className="scorebug-side">
                <span className="scorebug-num keeper tabular">{score.keeperSaves}</span>
                <span className="scorebug-side-tag">KALECİ</span>
              </div>
            </div>

            {gameState?.totalShots > 0 && (
              <div className="scorebug-round tabular">
                ŞUT {Math.min(gameState.shotNumber, gameState.totalShots)}/{gameState.totalShots}
              </div>
            )}
          </div>

          <div className="tv-top-actions">
            <button
              type="button"
              className={`studio-btn ${audioEnabled ? 'emerald-active' : ''}`}
              onClick={handleToggleAudio}
            >
              {audioEnabled ? 'Ses Açık' : 'Ses Kapalı'}
            </button>

            {!transparent && (
              <Link
                to="/panel"
                target="_blank"
                rel="noreferrer"
                className="studio-btn accent"
                title="Yayıncı kontrol panelini ayrı pencerede aç"
              >
                Kontrol Paneli ↗
              </Link>
            )}
          </div>
        </div>

        {/* ORTA ALAN: EĞİK TV EŞLEŞME ŞERİDİ + SONUÇ BANNERI */}
        <div className="tv-center-stage">
          {isActiveShotPhase && gameState?.currentShooter && (
            <div className="matchup-ribbon">
              <div className="ribbon-side shooter">
                <span className="ribbon-role">TOPUN BAŞINDA</span>
                <span className="ribbon-name">{gameState.currentShooter}</span>
              </div>
              <div className="ribbon-vs">VS</div>
              <div className="ribbon-side keeper">
                <span className="ribbon-role">KALECİ</span>
                <span className="ribbon-name">YAYINCI</span>
              </div>
            </div>
          )}

          {phase === 'RESOLVING' && gameState?.lastResult && (
            <div
              className={`broadcast-result-banner ${
                gameState.lastResult.outcome === 'GOAL' ? 'goal' : 'save'
              }`}
            >
              <div
                className={`result-headline ${
                  gameState.lastResult.outcome === 'GOAL' ? 'goal' : 'save'
                }`}
              >
                {gameState.lastResult.outcome === 'GOAL' ? 'GOOOL!' : 'KURTARIŞ!'}
              </div>
              <div className="result-sub-meta">
                <div className="result-player-name">{gameState.lastResult.shooter}</div>
                <div className="result-zone-desc">
                  Şut: {ZONE_NAMES[gameState.lastResult.shotZone]} • Kaleci:{' '}
                  {ZONE_NAMES[gameState.lastResult.keeperZone]}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ALT BANT: TV LOWER-THIRD + SERİ NOKTALARI */}
        {isActiveShotPhase && (
          <div className="tv-lower-third">
            <div className="lower-status-left">
              {phase === 'KEEPER_PICK' && (
                <>
                  <span className="phase-chip keeper">KALECİ SEÇİMİ</span>
                  <span className="lower-status-msg">
                    Yayıncı nereye atlayacağını seçiyor...
                  </span>
                </>
              )}

              {phase === 'SHOOTER_TURN' && (
                <>
                  <span className="phase-chip shooter">ŞUT SÜRESİ</span>
                  <span className="lower-status-msg">
                    <strong style={{ color: gameState?.currentShooterColor || '#fff' }}>
                      {gameState?.currentShooter}
                    </strong>{' '}
                    nereye vuracağını seçiyor... (Chat&apos;e 1–6 yaz)
                  </span>
                  {remainingSec !== null && (
                    <span className={`lower-timer-pill tabular ${isUrgent ? 'urgent' : ''}`}>
                      {remainingSec} sn
                    </span>
                  )}
                </>
              )}

              {phase === 'RUNUP' && (
                <>
                  <span className="phase-chip runup">KOŞU</span>
                  <span className="lower-status-msg">
                    <strong>{gameState?.currentShooter}</strong> topa koşuyor!
                  </span>
                </>
              )}

              {phase === 'RESOLVING' && (
                <>
                  <span className="phase-chip runup">SONUÇ</span>
                  <span className="lower-status-msg">{gameState?.tickerMessage}</span>
                </>
              )}
            </div>

            <div className="shootout-dots">
              {queue.slice(0, 6).map((p, idx) => (
                <div
                  key={`${p.key}-${idx}`}
                  className={`shootout-dot-item ${idx === gameState?.currentIndex ? 'active' : ''}`}
                >
                  <span
                    className={`dot-circle ${
                      p.status === 'GOAL'
                        ? 'goal'
                        : p.status === 'SAVE'
                          ? 'save'
                          : idx === gameState?.currentIndex
                            ? 'active'
                            : ''
                    }`}
                  />
                  <span>{p.username}</span>
                </div>
              ))}
            </div>

            {phase === 'SHOOTER_TURN' && remainingMs !== null && (
              <div
                className={`lower-progress-bar ${isUrgent ? 'urgent' : ''}`}
                style={{ width: `${progressPct}%` }}
              />
            )}
          </div>
        )}
      </div>

      {/* IDLE OVERLAY */}
      {phase === 'IDLE' && (
        <div className="studio-overlay">
          <div className="studio-card">
            <span className="studio-kicker">GECE DERBİSİ • CANLI PENALTI ARENA</span>
            <h1 className="studio-title">PENALTI ATIŞLARI</h1>
            <p className="studio-sub">
              Yayıncı kontrol panelinden maçı başlattığında izleyiciler Kick chat&apos;ten katılıp
              sırayla penaltı kullanır.
            </p>
            {!transparent && (
              <Link to="/panel" target="_blank" rel="noreferrer" className="studio-cta">
                Kontrol Panelini Aç ↗
              </Link>
            )}
          </div>
        </div>
      )}

      {/* JOIN_QUEUE OVERLAY */}
      {phase === 'JOIN_QUEUE' && (
        <div className="studio-overlay">
          <div className="studio-card">
            <span className="studio-kicker">KATILIM AÇIK</span>
            <h2 className="studio-title emerald">
              CHATE &ldquo;{settings.joinCommand.toUpperCase()}&rdquo; YAZ!
            </h2>
            <div className="studio-countdown tabular">
              {remainingSec !== null ? `${remainingSec} sn` : ''}
            </div>
            <p className="studio-sub tabular">
              Sırada <strong>{queue.length}</strong> / {settings.maxPlayers} oyuncu hazır
            </p>

            {queue.length > 0 && (
              <div className="roster-chips">
                {queue.map((p, idx) => (
                  <span key={`${p.key}-${idx}`} className="roster-chip">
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
        </div>
      )}

      {/* MATCH_OVER OVERLAY */}
      {phase === 'MATCH_OVER' && (
        <div className="studio-overlay">
          <div className="studio-card">
            <span className="studio-kicker">MAÇ SONU İSTATİSTİĞİ</span>
            <h2
              className={`studio-title ${
                score.keeperSaves > score.chatGoals ? 'sky' : 'emerald'
              }`}
            >
              {winnerTitle}
            </h2>
            <p className="studio-sub">
              {queue.length} penaltı atışında {score.chatGoals} gol, {score.keeperSaves} kurtarış
            </p>

            <div className="summary-stats">
              <div className="summary-card">
                <div className="summary-num emerald tabular">{score.chatGoals}</div>
                <div className="summary-label">CHAT GOL</div>
              </div>
              <div className="summary-card">
                <div className="summary-num sky tabular">{score.keeperSaves}</div>
                <div className="summary-label">KURTARIŞ</div>
              </div>
              <div className="summary-card">
                <div className="summary-num tabular">{queue.length}</div>
                <div className="summary-label">TOPLAM ŞUT</div>
              </div>
            </div>

            <div className="roster-chips">
              {queue.map((p, idx) => (
                <span key={`${p.key}-${idx}`} className="roster-chip">
                  <span className={`dot-circle ${p.status === 'GOAL' ? 'goal' : 'save'}`} />
                  <span style={{ color: p.color }}>{p.username}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
