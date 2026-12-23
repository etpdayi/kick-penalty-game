import React, { useCallback, useEffect, useRef, useState } from 'react';
import ControlSidebar from '../components/ControlSidebar.jsx';
import GoalGridButtons from '../components/GoalGridButtons.jsx';
import { createDisplaySocket } from '../lib/socket.js';

export default function PanelPage() {
  const [connected, setConnected] = useState(false);
  const [gameState, setGameState] = useState(null);
  const [channelInput, setChannelInput] = useState('https://kick.com/pristagna');
  const [connectingChannel, setConnectingChannel] = useState(false);
  const [actionError, setActionError] = useState('');

  const socketRef = useRef(null);
  const heldKeysRef = useRef({ left: false, right: false, up: false });

  useEffect(() => {
    const socket = createDisplaySocket();
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('display:state', ({ state }) => {
      if (state) setGameState(state);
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

  const handleDive = useCallback(
    (zone) => {
      emitAction('game:dive', { zone });
    },
    [emitAction]
  );

  // Ek sekmeden de tüm klavye kısayolları (Boşluk, ← ↑ →, A W D, 1–6, R) çalışır
  useEffect(() => {
    const computeZone = () => {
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
        if (phase === 'IDLE' || phase === 'MATCH_OVER') handleStart();
        else if (phase === 'JOIN_QUEUE') handleSkipJoin();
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
          handleDive(Number(key));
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
          handleDive(computeZone());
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
  }, [gameState?.phase, handleStart, handleSkipJoin, handleReset, handleDive]);

  const score = gameState?.score || { chatGoals: 0, keeperSaves: 0 };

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
          <div className="panel-card">
            <div className="sb-label">
              <span>Canlı Maç Durumu</span>
              <span className="sb-val-lime">
                {connected ? `● ${gameState?.phase || 'IDLE'}` : 'Bağlanıyor...'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div className="fos-score-pill tabular">
                <span className="fos-score-chat">{score.chatGoals}</span>
                <span className="fos-score-sep">:</span>
                <span className="fos-score-keeper">{score.keeperSaves}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="sb-hint">Topun Başında</div>
                <div style={{ fontWeight: 700, fontSize: 16 }}>
                  {gameState?.currentShooter || '—'}
                </div>
              </div>
            </div>
          </div>

          <div className="panel-card">
            <div className="sb-label">
              <span>Hızlı Kaleci Dalışı (Dokunmatik / Klavye)</span>
              <span className="sb-hint">← ↑ → · A W D · 1–6</span>
            </div>
            <GoalGridButtons
              selectedZone={gameState?.keeperDiveZone}
              onSelect={handleDive}
            />
          </div>

          <div className="panel-card">
            <div className="sb-label">Canlı Chat Logu (Son 25)</div>
            <div className="chat-log-box">
              {(gameState?.chatLog || []).length === 0 ? (
                <span className="sb-hint">Henüz chat mesajı gelmedi.</span>
              ) : (
                [...(gameState?.chatLog || [])].reverse().map((m) => (
                  <div key={m.id}>
                    <strong>{m.username}:</strong> {m.content}{' '}
                    {m.note && <span style={{ color: 'var(--lime)' }}>({m.note})</span>}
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
