import React from 'react';
import { Link } from 'react-router-dom';

export default function ControlSidebar({
  gameState,
  channelInput,
  onChannelInputChange,
  onStart,
  onSkipJoin,
  onReset,
  onSettingChange,
  connectingChannel = false,
  actionError = '',
  standalone = false,
}) {
  const phase = gameState?.phase || 'IDLE';
  const settings = gameState?.settings || {
    gameMode: 'classic',
    joinCommand: 'join',
    joinDurationSec: 20,
    maxPlayers: 10,
    shotSpeed: 1.0,
    shotDurationSec: 10,
    botMode: false,
  };
  const selectedMode = settings.gameMode || 'classic';
  const isMidMatch = phase !== 'IDLE' && phase !== 'MATCH_OVER';
  const queue = gameState?.queue || [];
  const kickChat = gameState?.kickChat || null;

  return (
    <aside className={`fos-sidebar ${standalone ? 'is-standalone' : ''}`}>
      {/* Üst Başlık: Ek Sekmede Aç / Yayın Ekranı */}
      <div className="sb-header">
        <span className="sb-header-title">
          {standalone ? 'Yayıncı Kontrol Paneli' : 'Kontrol Paneli'}
        </span>
        {standalone ? (
          <Link to="/" target="_blank" rel="noreferrer" className="sb-popout-btn">
            Yayın Ekranı ↗
          </Link>
        ) : (
          <Link
            to="/panel"
            target="_blank"
            rel="noreferrer"
            className="sb-popout-btn"
            title="Kontrol panelini ayrı sekmede aç"
          >
            Yeni Sekmede Aç ↗
          </Link>
        )}
      </div>

      <form className="sb-section" onSubmit={onStart}>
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
          onChange={(e) => onChannelInputChange(e.target.value)}
        />
        <span className="sb-hint">
          Kick kanal linkini yapıştır, ör. kick.com/pristagna
        </span>
        <button type="submit" className="sb-btn-lime" disabled={connectingChannel}>
          {connectingChannel ? 'Bağlanıyor...' : 'Başlat'}
        </button>

        {phase === 'JOIN_QUEUE' && (
          <button
            type="button"
            className="sb-btn-secondary"
            style={{ borderColor: 'rgba(201, 243, 46, 0.5)', color: 'var(--lime)' }}
            onClick={onSkipJoin}
          >
            Hemen başla (Boşluk)
          </button>
        )}

        {actionError && <div className="sb-error">{actionError}</div>}
      </form>

      <div className="sb-section">
        <div className="sb-label">
          <span>Oyun Modu</span>
          <span className="sb-val-lime">
            {selectedMode === 'reverse' ? 'Yayıncı Şutör' : 'Yayıncı Kaleci'}
          </span>
        </div>
        <div className="sb-mode-grid">
          <button
            type="button"
            className={`sb-mode-btn ${selectedMode === 'classic' ? 'active' : ''}`}
            onClick={() => onSettingChange({ gameMode: 'classic' })}
          >
            <span>🧤 Klasik</span>
            <small>Sen Kaleci • Chat Şutör</small>
          </button>
          <button
            type="button"
            className={`sb-mode-btn ${selectedMode === 'reverse' ? 'active' : ''}`}
            onClick={() => onSettingChange({ gameMode: 'reverse' })}
          >
            <span>⚽ Ters Mod</span>
            <small>Sen Şutör • Chat Kaleci</small>
          </button>
        </div>
        <div className="sb-hint">
          {isMidMatch && gameState?.gameMode !== selectedMode
            ? 'Mod değişikliği bir sonraki Başlat / Yeni oyunda aktif olur.'
            : selectedMode === 'reverse'
              ? 'Chate join yazanlar sırayla kaleci olur; sen 1–6 seçip şut çekersin.'
              : 'Chate join yazanlar sırayla şut çeker; sen 1–6 seçip kaleyi korursun.'}
        </div>
      </div>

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
            onChange={(e) => onSettingChange({ botMode: e.target.checked })}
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
          onChange={(e) => onSettingChange({ joinCommand: e.target.value })}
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
          onChange={(e) => onSettingChange({ joinDurationSec: Number(e.target.value) })}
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
          onChange={(e) => onSettingChange({ maxPlayers: Number(e.target.value) })}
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
          onChange={(e) => onSettingChange({ shotSpeed: Number(e.target.value) })}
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
          onChange={(e) => onSettingChange({ shotDurationSec: Number(e.target.value) })}
        />
      </div>

      <div className="sb-section">
        <div className="sb-label">Kısayollar</div>
        <div className="sb-keys-list">
          <span>Boşluk: başlat / beklemeyi geç</span>
          <span>1–6: gizli köşe seçip kilitle</span>
          <span>R: yeni oyun</span>
        </div>
        <button type="button" className="sb-btn-secondary" onClick={onReset}>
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
  );
}
