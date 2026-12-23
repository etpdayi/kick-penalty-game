import React, { useEffect, useRef } from 'react';
import { loadOptionalAssets } from '../lib/assetConfig.js';

const NET_COLS = 18;
const NET_ROWS = 9;

// Kale içi 1-6 normalize koordinatları (x: 0..1 sol->sağ, y: 0..1 üst->alt)
function getZoneNormalized(zone) {
  const col = (zone - 1) % 3; // 0, 1, 2
  const row = zone <= 3 ? 0 : 1; // 0 üst, 1 alt
  const xMap = [0.17, 0.5, 0.83];
  const yMap = [0.27, 0.74];
  return { nx: xMap[col], ny: yMap[row], col, row };
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp01(t) {
  return Math.max(0, Math.min(1, t));
}

function easeOutCubic(t) {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutQuad(t) {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function createNetNodes() {
  const nodes = [];
  for (let r = 0; r <= NET_ROWS; r++) {
    const row = [];
    for (let c = 0; c <= NET_COLS; c++) {
      row.push({
        ox: 0,
        oy: 0,
        vx: 0,
        vy: 0,
        pinned: r === 0 || c === 0 || c === NET_COLS || r === NET_ROWS,
      });
    }
    nodes.push(row);
  }
  return nodes;
}

function createCrowdDots(count = 280) {
  const dots = [];
  const palette = [
    'rgba(226,232,240,0.22)',
    'rgba(148,163,184,0.2)',
    'rgba(56,189,248,0.18)',
    'rgba(248,113,113,0.17)',
    'rgba(250,204,21,0.16)',
    'rgba(74,222,128,0.15)',
  ];
  for (let i = 0; i < count; i++) {
    dots.push({
      x: Math.random(),
      y: Math.random(),
      r: 2.2 + Math.random() * 4.2,
      color: palette[i % palette.length],
      phase: Math.random() * Math.PI * 2,
      flashSpeed: 0.4 + Math.random() * 2.2,
      isFlash: i % 19 === 0,
    });
  }
  return dots;
}

export default function StadiumCanvas({
  gameState,
  transparent = false,
  onShotStart,
  onShotImpact,
}) {
  const canvasRef = useRef(null);
  const stateRef = useRef(gameState);
  const callbacksRef = useRef({ onShotStart, onShotImpact });
  const assetsRef = useRef({ stadium: null, ball: null, keeper: null });

  stateRef.current = gameState;
  callbacksRef.current = { onShotStart, onShotImpact };

  useEffect(() => {
    let active = true;
    loadOptionalAssets().then((loaded) => {
      if (active) {
        assetsRef.current = loaded;
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const crowdDots = createCrowdDots(300);
    const netNodes = createNetNodes();
    const particles = [];

    // Animasyon durumu
    const anim = {
      lastResolvedAt: 0,
      activeShot: null, // { result, elapsed, impactTriggered, impactTime, duration }
      shakeIntensity: 0,
      cameraZoom: 1,
      time: 0,
    };

    const spawnParticles = (x, y, count, kind = 'droplet') => {
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI * 0.9 + Math.random() * Math.PI * 0.8;
        const speed = 70 + Math.random() * 210;
        particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 40,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.4,
          size: kind === 'turf' ? 2.5 + Math.random() * 3.5 : 1.6 + Math.random() * 2.4,
          color:
            kind === 'turf'
              ? Math.random() > 0.4
                ? 'rgba(34, 197, 94, 0.85)'
                : 'rgba(15, 72, 40, 0.9)'
              : 'rgba(224, 242, 254, 0.85)',
        });
      }
    };

    const impulseNet = (nx, ny, strength = 22) => {
      const targetC = Math.round(clamp01(nx) * NET_COLS);
      const targetR = Math.round(clamp01(ny) * NET_ROWS);
      for (let r = 0; r <= NET_ROWS; r++) {
        for (let c = 0; c <= NET_COLS; c++) {
          const node = netNodes[r][c];
          if (node.pinned) continue;
          const dist = Math.hypot(c - targetC, r - targetR);
          if (dist < 5.5) {
            const falloff = Math.cos((dist / 5.5) * (Math.PI / 2));
            node.vx += (c - targetC) * 4.5 * falloff;
            node.vy += (r - targetR) * 3.5 * falloff - strength * 0.55 * falloff;
            node.oy -= strength * 0.35 * falloff;
          }
        }
      }
    };

    const updateNetPhysics = (dt) => {
      const kSpring = 46;
      const kNeighbor = 18;
      const damping = Math.exp(-5.4 * dt);

      for (let r = 1; r < NET_ROWS; r++) {
        for (let c = 1; c < NET_COLS; c++) {
          const n = netNodes[r][c];
          let fx = -kSpring * n.ox;
          let fy = -kSpring * n.oy;

          const left = netNodes[r][c - 1];
          const right = netNodes[r][c + 1];
          const up = netNodes[r - 1][c];
          const down = netNodes[r + 1][c];

          fx += kNeighbor * (left.ox + right.ox + up.ox + down.ox - 4 * n.ox);
          fy += kNeighbor * (left.oy + right.oy + up.oy + down.oy - 4 * n.oy);

          n.vx = (n.vx + fx * dt) * damping;
          n.vy = (n.vy + fy * dt) * damping;
        }
      }

      for (let r = 1; r < NET_ROWS; r++) {
        for (let c = 1; c < NET_COLS; c++) {
          const n = netNodes[r][c];
          n.ox += n.vx * dt;
          n.oy += n.vy * dt;
        }
      }
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    };

    resize();
    window.addEventListener('resize', resize);

    let rafId = 0;
    let prevTs = performance.now();

    const drawNightStadium = (w, h, horizonY, time) => {
      const customStadium = assetsRef.current.stadium;
      if (customStadium) {
        const scale = Math.max(w / customStadium.width, h / customStadium.height);
        const dw = customStadium.width * scale;
        const dh = customStadium.height * scale;
        ctx.drawImage(customStadium, (w - dw) / 2, (h - dh) / 2, dw, dh);
        // Hafif gece kontrast katmanı
        const overlay = ctx.createLinearGradient(0, 0, 0, h);
        overlay.addColorStop(0, 'rgba(4, 10, 22, 0.35)');
        overlay.addColorStop(0.55, 'rgba(4, 10, 22, 0.12)');
        overlay.addColorStop(1, 'rgba(4, 10, 22, 0.42)');
        ctx.fillStyle = overlay;
        ctx.fillRect(0, 0, w, h);
        return;
      }

      // 1) Gece Gökyüzü
      const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 40);
      sky.addColorStop(0, '#040915');
      sky.addColorStop(0.55, '#0b1830');
      sky.addColorStop(1, '#14294a');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, horizonY + 40);

      // 2) Stadyum Çatı & Üst/Alt Tribün Silüetleri
      const standTop = horizonY * 0.28;
      const standGrad = ctx.createLinearGradient(0, standTop, 0, horizonY);
      standGrad.addColorStop(0, '#070f1e');
      standGrad.addColorStop(0.45, '#0c172b');
      standGrad.addColorStop(1, '#101e36');
      ctx.fillStyle = standGrad;
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(0, standTop + 26);
      ctx.quadraticCurveTo(w * 0.5, standTop - 22, w, standTop + 26);
      ctx.lineTo(w, horizonY);
      ctx.closePath();
      ctx.fill();

      // Tribün kat ayırıcı kiriş
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, horizonY * 0.66);
      ctx.quadraticCurveTo(w * 0.5, horizonY * 0.6, w, horizonY * 0.66);
      ctx.stroke();

      // Bokeh dolu tribün noktaları & hafif flaşlar
      for (const dot of crowdDots) {
        const dx = dot.x * w;
        const dy = lerp(standTop + 24, horizonY - 14, dot.y);
        if (dot.isFlash) {
          const pulse = Math.max(0, Math.sin(time * dot.flashSpeed + dot.phase));
          if (pulse > 0.92) {
            ctx.fillStyle = `rgba(255, 255, 255, ${(pulse - 0.92) * 8})`;
            ctx.beginPath();
            ctx.arc(dx, dy, dot.r * 1.4, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
        }
        ctx.fillStyle = dot.color;
        ctx.beginPath();
        ctx.arc(dx, dy, dot.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3) 4 Projektör Kulesi & Hacimsel Işık Hüzmeleri
      const floodlights = [
        { x: w * 0.14, y: horizonY * 0.16, tx: w * 0.36, ty: h * 0.62 },
        { x: w * 0.32, y: horizonY * 0.1, tx: w * 0.46, ty: h * 0.56 },
        { x: w * 0.68, y: horizonY * 0.1, tx: w * 0.54, ty: h * 0.56 },
        { x: w * 0.86, y: horizonY * 0.16, tx: w * 0.64, ty: h * 0.62 },
      ];

      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (const fl of floodlights) {
        // Işık hüzmesi konisi
        const cone = ctx.createLinearGradient(fl.x, fl.y, fl.tx, fl.ty);
        cone.addColorStop(0, 'rgba(219, 234, 254, 0.24)');
        cone.addColorStop(0.55, 'rgba(186, 230, 253, 0.06)');
        cone.addColorStop(1, 'rgba(186, 230, 253, 0)');
        ctx.fillStyle = cone;
        ctx.beginPath();
        ctx.moveTo(fl.x - 12, fl.y);
        ctx.lineTo(fl.x + 12, fl.y);
        ctx.lineTo(fl.tx + w * 0.16, fl.ty);
        ctx.lineTo(fl.tx - w * 0.16, fl.ty);
        ctx.closePath();
        ctx.fill();

        // Projektör halosu
        const halo = ctx.createRadialGradient(fl.x, fl.y, 2, fl.x, fl.y, w * 0.085);
        halo.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
        halo.addColorStop(0.22, 'rgba(219, 234, 254, 0.45)');
        halo.addColorStop(1, 'rgba(147, 197, 253, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(fl.x, fl.y, w * 0.085, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Hafif stadyum maç sisi
      const mist = ctx.createLinearGradient(0, horizonY - 50, 0, horizonY + 35);
      mist.addColorStop(0, 'rgba(186, 230, 253, 0)');
      mist.addColorStop(0.5, 'rgba(148, 197, 255, 0.14)');
      mist.addColorStop(1, 'rgba(15, 30, 50, 0)');
      ctx.fillStyle = mist;
      ctx.fillRect(0, horizonY - 50, w, 85);

      // Sade koyu TV yayın reklam panosu şeridi (saha kenarı)
      const boardH = Math.max(16, h * 0.032);
      const boardY = horizonY - boardH;
      const boardGrad = ctx.createLinearGradient(0, boardY, 0, horizonY);
      boardGrad.addColorStop(0, '#091529');
      boardGrad.addColorStop(1, '#0d2240');
      ctx.fillStyle = boardGrad;
      ctx.fillRect(0, boardY, w, boardH);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, boardY);
      ctx.lineTo(w, boardY);
      ctx.stroke();

      // Pano üstünde sade spor yayını şerit vurgusu
      ctx.fillStyle = 'rgba(226, 232, 240, 0.25)';
      ctx.font = `700 ${Math.round(boardH * 0.56)}px "Barlow Condensed", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labels = ['KICK LIVE STADYUMU', 'PENALTI ARENA', 'CANLI YAYIN', 'KICK LIVE STADYUMU'];
      for (let i = 0; i < labels.length; i++) {
        ctx.fillText(labels[i], (w / labels.length) * (i + 0.5), boardY + boardH * 0.54);
      }

      // 4) Islak Biçilmiş Gece Çimi (Perspektif Şeritler)
      const pitchGrad = ctx.createLinearGradient(0, horizonY, 0, h);
      pitchGrad.addColorStop(0, '#0d3b23');
      pitchGrad.addColorStop(0.42, '#135431');
      pitchGrad.addColorStop(1, '#0c3b22');
      ctx.fillStyle = pitchGrad;
      ctx.fillRect(0, horizonY, w, h - horizonY);

      // Yatay çim şeritleri (perspektif aralıklı)
      const stripeCount = 9;
      for (let i = 0; i < stripeCount; i++) {
        const t0 = Math.pow(i / stripeCount, 1.55);
        const t1 = Math.pow((i + 1) / stripeCount, 1.55);
        const y0 = lerp(horizonY, h, t0);
        const y1 = lerp(horizonY, h, t1);
        if (i % 2 === 0) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.036)';
          ctx.fillRect(0, y0, w, y1 - y0);
        } else {
          ctx.fillStyle = 'rgba(0, 0, 0, 0.07)';
          ctx.fillRect(0, y0, w, y1 - y0);
        }
      }

      // Projektörlerin ıslak çimdeki yumuşak yansıması
      const turfSheen = ctx.createRadialGradient(
        w * 0.5,
        horizonY + (h - horizonY) * 0.25,
        20,
        w * 0.5,
        horizonY + (h - horizonY) * 0.35,
        w * 0.52
      );
      turfSheen.addColorStop(0, 'rgba(134, 239, 172, 0.11)');
      turfSheen.addColorStop(1, 'rgba(134, 239, 172, 0)');
      ctx.fillStyle = turfSheen;
      ctx.fillRect(0, horizonY, w, h - horizonY);
    };

    const drawPitchMarkings = (w, h, goal, spotY, isTransparent) => {
      if (isTransparent) {
        // OBS şeffaf modda sadece kale ve penaltı noktası altında yumuşak zemin gölgesi
        const patchGrad = ctx.createRadialGradient(
          w * 0.5,
          goal.bottomY + 14,
          20,
          w * 0.5,
          goal.bottomY + 32,
          goal.width * 0.72
        );
        patchGrad.addColorStop(0, 'rgba(12, 54, 30, 0.72)');
        patchGrad.addColorStop(0.65, 'rgba(9, 40, 23, 0.32)');
        patchGrad.addColorStop(1, 'rgba(9, 40, 23, 0)');
        ctx.fillStyle = patchGrad;
        ctx.beginPath();
        ctx.ellipse(w * 0.5, goal.bottomY + 24, goal.width * 0.75, h * 0.08, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.save();
      ctx.strokeStyle = isTransparent
        ? 'rgba(255, 255, 255, 0.62)'
        : 'rgba(241, 245, 249, 0.72)';
      ctx.lineWidth = Math.max(2, w * 0.0022);
      ctx.lineCap = 'round';

      // Kale çizgisi
      ctx.beginPath();
      ctx.moveTo(isTransparent ? goal.left - 70 : 0, goal.bottomY);
      ctx.lineTo(isTransparent ? goal.right + 70 : w, goal.bottomY);
      ctx.stroke();

      if (!isTransparent) {
        // 6 pas (altıpas) kutusu perspektif
        const sixTopHalf = goal.width * 0.68;
        const sixBotHalf = goal.width * 0.88;
        const sixBotY = lerp(goal.bottomY, h, 0.25);
        ctx.beginPath();
        ctx.moveTo(w * 0.5 - sixTopHalf, goal.bottomY);
        ctx.lineTo(w * 0.5 - sixBotHalf, sixBotY);
        ctx.lineTo(w * 0.5 + sixBotHalf, sixBotY);
        ctx.lineTo(w * 0.5 + sixTopHalf, goal.bottomY);
        ctx.stroke();

        // 18 pas (ceza sahası) kenar çizgileri
        const boxTopHalf = goal.width * 1.12;
        const boxBotHalf = w * 0.64;
        ctx.beginPath();
        ctx.moveTo(w * 0.5 - boxTopHalf, goal.bottomY);
        ctx.lineTo(w * 0.5 - boxBotHalf, h * 0.96);
        ctx.moveTo(w * 0.5 + boxTopHalf, goal.bottomY);
        ctx.lineTo(w * 0.5 + boxBotHalf, h * 0.96);
        ctx.stroke();
      }

      // Penaltı noktası
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.beginPath();
      ctx.ellipse(w * 0.5, spotY + 4, Math.max(7, w * 0.0075), Math.max(3, w * 0.003), 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const drawGoalAndNet = (w, goal, state, activeShot) => {
      const { left, right, topY, bottomY, width, height } = goal;
      const depthX = width * 0.085;
      const depthY = height * 0.14;

      const backLeft = left + depthX;
      const backRight = right - depthX;
      const backTopY = topY + depthY;
      const backBottomY = bottomY - depthY * 0.35;

      // Kale içi hafif derinlik gölgesi
      const innerShadow = ctx.createLinearGradient(0, topY, 0, bottomY);
      innerShadow.addColorStop(0, 'rgba(3, 8, 18, 0.48)');
      innerShadow.addColorStop(1, 'rgba(4, 18, 12, 0.25)');
      ctx.fillStyle = innerShadow;
      ctx.fillRect(left, topY, width, height);

      // 1) Spring-Mass Arka File Ağı
      ctx.save();
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.34)';
      ctx.lineWidth = 1.15;

      const getBackPoint = (r, c) => {
        const u = c / NET_COLS;
        const v = r / NET_ROWS;
        const node = netNodes[r][c];
        return {
          x: lerp(backLeft, backRight, u) + node.ox,
          y: lerp(backTopY, backBottomY, v) + node.oy,
        };
      };

      // Yatay arka ağ çizgileri
      for (let r = 0; r <= NET_ROWS; r++) {
        ctx.beginPath();
        for (let c = 0; c <= NET_COLS; c++) {
          const p = getBackPoint(r, c);
          if (c === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }

      // Dikey arka ağ çizgileri
      for (let c = 0; c <= NET_COLS; c++) {
        ctx.beginPath();
        for (let r = 0; r <= NET_ROWS; r++) {
          const p = getBackPoint(r, c);
          if (r === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }

      // Sol & Sağ yan fileler + üst tavan filesi
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.24)';
      for (let r = 0; r <= NET_ROWS; r++) {
        const v = r / NET_ROWS;
        const fy = lerp(topY, bottomY, v);
        const by = lerp(backTopY, backBottomY, v);
        ctx.beginPath();
        ctx.moveTo(left, fy);
        ctx.lineTo(backLeft, by);
        ctx.moveTo(right, fy);
        ctx.lineTo(backRight, by);
        ctx.stroke();
      }

      for (let c = 0; c <= NET_COLS; c += 2) {
        const u = c / NET_COLS;
        ctx.beginPath();
        ctx.moveTo(lerp(left, right, u), topY);
        ctx.lineTo(lerp(backLeft, backRight, u), backTopY);
        ctx.stroke();
      }

      // Arka destek çubukları
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(left, topY);
      ctx.lineTo(backLeft, backTopY);
      ctx.lineTo(backLeft, backBottomY);
      ctx.moveTo(right, topY);
      ctx.lineTo(backRight, backTopY);
      ctx.lineTo(backRight, backBottomY);
      ctx.stroke();
      ctx.restore();

      // 2) Taktik Analiz 1–6 Kale Bölgeleri
      const cellW = width / 3;
      const cellH = height / 2;
      const timeoutZone = state?.publicSettings?.timeoutZone || 5;
      const result = state?.phase === 'RESOLVING' ? state.lastResult : null;
      const showResultHighlights = Boolean(result && activeShot && activeShot.elapsed > 0.2);

      ctx.save();
      // İnce yarı şeffaf taktik bölme çizgileri
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(left + cellW, topY + 4);
      ctx.lineTo(left + cellW, bottomY - 4);
      ctx.moveTo(left + cellW * 2, topY + 4);
      ctx.lineTo(left + cellW * 2, bottomY - 4);
      ctx.moveTo(left + 4, topY + cellH);
      ctx.lineTo(right - 4, topY + cellH);
      ctx.stroke();
      ctx.setLineDash([]);

      for (let zone = 1; zone <= 6; zone++) {
        const col = (zone - 1) % 3;
        const row = zone <= 3 ? 0 : 1;
        const cx = left + col * cellW;
        const cy = topY + row * cellH;
        const midX = cx + cellW * 0.5;
        const midY = cy + cellH * 0.5;

        // Sonuç anında yumuşak radyal ışık vurguları
        if (showResultHighlights) {
          const isShot = result.shotZone === zone;
          const isKeeper = result.keeperZone === zone;

          if (isShot || isKeeper) {
            const rad = Math.max(cellW, cellH) * 0.62;
            const glow = ctx.createRadialGradient(midX, midY, 6, midX, midY, rad);
            if (isShot && result.outcome === 'GOAL') {
              glow.addColorStop(0, 'rgba(34, 197, 94, 0.44)');
              glow.addColorStop(1, 'rgba(34, 197, 94, 0)');
            } else if (isShot && result.outcome === 'SAVE') {
              glow.addColorStop(0, 'rgba(239, 68, 68, 0.44)');
              glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
            } else if (isKeeper) {
              glow.addColorStop(0, 'rgba(56, 189, 248, 0.34)');
              glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
            }
            ctx.fillStyle = glow;
            ctx.fillRect(cx + 2, cy + 2, cellW - 4, cellH - 4);
          }
        }

        // Modern yarı şeffaf rakamlar (1-6)
        const numSize = Math.round(Math.min(cellW, cellH) * 0.34);
        ctx.font = `700 ${numSize}px "Barlow Condensed", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle =
          showResultHighlights && result.shotZone === zone
            ? 'rgba(255, 255, 255, 0.92)'
            : 'rgba(255, 255, 255, 0.34)';
        ctx.fillText(String(zone), midX, midY - (zone === timeoutZone ? 6 : 0));

        // Varsayılan süre sonu hedef etiketi (5 - Alt Orta veya 2 - Üst Orta)
        if (zone === timeoutZone) {
          const pillW = Math.min(cellW * 0.72, 86);
          const pillH = 18;
          const pillX = midX - pillW / 2;
          const pillY = midY + numSize * 0.46;

          ctx.fillStyle = 'rgba(15, 23, 42, 0.68)';
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(pillX, pillY, pillW, pillH, 4);
          ctx.fill();
          ctx.stroke();

          ctx.font = '600 9.5px "Inter", sans-serif';
          ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
          ctx.fillText('SÜRE SONU', midX, pillY + pillH / 2 + 0.5);
        }
      }
      ctx.restore();

      // 3) Metalik Kale Direkleri & Üst Direk (Parlama + Gölge)
      const postW = Math.max(7, width * 0.017);

      // Zemin gölgesi
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.beginPath();
      ctx.ellipse(left, bottomY + 3, postW * 1.4, postW * 0.55, 0, 0, Math.PI * 2);
      ctx.ellipse(right, bottomY + 3, postW * 1.4, postW * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();

      // Sol direk
      const leftGrad = ctx.createLinearGradient(left - postW / 2, 0, left + postW / 2, 0);
      leftGrad.addColorStop(0, '#cbd5e1');
      leftGrad.addColorStop(0.35, '#ffffff');
      leftGrad.addColorStop(0.75, '#e2e8f0');
      leftGrad.addColorStop(1, '#64748b');
      ctx.fillStyle = leftGrad;
      ctx.fillRect(left - postW / 2, topY - postW / 2, postW, height + postW / 2);

      // Sağ direk
      const rightGrad = ctx.createLinearGradient(right - postW / 2, 0, right + postW / 2, 0);
      rightGrad.addColorStop(0, '#64748b');
      rightGrad.addColorStop(0.28, '#e2e8f0');
      rightGrad.addColorStop(0.65, '#ffffff');
      rightGrad.addColorStop(1, '#cbd5e1');
      ctx.fillStyle = rightGrad;
      ctx.fillRect(right - postW / 2, topY - postW / 2, postW, height + postW / 2);

      // Üst direk (crossbar)
      const crossGrad = ctx.createLinearGradient(0, topY - postW / 2, 0, topY + postW / 2);
      crossGrad.addColorStop(0, '#ffffff');
      crossGrad.addColorStop(0.55, '#e2e8f0');
      crossGrad.addColorStop(1, '#64748b');
      ctx.fillStyle = crossGrad;
      ctx.fillRect(left - postW / 2, topY - postW / 2, width + postW, postW);
    };

    const drawGoalkeeper = (goal, time, activeShot) => {
      const baseX = (goal.left + goal.right) * 0.5;
      const baseY = goal.bottomY + 2;
      const scale = goal.height / 215;

      // Varsayılan bekleme duruşu (nefes alma + hafif sağa-sola sekme)
      let x = baseX + Math.sin(time * 2.5) * 7 * scale;
      let y = baseY - Math.abs(Math.sin(time * 5.0)) * 3.5 * scale;
      let bodyAngle = Math.sin(time * 2.5) * 0.04;
      let leftArmAngle = -0.85 + Math.sin(time * 3.2) * 0.08;
      let rightArmAngle = 0.85 - Math.sin(time * 3.2) * 0.08;
      let legSpread = 0.24 + Math.abs(Math.sin(time * 5.0)) * 0.05;
      let crouch = 6 * scale + Math.sin(time * 5.0) * 2.2 * scale;
      let groundShadowScale = 1;

      if (activeShot && activeShot.result?.keeperZone) {
        const kz = activeShot.result.keeperZone;
        const { nx, ny, col, row } = getZoneNormalized(kz);
        const targetX = lerp(goal.left, goal.right, nx);
        const targetY = lerp(goal.topY, goal.bottomY, ny);

        // Kaleci şutun hemen başında reaksiyon verip dalışa geçer
        const diveT = easeOutCubic((activeShot.elapsed - 0.06) / 0.56);
        // İniş fazı
        const landT = clamp01((activeShot.elapsed - 0.85) / 0.45);

        const dir = col === 0 ? -1 : col === 2 ? 1 : 0;

        if (dir !== 0) {
          // Yan köşelere tam uzanarak dalış
          const divePeakX = lerp(baseX, targetX - dir * 18 * scale, diveT);
          const divePeakY =
            row === 0
              ? lerp(baseY, targetY + 32 * scale, diveT)
              : lerp(baseY, goal.bottomY + 6 * scale, diveT);

          x = divePeakX;
          y = lerp(divePeakY, goal.bottomY + 10 * scale, easeInOutQuad(landT));

          const maxAngle = row === 0 ? dir * 1.18 : dir * 1.38;
          bodyAngle = lerp(0, maxAngle, diveT);
          leftArmAngle = dir < 0 ? lerp(-0.85, -2.75, diveT) : lerp(-0.85, -2.35, diveT);
          rightArmAngle = dir > 0 ? lerp(0.85, 2.75, diveT) : lerp(0.85, 2.35, diveT);
          legSpread = lerp(0.25, 0.14, diveT);
          crouch = 0;
          groundShadowScale = lerp(1, 1.45, diveT);
        } else {
          // Orta sütun (2: Üst Orta sıçrama, 5: Alt Orta çökme/kapanma)
          x = baseX;
          if (row === 0) {
            const jump = Math.sin(clamp01((activeShot.elapsed - 0.06) / 0.8) * Math.PI);
            y = baseY - jump * 46 * scale;
            leftArmAngle = lerp(-0.85, -2.85, diveT);
            rightArmAngle = lerp(0.85, 2.85, diveT);
            crouch = 0;
            groundShadowScale = 1 - jump * 0.25;
          } else {
            y = baseY + 6 * scale * diveT;
            crouch = lerp(6, 24, diveT) * scale;
            leftArmAngle = lerp(-0.85, -0.45, diveT);
            rightArmAngle = lerp(0.85, 0.45, diveT);
            legSpread = lerp(0.24, 0.42, diveT);
          }
        }
      }

      // Özel kaleci görseli yüklüyse onu çiz
      const customKeeper = assetsRef.current.keeper;
      if (customKeeper) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(bodyAngle * 0.7);
        const kh = 115 * scale;
        const kw = (customKeeper.width / customKeeper.height) * kh;
        ctx.drawImage(customKeeper, -kw / 2, -kh, kw, kh);
        ctx.restore();
        return;
      }

      // Zemin gölgesi
      ctx.save();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.beginPath();
      ctx.ellipse(
        x,
        goal.bottomY + 6,
        28 * scale * groundShadowScale,
        7 * scale,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(x, y - 48 * scale + crouch * 0.55);
      ctx.rotate(bodyAngle);

      const limb = (x1, y1, x2, y2, widthPx, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = widthPx;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };

      // Bacaklar & şort & çorap & krampon
      const hipY = 14 * scale;
      const footY = 48 * scale - crouch * 0.55;
      const leftFootX = -Math.sin(legSpread) * 44 * scale;
      const rightFootX = Math.sin(legSpread) * 44 * scale;

      // Şort / üst bacak
      limb(-6 * scale, hipY, leftFootX * 0.55, lerp(hipY, footY, 0.52), 11 * scale, '#0f172a');
      limb(6 * scale, hipY, rightFootX * 0.55, lerp(hipY, footY, 0.52), 11 * scale, '#0f172a');

      // Konç / alt bacak
      limb(leftFootX * 0.55, lerp(hipY, footY, 0.52), leftFootX, footY, 7.5 * scale, '#e2e8f0');
      limb(rightFootX * 0.55, lerp(hipY, footY, 0.52), rightFootX, footY, 7.5 * scale, '#e2e8f0');

      // Kramponlar
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.ellipse(leftFootX - 2 * scale, footY + 1, 7.5 * scale, 4 * scale, 0, 0, Math.PI * 2);
      ctx.ellipse(rightFootX + 2 * scale, footY + 1, 7.5 * scale, 4 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Gövde (Modern kaleci forması — koyu zümrüt/amber detaylı)
      const torsoGrad = ctx.createLinearGradient(-15 * scale, -22 * scale, 15 * scale, 16 * scale);
      torsoGrad.addColorStop(0, '#f59e0b');
      torsoGrad.addColorStop(0.55, '#d97706');
      torsoGrad.addColorStop(1, '#92400e');
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.roundRect(-14 * scale, -22 * scale, 28 * scale, 37 * scale, 8 * scale);
      ctx.fill();

      // Forma yaka ve omuz detayı
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.lineWidth = 2 * scale;
      ctx.beginPath();
      ctx.moveTo(-7 * scale, -22 * scale);
      ctx.quadraticCurveTo(0, -16 * scale, 7 * scale, -22 * scale);
      ctx.stroke();

      // Şort beli
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.roundRect(-13.5 * scale, 10 * scale, 27 * scale, 11 * scale, 3 * scale);
      ctx.fill();

      // Kollar & Eldivenler
      const shoulderY = -17 * scale;
      const armLen = 31 * scale;

      const lx = -12 * scale + Math.sin(leftArmAngle) * armLen;
      const ly = shoulderY + Math.cos(leftArmAngle) * armLen;
      const rx = 12 * scale + Math.sin(rightArmAngle) * armLen;
      const ry = shoulderY + Math.cos(rightArmAngle) * armLen;

      limb(-12 * scale, shoulderY, lx, ly, 7.5 * scale, '#d97706');
      limb(12 * scale, shoulderY, rx, ry, 7.5 * scale, '#f59e0b');

      // Kaleci eldivenleri (beyaz/siyah dolgulu)
      const drawGlove = (gx, gy) => {
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.6 * scale;
        ctx.beginPath();
        ctx.arc(gx, gy, 6.2 * scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      };
      drawGlove(lx, ly);
      drawGlove(rx, ry);

      // Boyun & Baş
      ctx.fillStyle = '#e5b899';
      ctx.fillRect(-3.5 * scale, -27 * scale, 7 * scale, 6 * scale);

      const headGrad = ctx.createRadialGradient(
        -2 * scale,
        -36 * scale,
        2 * scale,
        0,
        -34 * scale,
        11 * scale
      );
      headGrad.addColorStop(0, '#f3cfb6');
      headGrad.addColorStop(1, '#c59272');
      ctx.fillStyle = headGrad;
      ctx.beginPath();
      ctx.arc(0, -34 * scale, 9.8 * scale, 0, Math.PI * 2);
      ctx.fill();

      // Saç silüeti
      ctx.fillStyle = '#1e1b18';
      ctx.beginPath();
      ctx.arc(0, -36 * scale, 9.6 * scale, Math.PI * 1.05, Math.PI * 1.95);
      ctx.closePath();
      ctx.fill();

      ctx.restore();
    };

    const drawMatchBall = (x, y, radius, spinAngle, groundY) => {
      // Yerdeki yüksekliğe göre ayrılan & bulanıklaşan gölge
      const heightAboveGround = Math.max(0, groundY - y);
      const shadowAlpha = Math.max(0.12, 0.5 - heightAboveGround / 320);
      const shadowRx = radius * (1.05 + heightAboveGround / 260);
      const shadowRy = radius * 0.36 * (1 + heightAboveGround / 360);

      ctx.save();
      ctx.fillStyle = `rgba(0, 0, 0, ${shadowAlpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(x, groundY + 3, shadowRx, shadowRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const customBall = assetsRef.current.ball;
      if (customBall) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(spinAngle);
        ctx.drawImage(customBall, -radius, -radius, radius * 2, radius * 2);
        ctx.restore();
        return;
      }

      // Prosedürel gerçekçi maç topu (küresel gölge + dönen panel çizgileri)
      ctx.save();
      ctx.translate(x, y);

      // Ana küre
      const grad = ctx.createRadialGradient(
        -radius * 0.34,
        -radius * 0.36,
        radius * 0.1,
        0,
        0,
        radius
      );
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.58, '#e2e8f0');
      grad.addColorStop(0.88, '#94a3b8');
      grad.addColorStop(1, '#334155');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();

      // Dönen modern panel desenleri
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.clip();

      ctx.rotate(spinAngle);
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
      ctx.lineWidth = Math.max(0.8, radius * 0.06);

      // Merkez beşgen
      const drawPentagon = (px, py, pr) => {
        ctx.beginPath();
        for (let i = 0; i < 5; i++) {
          const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
          const vx = px + Math.cos(a) * pr;
          const vy = py + Math.sin(a) * pr;
          if (i === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
        ctx.fill();
      };

      drawPentagon(0, 0, radius * 0.34);
      for (let i = 0; i < 5; i++) {
        const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
        const px = Math.cos(a) * radius * 0.84;
        const py = Math.sin(a) * radius * 0.84;
        drawPentagon(px, py, radius * 0.28);
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * radius * 0.32, Math.sin(a) * radius * 0.32);
        ctx.lineTo(px, py);
        ctx.stroke();
      }

      // Parlama vurgusu
      ctx.rotate(-spinAngle);
      const spec = ctx.createRadialGradient(
        -radius * 0.32,
        -radius * 0.34,
        0,
        -radius * 0.32,
        -radius * 0.34,
        radius * 0.55
      );
      spec.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
      spec.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = spec;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const renderFrame = (now) => {
      const rawDt = Math.min(0.05, (now - prevTs) / 1000);
      prevTs = now;

      const state = stateRef.current;

      // Yeni RESOLVING sonucu geldiyse şut animasyonunu başlat
      if (
        state?.phase === 'RESOLVING' &&
        state?.lastResult?.resolvedAt &&
        state.lastResult.resolvedAt !== anim.lastResolvedAt
      ) {
        anim.lastResolvedAt = state.lastResult.resolvedAt;
        anim.activeShot = {
          result: state.lastResult,
          elapsed: 0,
          impactTime: 0.62,
          impactTriggered: false,
        };
        if (typeof callbacksRef.current.onShotStart === 'function') {
          callbacksRef.current.onShotStart(state.lastResult);
        }
      } else if (state?.phase !== 'RESOLVING') {
        anim.activeShot = null;
      }

      // Temas anında ~0.35 sn ağır çekim vurgu efekti
      let timeScale = 1;
      if (anim.activeShot) {
        const dtImpact = anim.activeShot.elapsed - anim.activeShot.impactTime;
        if (dtImpact >= -0.04 && dtImpact <= 0.31) {
          timeScale = 0.42;
        }
      }

      const dt = rawDt * timeScale;
      anim.time += rawDt;

      if (anim.activeShot) {
        anim.activeShot.elapsed += dt;
      }

      // Kamera hafif yakınlaşma (push-in) ve sarsıntı sönümleme
      const targetZoom = anim.activeShot ? 1.042 : 1.0;
      anim.cameraZoom = lerp(anim.cameraZoom, targetZoom, Math.min(1, rawDt * 3.8));
      anim.shakeIntensity *= Math.exp(-9.5 * rawDt);
      if (anim.shakeIntensity < 0.15) anim.shakeIntensity = 0;

      updateNetPhysics(dt);

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      // Kamera dönüşümü (push-in + screen shake)
      const shakeX = anim.shakeIntensity ? (Math.random() - 0.5) * 2 * anim.shakeIntensity : 0;
      const shakeY = anim.shakeIntensity ? (Math.random() - 0.5) * 2 * anim.shakeIntensity : 0;

      ctx.translate(w * 0.5 + shakeX, h * 0.48 + shakeY);
      ctx.scale(anim.cameraZoom, anim.cameraZoom);
      ctx.translate(-w * 0.5, -h * 0.48);

      // Sahne geometrisi
      const horizonY = h * 0.44;
      const goalW = Math.min(w * 0.44, h * 0.78);
      const goalH = goalW * 0.375;
      const goalBottomY = horizonY + h * 0.105;
      const goal = {
        left: (w - goalW) * 0.5,
        right: (w + goalW) * 0.5,
        topY: goalBottomY - goalH,
        bottomY: goalBottomY,
        width: goalW,
        height: goalH,
      };
      const spotY = h * 0.84;

      if (!transparent) {
        drawNightStadium(w, h, horizonY, anim.time);
      }

      drawPitchMarkings(w, h, goal, spotY, transparent);
      drawGoalAndNet(w, goal, state, anim.activeShot);
      drawGoalkeeper(goal, anim.time, anim.activeShot);

      // Top konumu ve fiziği
      let ballX = w * 0.5;
      let ballY = spotY - 12;
      let ballGroundY = spotY;
      let ballR = Math.max(15, w * 0.0175);
      let ballSpin = 0;

      if (anim.activeShot) {
        const res = anim.activeShot.result;
        const { nx, ny, col, row } = getZoneNormalized(res.shotZone);
        const targetX = lerp(goal.left, goal.right, nx);
        const targetY = lerp(goal.topY, goal.bottomY, ny);
        const tRaw = anim.activeShot.elapsed / anim.activeShot.impactTime;

        if (tRaw <= 1) {
          const t = clamp01(tRaw);
          const easeT = 1 - Math.pow(1 - t, 1.35);

          // Üst köşeler falsolu yükselir; alt köşeler çime yakın sekerek gider
          const curveDir = col === 0 ? -1 : col === 2 ? 1 : 0.25;
          const curveAmp = row === 0 ? goalW * 0.075 : goalW * 0.03;
          const lateralCurve = Math.sin(t * Math.PI) * curveAmp * curveDir;

          ballX = lerp(w * 0.5, targetX, easeT) + lateralCurve;
          ballGroundY = lerp(spotY, goal.bottomY, easeT);

          if (row === 0) {
            // Yüksek falsolu şut
            const arcLift = Math.sin(t * Math.PI) * (goalH * 0.34);
            ballY = lerp(spotY - 12, targetY, easeT) - arcLift;
          } else {
            // Alçak sert şut + çimde hafif sekme
            const bounce = Math.abs(Math.sin(t * Math.PI * 2.1)) * (1 - t) * 18;
            ballY = lerp(spotY - 12, targetY, easeT) - bounce;
          }

          ballR = lerp(Math.max(15, w * 0.0175), Math.max(8.5, w * 0.0095), easeT);
          ballSpin = t * (curveDir >= 0 ? 11 : -11);
        } else {
          // Temas sonrası fizik
          const afterT = anim.activeShot.elapsed - anim.activeShot.impactTime;

          if (!anim.activeShot.impactTriggered) {
            anim.activeShot.impactTriggered = true;
            anim.shakeIntensity = res.outcome === 'GOAL' ? 6.5 : 8.2;

            if (res.outcome === 'GOAL') {
              impulseNet(nx, ny, 28);
              spawnParticles(targetX, targetY, 12, 'droplet');
            } else {
              spawnParticles(targetX, targetY, 18, 'droplet');
              spawnParticles(targetX, goal.bottomY, 10, 'turf');
            }

            if (typeof callbacksRef.current.onShotImpact === 'function') {
              callbacksRef.current.onShotImpact(res);
            }
          }

          ballR = Math.max(8.5, w * 0.0095);

          if (res.outcome === 'GOAL') {
            // Ağlara takılıp yumuşakça zemine düşen top
            const settle = easeOutCubic(afterT / 0.75);
            const bounce = Math.abs(Math.sin(afterT * 7.5)) * Math.exp(-afterT * 3.8) * 18;
            ballX = targetX + (col === 0 ? 6 : col === 2 ? -6 : 0) * settle;
            ballGroundY = goal.bottomY - 6;
            ballY = lerp(targetY, goal.bottomY - ballR - 4, settle) - bounce;
            ballSpin = 11 + afterT * 3;
          } else {
            // Kurtarış veya %50 çelme sonrası yön değiştirip sekerek uzaklaşan top
            const deflectDir =
              col === 0 ? -1 : col === 2 ? 1 : Math.sin(res.resolvedAt) >= 0 ? 1 : -1;
            const isParry = res.saveType === 'PARRY';
            const vx = deflectDir * (isParry ? 280 : 170);
            const vy = isParry ? -190 : -110;
            const g = 520;

            ballX = targetX + vx * afterT;
            ballGroundY = lerp(goal.bottomY, spotY * 0.92, clamp01(afterT * 0.75));
            let rawY = targetY + vy * afterT + 0.5 * g * afterT * afterT;
            if (rawY > ballGroundY - ballR) {
              const overshoot = rawY - (ballGroundY - ballR);
              rawY = ballGroundY - ballR - Math.abs(Math.sin(overshoot * 0.05)) * 26 * Math.exp(-afterT * 1.8);
            }
            ballY = rawY;
            ballR = lerp(Math.max(8.5, w * 0.0095), Math.max(12.5, w * 0.0135), clamp01(afterT * 0.8));
            ballSpin = deflectDir * (12 + afterT * 16);
          }
        }
      }

      drawMatchBall(ballX, ballY, ballR, ballSpin, ballGroundY);

      // Parçacıklar (çim & su damlacıkları)
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life += rawDt;
        if (p.life >= p.maxLife) {
          particles.splice(i, 1);
          continue;
        }
        p.vy += 420 * rawDt;
        p.x += p.vx * rawDt;
        p.y += p.vy * rawDt;
        const alpha = 1 - p.life / p.maxLife;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      ctx.restore();
      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [transparent]);

  return <canvas ref={canvasRef} className="stadium-canvas" />;
}
