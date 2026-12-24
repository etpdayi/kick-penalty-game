import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import ControlSidebar from '../components/ControlSidebar.jsx';
import GoalGridButtons, { GOAL_ZONES } from '../components/GoalGridButtons.jsx';
import {
  ROOM_STORAGE_KEY,
  createFreshRoomId,
  getOrCreateRoomId,
  getSavedChannel,
  sanitizeRoomId,
  saveChannel,
} from '../lib/room.js';
import { createPanelSocket } from '../lib/socket.js';

const PHASE_LABEL = {
  IDLE: 'BEKLEMEDE',
  JOIN_QUEUE: 'KATILIM AÇIK',
  KEEPER_PICK: 'SIRA SENDE (KÖŞE SEÇ)',
  SHOOTER_TURN: 'CHAT SEÇİYOR',
  RUNUP: 'ŞUT ÇEKİLİYOR',
  RESOLVING: 'SONUÇ',
  MATCH_OVER: 'MAÇ BİTTİ',
};

function getZoneText(zone) {
  const found = GOAL_ZONES.find((z) => z.id === zone);
  return found ? `${found.id} - ${found.label}` : '-';
}

export default function PanelPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [roomId, setRoomId] = useState(() => getOrCreateRoomId(searchParams));

  const [connected, setConnected] = useState(false);
  const [gameState, setGameState] = useState(null);
  const [channelInput, setChannelInput] = useState(() => getSavedChannel(roomId) || '');
  const [connectingChannel, setConnectingChannel] = useState(false);
  const [actionError, setActionError] = useState('');
  const [revealChoice, setRevealChoice] = useState(false);
  const [confirmResetAllTime, setConfirmResetAllTime] = useState(false);

  const socketRef = useRef(null);
  const importInputRef = useRef(null);

  useEffect(() => {
    const rawRoom = searchParams.get('room');
    const urlRoom = sanitizeRoomId(rawRoom);

    if (urlRoom) {
      if (urlRoom !== roomId) {
        try {
          localStorage.setItem(ROOM_STORAGE_KEY, urlRoom);
        } catch {
          // ignore storage errors
        }
        setRoomId(urlRoom);
      }
      return;
    }

    setSearchParams({ room: roomId }, { replace: true });
  }, [searchParams, roomId, setSearchParams]);

  useEffect(() => {
    setChannelInput(getSavedChannel(roomId) || '');
  }, [roomId]);

  useEffect(() => {
    setConnected(false);
    const socket = createPanelSocket(roomId, '');
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('panel:auth_error', (payload) => {
      setActionError(
        payload?.error || 'Panel yetkilendirmesi başarısız. Sunucuda PANEL_SECRET tanımlı olabilir.'
      );
    });
    socket.on('panel:state', ({ state }) => {
      if (!state) return;
      if (state.phase === 'KEEPER_PICK') {
        setRevealChoice(false);
      }
      setGameState(state);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [roomId]);

  const emitAction = useCallback((event, payload = {}, cb) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      setActionError('Sunucu bağlantısı bekleniyor...');
      return;
    }
    socket.emit(event, payload, (res) => {
      if (res && !res.ok && res.error) setActionError(res.error);
      else setActionError('');
      if (typeof cb === 'function') cb(res);
    });
  }, []);

  const handleStart = useCallback(
    (e) => {
      if (e) e.preventDefault();
      const trimmed = channelInput.trim();
      if (trimmed) {
        saveChannel(roomId, trimmed);
      }
      setConnectingChannel(true);
      emitAction('game:start', { channelUrl: trimmed || channelInput }, () => {
        setConnectingChannel(false);
      });
    },
    [emitAction, channelInput, roomId]
  );

  const handleNewRoom = useCallback(() => {
    const newId = createFreshRoomId();
    setGameState(null);
    setRevealChoice(false);
    setActionError('');
    setRoomId(newId);
    setSearchParams({ room: newId }, { replace: true });
  }, [setSearchParams]);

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

  const handlePickKeeper = useCallback(
    (zone) => {
      setRevealChoice(false);
      emitAction('game:pick_keeper', { zone });
    },
    [emitAction]
  );

  const handleExportAllTime = useCallback(() => {
    emitAction('game:export_alltime', {}, (res) => {
      if (!res || !res.ok || !res.data) {
        setActionError(res?.error || 'Sıralama verisi dışa aktarılamadı.');
        return;
      }
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kick-penalti-alltime-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }, [emitAction]);

  const handleImportAllTimeFile = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        emitAction('game:import_alltime', parsed);
      } catch {
        setActionError('Geçersiz JSON dosyası.');
      }
    },
    [emitAction]
  );

  const handleResetAllTime = useCallback(() => {
    if (!confirmResetAllTime) {
      setConfirmResetAllTime(true);
      setTimeout(() => setConfirmResetAllTime(false), 4000);
      return;
    }
    setConfirmResetAllTime(false);
    emitAction('game:reset_alltime');
  }, [confirmResetAllTime, emitAction]);

  // Klavye kısayolları: Boşluk (başlat/hemen başla), 1–6 (köşe seç), R (yeni oyun)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const phase = gameState?.phase || 'IDLE';
      const key = e.key.toLowerCase();

      if (e.code === 'Space') {
        e.preventDefault();
        if (phase === 'IDLE' || phase === 'MATCH_OVER') handleStart();
        else if (phase === 'JOIN_QUEUE') handleSkipJoin();
        return;
      }
      if (key === 'r') {
        e.preventDefault();
        handleReset();
        return;
      }
      if (phase === 'KEEPER_PICK' && key >= '1' && key <= '6') {
        e.preventDefault();
        handlePickKeeper(Number(key));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameState?.phase, handleStart, handleSkipJoin, handleReset, handlePickKeeper]);

  const phase = gameState?.phase || 'IDLE';
  const gameMode = gameState?.gameMode || gameState?.settings?.gameMode || 'classic';
  const isReverse = gameMode === 'reverse';
  const score = gameState?.score || { chatGoals: 0, keeperSaves: 0, streamerGoals: 0, chatSaves: 0 };
  const leftScore = isReverse ? score.streamerGoals || 0 : score.chatGoals || 0;
  const rightScore = isReverse ? score.chatSaves || 0 : score.keeperSaves || 0;
  const canPickKeeper = phase === 'KEEPER_PICK';
  const allTime = gameState?.allTime || {
    topScorers: [],
    topKeepers: [],
    totalPlayers: 0,
    streamer: { goals: 0, shotsTaken: 0, saves: 0, shotsFaced: 0 },
  };
  const phaseText =
    phase === 'SHOOTER_TURN'
      ? isReverse
        ? 'CHAT KALECİ SEÇİYOR'
        : 'CHAT ŞUTÖR SEÇİYOR'
      : phase === 'KEEPER_PICK'
        ? isReverse
          ? 'SIRA SENDE (ŞUT KÖŞESİ SEÇ)'
          : 'SIRA SENDE (KALECİ KÖŞESİ SEÇ)'
        : PHASE_LABEL[phase] || phase;

  return (
    <div className="panel-standalone-page">
      <div className="panel-standalone-shell">
        <ControlSidebar
          gameState={gameState}
          roomId={roomId}
          onNewRoom={handleNewRoom}
          channelInput={channelInput}
          onChannelInputChange={setChannelInput}
          onStart={handleStart}
          onSkipJoin={handleSkipJoin}
          onReset={handleReset}
          onSettingChange={handleSetting}
          connectingChannel={connectingChannel}
          actionError={actionError}
          standalone
        />

        <div className="panel-standalone-right">
          {/* CANLI MAÇ DURUMU */}
          <div className="panel-card">
            <div className="sb-label">
              <span>
                Canlı Maç Durumu{' '}
                <span className="panel-mode-tag">
                  {isReverse ? 'Ters Mod (Sen Şutör)' : 'Klasik (Sen Kaleci)'}
                </span>
              </span>
              <span className="sb-val-lime">
                {connected ? `● ${phaseText}` : 'Bağlanıyor...'}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div className="fos-score-pill tabular">
                <span className="fos-score-chat-tag">{isReverse ? 'YAYINCI' : 'CHAT'}</span>
                <span className="fos-score-chat">{leftScore}</span>
                <span className="fos-score-sep">:</span>
                <span className="fos-score-keeper">{rightScore}</span>
                <span className="fos-score-chat-tag">{isReverse ? 'CHAT' : 'KALECİ'}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="sb-hint">{isReverse ? 'Kalede' : 'Topun Başında'}</div>
                <div
                  style={{
                    fontWeight: 700,
                    fontSize: 18,
                    color:
                      (isReverse ? gameState?.currentKeeperColor : gameState?.currentShooterColor) ||
                      '#fff',
                  }}
                >
                  {(isReverse ? gameState?.currentKeeper : gameState?.currentShooter) || '—'}
                </div>
              </div>
            </div>
          </div>

          {/* GİZLİ SEÇİM (1–6): Klasikte kaleci atlayışı, Ters modda şut köşesi */}
          <div
            className="panel-card"
            style={{
              borderColor: canPickKeeper ? 'var(--gold-bright)' : 'var(--border-subtle)',
              boxShadow: canPickKeeper ? '0 0 0 1px rgba(251, 191, 36, 0.4)' : 'none',
            }}
          >
            <div className="sb-label">
              <span>
                {canPickKeeper
                  ? isReverse
                    ? 'SIRA SENDE! Nereye şut çekeceğini seç (1–6)'
                    : 'SIRA SENDE! Nereye atlayacağını seç (1–6)'
                  : isReverse
                    ? 'Gizli Şut Köşesi (1–6)'
                    : 'Gizli Kaleci Köşesi (1–6)'}
              </span>
              <span className="sb-hint">Klavye: 1–6</span>
            </div>

            {gameState?.keeperLocked ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'var(--emerald-soft)',
                  border: '1px solid rgba(52, 211, 153, 0.45)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, color: 'var(--emerald-bright)', fontSize: 14 }}>
                    SEÇİM KİLİTLENDİ
                  </div>
                  <div className="sb-hint">
                    {revealChoice
                      ? `Seçili köşe: ${getZoneText(gameState.keeperChoice)}`
                      : isReverse
                        ? `Kaleci (${gameState.currentKeeper || 'Chat'}) nereye atlayacağını seçiyor...`
                        : `${gameState.currentShooter || 'Atıcı'} nereye vuracağını seçiyor...`}
                  </div>
                </div>
                <button
                  type="button"
                  className="sb-btn-secondary"
                  style={{ width: 'auto' }}
                  onClick={() => setRevealChoice((v) => !v)}
                >
                  {revealChoice ? 'Gizle' : 'Göster / Gizle'}
                </button>
              </div>
            ) : canPickKeeper ? (
              <div className="sb-hint" style={{ color: 'var(--gold-bright)' }}>
                {isReverse ? (
                  <>
                    Şut köşeni seçtiğin anda kaleci <strong>{gameState?.currentKeeper}</strong>{' '}
                    atlayacağı köşeyi chatten yazabilecek!
                  </>
                ) : (
                  <>
                    Atlayacağın köşeyi seçtiğin anda{' '}
                    <strong>{gameState?.currentShooter}</strong> şut köşesini yazabilecek!
                  </>
                )}
              </div>
            ) : (
              <div className="sb-hint">
                {isReverse
                  ? 'Katılım bitip penaltı başladığında buradan gizlice vuracağın köşeyi seçeceksin.'
                  : 'Katılım bitip penaltı başladığında buradan atlayacağın köşeyi seçeceksin.'}
              </div>
            )}

            <GoalGridButtons
              disabled={!canPickKeeper}
              selectedZone={gameState?.keeperChoice}
              hideSelection={!revealChoice}
              onSelect={handlePickKeeper}
            />
          </div>

          {/* GENEL SIRALAMA (ALL-TIME) */}
          <div className="panel-card">
            <div className="sb-label" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span>🏆 Genel Sıralama (All-Time)</span>
              <div className="alltime-header-actions">
                <span className="sb-hint tabular">
                  Yayıncı: {allTime.streamer?.goals || 0}G / {allTime.streamer?.saves || 0}K
                </span>
                <button type="button" className="panel-mini-btn" onClick={handleExportAllTime}>
                  JSON İndir
                </button>
                <button
                  type="button"
                  className="panel-mini-btn"
                  onClick={() => importInputRef.current?.click()}
                >
                  JSON Yükle
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json"
                  style={{ display: 'none' }}
                  onChange={handleImportAllTimeFile}
                />
                <button
                  type="button"
                  className={`panel-mini-btn ${confirmResetAllTime ? 'danger' : ''}`}
                  onClick={handleResetAllTime}
                >
                  {confirmResetAllTime ? 'Emin misin?' : 'Sıfırla'}
                </button>
              </div>
            </div>

            <div className="alltime-columns">
              <div className="alltime-col">
                <div className="alltime-col-title">⚽ En Çok Gol Atanlar</div>
                <div className="alltime-list">
                  {allTime.topScorers.length === 0 ? (
                    <span className="sb-hint">Henüz gerçek izleyici golü kaydedilmedi.</span>
                  ) : (
                    allTime.topScorers.map((p, idx) => (
                      <div key={p.key} className="alltime-row">
                        <span className="alltime-rank tabular">#{idx + 1}</span>
                        <span className="alltime-name" style={{ color: p.color || '#fff' }}>
                          {p.username}
                        </span>
                        <span className="alltime-stat tabular">
                          <strong>{p.goals}</strong>/{p.shotsTaken}{' '}
                          <span className="alltime-rate">(%{p.rate})</span>
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="alltime-col">
                <div className="alltime-col-title">🧤 En Çok Kurtaranlar</div>
                <div className="alltime-list">
                  {allTime.topKeepers.length === 0 ? (
                    <span className="sb-hint">Henüz ters modda kaleci kurtarışı yok.</span>
                  ) : (
                    allTime.topKeepers.map((p, idx) => (
                      <div key={p.key} className="alltime-row">
                        <span className="alltime-rank tabular">#{idx + 1}</span>
                        <span className="alltime-name" style={{ color: p.color || '#fff' }}>
                          {p.username}
                        </span>
                        <span className="alltime-stat tabular">
                          <strong>{p.saves}</strong>/{p.shotsFaced}{' '}
                          <span className="alltime-rate">(%{p.rate})</span>
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
            <div className="sb-hint">
              Toplam {allTime.totalPlayers} gerçek izleyici kayıtlı (Test modundaki botlar dahil edilmez).
            </div>
          </div>

          {/* CANLI CHAT LOGU */}
          <div className="panel-card">
            <div className="sb-label">Canlı Chat Logu (Son 25)</div>
            <div className="chat-log-box">
              {(gameState?.chatLog || []).length === 0 ? (
                <span className="sb-hint">Henüz chat mesajı gelmedi.</span>
              ) : (
                [...(gameState?.chatLog || [])].reverse().map((m) => (
                  <div key={m.id}>
                    <strong>{m.username}:</strong> {m.content}{' '}
                    {m.note && <span style={{ color: 'var(--emerald-bright)' }}>({m.note})</span>}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
