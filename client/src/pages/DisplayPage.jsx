import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import StadiumCanvas from '../components/StadiumCanvas.jsx';
import BroadcastHud from '../components/BroadcastHud.jsx';
import { createDisplaySocket } from '../lib/socket.js';
import { soundEngine } from '../lib/soundEngine.js';

export default function DisplayPage() {
  const [searchParams] = useSearchParams();
  const transparent = searchParams.get('transparent') === '1';

  const [connected, setConnected] = useState(false);
  const [gameState, setGameState] = useState(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [remainingMs, setRemainingMs] = useState(null);
  const [showBanner, setShowBanner] = useState(false);

  const serverOffsetRef = useRef(0);
  const prevPhaseRef = useRef(null);
  const lastTickSecRef = useRef(null);

  useEffect(() => {
    if (transparent) {
      document.body.classList.add('transparent-mode');
    } else {
      document.body.classList.remove('transparent-mode');
    }
    return () => {
      document.body.classList.remove('transparent-mode');
    };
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
      if (
        (prevPhase === 'WAITING_JOIN' || prevPhase === 'JOIN_POOL') &&
        state.phase === 'SHOOTER_TURN'
      ) {
        soundEngine.playWhistle();
      }

      if (state.phase !== 'RESOLVING') {
        setShowBanner(false);
      }

      prevPhaseRef.current = state.phase;
      setGameState(state);
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  // Sunucu deadline'ına göre akıcı geri sayım ve son 3 saniye tık sesi
  useEffect(() => {
    const phase = gameState?.phase;
    const deadline = gameState?.deadline;

    if ((phase !== 'SHOOTER_TURN' && phase !== 'JOIN_POOL') || !deadline) {
      setRemainingMs(null);
      lastTickSecRef.current = null;
      return;
    }

    const updateCountdown = () => {
      const estimatedServerNow = Date.now() + serverOffsetRef.current;
      const left = Math.max(0, deadline - estimatedServerNow);
      setRemainingMs(left);

      if (phase === 'SHOOTER_TURN') {
        const sec = Math.ceil(left / 1000);
        if (sec >= 1 && sec <= 3 && sec !== lastTickSecRef.current) {
          lastTickSecRef.current = sec;
          soundEngine.playTick();
        }
      }
    };

    updateCountdown();
    const id = setInterval(updateCountdown, 75);
    return () => clearInterval(id);
  }, [gameState?.phase, gameState?.deadline]);

  const handleToggleAudio = useCallback(async () => {
    const next = !audioEnabled;
    await soundEngine.setEnabled(next);
    setAudioEnabled(next);
  }, [audioEnabled]);

  const handleShotStart = useCallback(() => {
    setShowBanner(false);
    soundEngine.playKick();
  }, []);

  const handleShotImpact = useCallback((result) => {
    if (!result) return;
    setShowBanner(true);
    if (result.outcome === 'GOAL') {
      soundEngine.playGoal();
    } else {
      soundEngine.playSave(result.saveType === 'PARRY');
    }
  }, []);

  const totalTimerMs =
    gameState?.phase === 'JOIN_POOL'
      ? 5000
      : (gameState?.publicSettings?.shotDurationSec || 10) * 1000;

  return (
    <div className={`display-root ${transparent ? 'is-transparent' : ''}`}>
      <StadiumCanvas
        gameState={gameState}
        transparent={transparent}
        onShotStart={handleShotStart}
        onShotImpact={handleShotImpact}
      />

      <BroadcastHud
        gameState={gameState}
        connected={connected}
        transparent={transparent}
        audioEnabled={audioEnabled}
        onToggleAudio={handleToggleAudio}
        remainingMs={remainingMs}
        totalTimerMs={totalTimerMs}
        showBanner={showBanner}
      />
    </div>
  );
}
