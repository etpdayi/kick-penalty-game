import React, { useCallback, useEffect, useRef, useState } from 'react';
import ControlSidebar from '../components/ControlSidebar.jsx';
import GoalGridButtons, { GOAL_ZONES } from '../components/GoalGridButtons.jsx';
import { createPanelSocket } from '../lib/socket.js';

const PHASE_LABEL = {
  IDLE: 'BEKLEMEDE',
  JOIN_QUEUE: 'KATILIM AÇIK',
  KEEPER_PICK: 'SIRA SENDE (KÖŞE SEÇ)',
  SHOOTER_TURN: 'ATICI SEÇİYOR',
  RUNUP: 'ŞUT ÇEKİLİYOR',
  RESOLVING: 'SONUÇ',
  MATCH_OVER: 'MAÇ BİTTİ',
};

function getZoneText(zone) {
  const found = GOAL_ZONES.find((z) => z.id === zone);
  return found ? `${found.id} - ${found.label}` : '-';
}

export default function PanelPage() {
  const [connected, setConnected] = useState(false);
  const [gameState, setGameState] = useState(null);
  const [channelInput, setChannelInput] = useState('https://kick.com/pristagna');
  const [connectingChannel, setConnectingChannel] = useState(false);
  const [actionError, setActionError] = useState('');
  const [revealChoice, setRevealChoice] = useState(false);

  const socketRef = useRef(null);

  useEffect(() => {
    const socket = createPanelSocket('');
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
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
  }, []);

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

  const handlePickKeeper = useCallback(
    (zone) => {
      setRevealChoice(false);
      emitAction('game:pick_keeper', { zone });
    },
    [emitAction]
  );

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
  const score = gameState?.score || { chatGoals: 0, keeperSaves: 0 };
  const canPickKeeper = phase === 'KEEPER_PICK';

  return (
    <div className="panel-standalone-page">
      <div className="panel-standalone-shell">
        <ControlSidebar
          gameState={gameState}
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
              <span>Canlı Maç Durumu</span>
              <span className="sb-val-lime">
                {connected ? `● ${PHASE_LABEL[phase] || phase}` : 'Bağlanıyor...'}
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
                <span className="fos-score-chat">{score.chatGoals}</span>
                <span className="fos-score-sep">:</span>
                <span className="fos-score-keeper">{score.keeperSaves}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="sb-hint">Topun Başında</div>
                <div
                  style={{
                    fontWeight: 700,
                    fontSize: 18,
                    color: gameState?.currentShooterColor || '#fff',
                  }}
                >
                  {gameState?.currentShooter || '—'}
                </div>
              </div>
            </div>
          </div>

          {/* GİZLİ KALECİ KÖŞESİ SEÇİMİ (1–6) */}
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
                  ? 'SIRA SENDE! Nereye atlayacağını seç (1–6)'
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
                Atlayacağın köşeyi seçtiğin anda{' '}
                <strong>{gameState?.currentShooter}</strong> şut köşesini yazabilecek!
              </div>
            ) : (
              <div className="sb-hint">
                Katılım bitip penaltı başladığında buradan atlayacağın köşeyi seçeceksin.
              </div>
            )}

            <GoalGridButtons
              disabled={!canPickKeeper}
              selectedZone={gameState?.keeperChoice}
              hideSelection={!revealChoice}
              onSelect={handlePickKeeper}
            />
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
