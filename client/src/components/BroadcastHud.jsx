import React from 'react';
import { Link } from 'react-router-dom';

const ZONE_NAMES = {
  1: '1 - Üst Sol',
  2: '2 - Üst Orta',
  3: '3 - Üst Sağ',
  4: '4 - Alt Sol',
  5: '5 - Alt Orta',
  6: '6 - Alt Sağ',
};

export default function BroadcastHud({
  gameState,
  connected,
  transparent,
  audioEnabled,
  onToggleAudio,
  remainingMs,
  totalTimerMs,
  showBanner,
}) {
  const phase = gameState?.phase || 'PICKING';
  const score = gameState?.score || {
    keeperSaves: 0,
    chatGoals: 0,
    streak: 0,
    streakHolder: null,
    bestKeeperStreak: 0,
    bestChatStreak: 0,
  };
  const leaderboard = gameState?.leaderboard || [];
  const lastResult = gameState?.lastResult || null;
  const roundNumber = gameState?.roundNumber || 1;
  const tickerMessage = gameState?.tickerMessage || 'Kaleci köşesini seçiyor...';

  const hasTimer = (phase === 'SHOOTER_TURN' || phase === 'JOIN_POOL') && remainingMs !== null;
  const remainingSec = hasTimer ? Math.max(0, Math.ceil(remainingMs / 1000)) : null;
  const progressPct =
    hasTimer && totalTimerMs > 0
      ? Math.max(0, Math.min(100, (remainingMs / totalTimerMs) * 100))
      : 0;
  const isUrgent = hasTimer && remainingMs <= 3000;

  let statusLine = 'Kaleci köşesini seçiyor...';
  if (phase === 'WAITING_JOIN') {
    statusLine = 'Kaleci hazır! Chate join yaz';
  } else if (phase === 'JOIN_POOL') {
    statusLine = `Katılım havuzu açık (${gameState?.joinPoolCount || 0} kişi) — Chate join yaz!`;
  } else if (phase === 'SHOOTER_TURN') {
    statusLine = `${gameState?.currentShooter || 'Şutör'} topun başında — 1–6 arası köşeni yaz!`;
  } else if (phase === 'RESOLVING') {
    statusLine = lastResult?.outcome === 'GOAL' ? 'GOOOL!' : 'KURTARIŞ!';
  }

  const streakLabel =
    score.streak > 0
      ? `${score.streak} ${score.streakHolder === 'KEEPER' ? 'KALECİ' : 'CHAT'}`
      : '0';

  const bestRecord = Math.max(score.bestKeeperStreak || 0, score.bestChatStreak || 0);

  return (
    <div className="hud-layer">
      {/* ÜST SATIR: Canlı Maç Skorbordu + Sağ Kontroller */}
      <div className="hud-top-row">
        <div className="tv-scoreboard">
          <div className="tv-scoreboard-main">
            <div className="live-pill">
              <span className={`live-dot ${connected ? 'connected' : ''}`} />
              <span>
                {connected
                  ? gameState?.kickChat?.connected && gameState?.kickChat?.channelName
                    ? `KICK • ${gameState.kickChat.channelName}`
                    : 'CANLI'
                  : 'BAĞLANIYOR'}
              </span>
            </div>

            <div className="score-team">
              <span className="score-label">KALECİ</span>
              <span className="score-value tabular">{score.keeperSaves}</span>
            </div>

            <div className="score-divider" />

            <div className="score-team right">
              <span className="score-label">CHAT GOL</span>
              <span className="score-value tabular">{score.chatGoals}</span>
            </div>

            <div className="streak-badge">
              <span className="streak-badge-label">SERİ</span>
              <span className="streak-badge-val tabular">{streakLabel}</span>
            </div>
          </div>

          <div className="tv-status-strip">
            <div className="tv-status-text">{statusLine}</div>
            {hasTimer && (
              <div className={`tv-timer-text tabular ${isUrgent ? 'urgent' : ''}`}>
                {remainingSec} sn
              </div>
            )}
          </div>

          {hasTimer && (
            <div className="countdown-track">
              <div
                className={`countdown-fill ${isUrgent ? 'urgent' : ''}`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>

        <div className="hud-top-actions">
          <button
            type="button"
            className={`hud-btn ${audioEnabled ? 'active' : ''}`}
            onClick={onToggleAudio}
          >
            <span>{audioEnabled ? 'Ses Açık' : 'Ses Kapalı'}</span>
          </button>

          {!transparent && (
            <Link to="/panel" className="hud-btn">
              Kontrol Paneli
            </Link>
          )}
        </div>
      </div>

        {/* ORTA ALAN: Durum Çağrısı / Topun Başındaki Oyuncu + Sağ Yan Kartlar + Sonuç Bandı */}
      <div className="hud-middle-row">
        {(phase === 'PICKING' || phase === 'WAITING_JOIN' || phase === 'JOIN_POOL') && (
          <div className="center-callout">
            <div className="center-callout-title">
              {phase === 'PICKING' && 'Kaleci köşesini seçiyor...'}
              {phase === 'WAITING_JOIN' && 'Kaleci hazır! Chate join yaz'}
              {phase === 'JOIN_POOL' && `Havuz Açık! (${gameState?.joinPoolCount || 0} katılımcı)`}
            </div>
            <div className="center-callout-sub">
              {phase === 'PICKING' && 'Yeni penaltı turu hazırlanıyor'}
              {phase === 'WAITING_JOIN' && 'join, !join veya /join yazarak penaltı noktasına geç'}
              {phase === 'JOIN_POOL' &&
                (gameState?.joinPoolPreview?.length
                  ? `Katılanlar: ${gameState.joinPoolPreview.join(', ')}`
                  : 'Süre dolunca katılanlar arasından rastgele şutör seçilecek')}
            </div>
          </div>
        )}

        {phase === 'SHOOTER_TURN' && gameState?.currentShooter && (
          <div className="shooter-spotlight">
            <div className="shooter-spotlight-tag">TOPUN BAŞINDA</div>
            <div className="shooter-spotlight-name">{gameState.currentShooter}</div>
            <div className="shooter-spotlight-sub">
              <span>Chate 1–6 arası köşeni yaz!</span>
              {remainingSec !== null && (
                <span className={`shooter-spotlight-timer tabular ${isUrgent ? 'urgent' : ''}`}>
                  {remainingSec} sn
                </span>
              )}
            </div>
          </div>
        )}

        <div className="hud-side-stack">
          <div className="glass-card">
            <h3 className="glass-card-title">
              <span>EN İYİ ŞUTÖRLER</span>
              <span style={{ fontSize: 11, opacity: 0.7 }}>GOL / DENEME</span>
            </h3>
            {leaderboard.length === 0 ? (
              <p className="lb-empty">Henüz penaltı kullanılmadı.</p>
            ) : (
              <ol className="leaderboard-list">
                {leaderboard.map((item, idx) => (
                  <li key={`${item.username}-${idx}`} className="leaderboard-item">
                    <span className={`lb-rank tabular ${idx === 0 ? 'top1' : ''}`}>
                      {idx + 1}.
                    </span>
                    <span className="lb-name">{item.username}</span>
                    <span className="lb-stat tabular">
                      {item.goals}/{item.attempts}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="glass-card">
            <h3 className="glass-card-title">
              <span>Nasıl Oynanır?</span>
            </h3>
            <ul className="howto-list">
              <li className="howto-step">
                <span className="howto-num">1.</span>
                <span>
                  Kaleci hazır olduğunda chate <span className="howto-code">join</span> yaz.
                </span>
              </li>
              <li className="howto-step">
                <span className="howto-num">2.</span>
                <span>
                  Sıra sana gelince <span className="howto-code">1–6</span> arası bir köşe yaz.
                </span>
              </li>
              <li className="howto-step">
                <span className="howto-num">3.</span>
                <span>Süre dolarsa şut otomatik varsayılan köşeye gider.</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Kayarak Açılan TV Yayın Sonuç Bandı */}
        {phase === 'RESOLVING' && lastResult && showBanner && (
          <div className="broadcast-banner-wrap">
            <div className="broadcast-banner">
              <div
                className={`banner-accent-bar ${
                  lastResult.outcome === 'GOAL' ? 'goal' : 'save'
                }`}
              />
              <div className="banner-content">
                <div
                  className={`banner-headline ${
                    lastResult.outcome === 'GOAL' ? 'goal' : 'save'
                  }`}
                >
                  {lastResult.outcome === 'GOAL'
                    ? 'GOOOL!'
                    : lastResult.saveType === 'PARRY'
                      ? 'ÇELME KURTARIŞ!'
                      : 'KURTARIŞ!'}
                </div>
                <div className="banner-meta">
                  <div className="banner-shooter">{lastResult.shooter}</div>
                  <div className="banner-detail">
                    Şut: {ZONE_NAMES[lastResult.shotZone] || lastResult.shotZone} • Kaleci:{' '}
                    {ZONE_NAMES[lastResult.keeperZone] || lastResult.keeperZone}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ALT BANT (Lower-third ticker) */}
      <div className="lower-third">
        <div className="ticker-left">
          <span className="ticker-round-pill tabular">TUR #{roundNumber}</span>
          <span className="ticker-message">{tickerMessage}</span>
        </div>

        <div className="ticker-records tabular">
          <span>
            REKOR SERİ <strong>{bestRecord}</strong>
          </span>
          <span>
            KALECİ REKOR <strong>{score.bestKeeperStreak || 0}</strong>
          </span>
          <span>
            CHAT REKOR <strong>{score.bestChatStreak || 0}</strong>
          </span>
        </div>
      </div>
    </div>
  );
}
