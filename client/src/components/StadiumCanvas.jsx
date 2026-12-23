import React, { useEffect, useRef } from 'react';
import { loadOptionalAssets } from '../lib/assetConfig.js';

const NET_COLS = 18;
const NET_ROWS = 9;

function getZoneNormalized(zone) {
  const col = (zone - 1) % 3;
  const row = zone <= 3 ? 0 : 1;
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

function createCrowdFigures(count = 260) {
  const dots = [];
  const palette = [
    '#e2e8f0',
    '#94a3b8',
    '#38bdf8',
    '#f87171',
    '#facc15',
    '#4ade80',
    '#c084fc',
    '#fb923c',
  ];
  for (let i = 0; i < count; i++) {
    dots.push({
      x: Math.random(),
      row: Math.floor(Math.random() * 5),
      color: palette[i % palette.length],
      phase: Math.random() * Math.PI * 2,
      isFlash: i % 23 === 0,
    });
  }
  return dots;
}

export default function StadiumCanvas({
  gameState,
  transparent = false,
  localDiveZone = 5,
  onShotKick,
  onShotImpact,
}) {
  const canvasRef = useRef(null);
  const stateRef = useRef(gameState);
  const diveRef = useRef(localDiveZone);
  const callbacksRef = useRef({ onShotKick, onShotImpact });
  const assetsRef = useRef({ stadium: null, ball: null, keeper: null });

  stateRef.current = gameState;
  diveRef.current = localDiveZone;
  callbacksRef.current = { onShotKick, onShotImpact };

  useEffect(() => {
    let active = true;
    loadOptionalAssets().then((loaded) => {
      if (active) assetsRef.current = loaded;
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const crowd = createCrowdFigures(260);
    const netNodes = createNetNodes();
    const particles = [];

    const anim = {
      time: 0,
      lastShotStartedAt: 0,
      shot: null, // { data, elapsedSec, runupSec, flightSec, kicked, impacted }
      diveZone: 5,
      diveStartSec: -1,
      shake: 0,
      zoom: 1,
    };

    const spawnParticles = (x, y, count, kind = 'droplet') => {
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI * 0.9 + Math.random() * Math.PI * 0.8;
        const speed = 75 + Math.random() * 200;
        particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 40,
          life: 0,
          maxLife: 0.4 + Math.random() * 0.4,
          size: kind === 'turf' ? 2.5 + Math.random() * 3.2 : 1.7 + Math.random() * 2.2,
          color:
            kind === 'turf'
              ? Math.random() > 0.4
                ? 'rgba(34, 197, 94, 0.85)'
                : 'rgba(15, 72, 40, 0.9)'
              : 'rgba(224, 242, 254, 0.88)',
        });
      }
    };

    const impulseNet = (nx, ny, strength = 26) => {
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
          const fx =
            -kSpring * n.ox +
            kNeighbor *
              (netNodes[r][c - 1].ox +
                netNodes[r][c + 1].ox +
                netNodes[r - 1][c].ox +
                netNodes[r + 1][c].ox -
                4 * n.ox);
          const fy =
            -kSpring * n.oy +
            kNeighbor *
              (netNodes[r][c - 1].oy +
                netNodes[r][c + 1].oy +
                netNodes[r - 1][c].oy +
                netNodes[r + 1][c].oy -
                4 * n.oy);
          n.vx = (n.vx + fx * dt) * damping;
          n.vy = (n.vy + fy * dt) * damping;
        }
      }

      for (let r = 1; r < NET_ROWS; r++) {
        for (let c = 1; c < NET_COLS; c++) {
          netNodes[r][c].ox += netNodes[r][c].vx * dt;
          netNodes[r][c].oy += netNodes[r][c].vy * dt;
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
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let rafId = 0;
    let prevTs = performance.now();

    const drawNightStadium = (w, h, horizonY, time) => {
      const customStadium = assetsRef.current.stadium;
      if (customStadium) {
        const scale = Math.max(w / customStadium.width, h / customStadium.height);
        const dw = customStadium.width * scale;
        const dh = customStadium.height * scale;
        ctx.drawImage(customStadium, (w - dw) / 2, (h - dh) / 2, dw, dh);
        return;
      }

      // 1) Derin Gece Derbisi Gökyüzü + Avrupa Arenası Çatı Kemeri
      const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 30);
      sky.addColorStop(0, '#030712');
      sky.addColorStop(0.55, '#08142b');
      sky.addColorStop(1, '#0f2447');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, horizonY + 30);

      // Kavisli modern Avrupa stadyumu çatı kemeri
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.16)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, horizonY * 0.42);
      ctx.quadraticCurveTo(w * 0.5, horizonY * 0.08, w, horizonY * 0.42);
      ctx.stroke();

      // Çatı altı mimari LED şerit parıltısı
      const roofGlow = ctx.createLinearGradient(0, horizonY * 0.16, 0, horizonY * 0.46);
      roofGlow.addColorStop(0, 'rgba(56, 189, 248, 0.12)');
      roofGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = roofGlow;
      ctx.beginPath();
      ctx.moveTo(0, horizonY * 0.42);
      ctx.quadraticCurveTo(w * 0.5, horizonY * 0.08, w, horizonY * 0.42);
      ctx.lineTo(w, horizonY * 0.56);
      ctx.lineTo(0, horizonY * 0.56);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // 4 Açılı Projektör Kulesi & Hacimsel Gece Işık Hüzmeleri
      const drawFloodlight = (cx, cy, targetX) => {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const cone = ctx.createLinearGradient(cx, cy, targetX, h * 0.64);
        cone.addColorStop(0, 'rgba(224, 242, 254, 0.2)');
        cone.addColorStop(0.5, 'rgba(186, 230, 253, 0.05)');
        cone.addColorStop(1, 'rgba(186, 230, 253, 0)');
        ctx.fillStyle = cone;
        ctx.beginPath();
        ctx.moveTo(cx - 18, cy + 8);
        ctx.lineTo(cx + 18, cy + 8);
        ctx.lineTo(targetX + w * 0.18, h * 0.64);
        ctx.lineTo(targetX - w * 0.18, h * 0.64);
        ctx.closePath();
        ctx.fill();

        const halo = ctx.createRadialGradient(cx, cy, 3, cx, cy, w * 0.085);
        halo.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
        halo.addColorStop(0.3, 'rgba(186, 230, 253, 0.3)');
        halo.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cx, cy, w * 0.085, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      };

      drawFloodlight(w * 0.12, horizonY * 0.3, w * 0.34);
      drawFloodlight(w * 0.34, horizonY * 0.18, w * 0.46);
      drawFloodlight(w * 0.66, horizonY * 0.18, w * 0.54);
      drawFloodlight(w * 0.88, horizonY * 0.3, w * 0.66);

      // Kademeli derin lacivert tribünler
      const standTop = horizonY * 0.44;
      const standGrad = ctx.createLinearGradient(0, standTop, 0, horizonY);
      standGrad.addColorStop(0, '#071022');
      standGrad.addColorStop(1, '#0c1b36');
      ctx.fillStyle = standGrad;
      ctx.fillRect(0, standTop, w, horizonY - standTop);

      for (let i = 0; i < 5; i++) {
        const sy = lerp(standTop + 8, horizonY - 24, i / 4.5);
        ctx.strokeStyle = 'rgba(148, 197, 255, 0.06)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, sy);
        ctx.lineTo(w, sy);
        ctx.stroke();
      }

      for (const f of crowd) {
        const fx = f.x * w;
        const fy = lerp(standTop + 12, horizonY - 26, f.row / 4.5);
        if (f.isFlash) {
          const p = Math.sin(time * 2.2 + f.phase);
          if (p > 0.94) {
            ctx.fillStyle = 'rgba(255,255,255,0.85)';
            ctx.beginPath();
            ctx.arc(fx, fy - 4, 3.2, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
        }
        ctx.globalAlpha = 0.24;
        ctx.fillStyle = f.color;
        ctx.beginPath();
        ctx.arc(fx, fy - 5, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Özgün Lacivert/Altın/Zümrüt TV Yayın Saha Kenarı LED Panosu
      const boardH = Math.max(20, h * 0.036);
      const boardY = horizonY - boardH;
      const boardGrad = ctx.createLinearGradient(0, boardY, 0, horizonY);
      boardGrad.addColorStop(0, '#071329');
      boardGrad.addColorStop(1, '#0b1e3d');
      ctx.fillStyle = boardGrad;
      ctx.fillRect(0, boardY, w, boardH);

      const stripGrad = ctx.createLinearGradient(0, 0, w, 0);
      stripGrad.addColorStop(0, 'rgba(16, 185, 129, 0.5)');
      stripGrad.addColorStop(0.5, 'rgba(251, 191, 36, 0.65)');
      stripGrad.addColorStop(1, 'rgba(56, 189, 248, 0.5)');
      ctx.fillStyle = stripGrad;
      ctx.fillRect(0, boardY, w, 2);

      ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
      ctx.font = `700 ${Math.round(boardH * 0.52)}px "Barlow Condensed", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const adItems = ['GECE DERBİSİ', 'CANLI PENALTI ARENA', 'KICK LIVE', 'GECE DERBİSİ'];
      for (let i = 0; i < adItems.length; i++) {
        ctx.fillText(adItems[i], (w / adItems.length) * (i + 0.5), boardY + boardH * 0.55);
      }

      // Islak biçilmiş koyu zümrüt gece çimi + projektör parlaklığı
      const pitchGrad = ctx.createLinearGradient(0, horizonY, 0, h);
      pitchGrad.addColorStop(0, '#0a3a24');
      pitchGrad.addColorStop(0.45, '#105434');
      pitchGrad.addColorStop(1, '#08331f');
      ctx.fillStyle = pitchGrad;
      ctx.fillRect(0, horizonY, w, h - horizonY);

      const stripeCount = 9;
      for (let i = 0; i < stripeCount; i++) {
        const y0 = lerp(horizonY, h, Math.pow(i / stripeCount, 1.48));
        const y1 = lerp(horizonY, h, Math.pow((i + 1) / stripeCount, 1.48));
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.038)' : 'rgba(0,0,0,0.075)';
        ctx.fillRect(0, y0, w, y1 - y0);
      }

      const turfSheen = ctx.createRadialGradient(
        w * 0.5,
        horizonY + (h - horizonY) * 0.25,
        24,
        w * 0.5,
        horizonY + (h - horizonY) * 0.36,
        w * 0.48
      );
      turfSheen.addColorStop(0, 'rgba(52, 211, 153, 0.11)');
      turfSheen.addColorStop(1, 'rgba(52, 211, 153, 0)');
      ctx.fillStyle = turfSheen;
      ctx.fillRect(0, horizonY, w, h - horizonY);
    };

    const drawPitchLines = (w, h, goal, spotY, isTransparent) => {
      if (isTransparent) {
        const patch = ctx.createRadialGradient(
          w * 0.5,
          goal.bottomY + 18,
          20,
          w * 0.5,
          goal.bottomY + 28,
          goal.width * 0.72
        );
        patch.addColorStop(0, 'rgba(17, 71, 40, 0.75)');
        patch.addColorStop(1, 'rgba(17, 71, 40, 0)');
        ctx.fillStyle = patch;
        ctx.beginPath();
        ctx.ellipse(w * 0.5, goal.bottomY + 24, goal.width * 0.78, h * 0.08, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.lineWidth = Math.max(2, w * 0.0024);

      // Kale çizgisi
      ctx.beginPath();
      ctx.moveTo(isTransparent ? goal.left - 70 : 0, goal.bottomY);
      ctx.lineTo(isTransparent ? goal.right + 70 : w, goal.bottomY);
      ctx.stroke();

      if (!isTransparent) {
        // Altıpas
        const sixTop = goal.width * 0.66;
        const sixBot = goal.width * 0.86;
        const sixY = lerp(goal.bottomY, h, 0.24);
        ctx.beginPath();
        ctx.moveTo(w * 0.5 - sixTop, goal.bottomY);
        ctx.lineTo(w * 0.5 - sixBot, sixY);
        ctx.lineTo(w * 0.5 + sixBot, sixY);
        ctx.lineTo(w * 0.5 + sixTop, goal.bottomY);
        ctx.stroke();

        // Ceza sahası
        const boxTop = goal.width * 1.1;
        const boxBot = w * 0.62;
        ctx.beginPath();
        ctx.moveTo(w * 0.5 - boxTop, goal.bottomY);
        ctx.lineTo(w * 0.5 - boxBot, h * 0.96);
        ctx.moveTo(w * 0.5 + boxTop, goal.bottomY);
        ctx.lineTo(w * 0.5 + boxBot, h * 0.96);
        ctx.stroke();
      }

      // Penaltı noktası
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(w * 0.5, spotY + 4, 8, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const drawGoalAndGrid = (goal, state, shotObj) => {
      const { left, right, topY, bottomY, width, height } = goal;
      const depthX = width * 0.085;
      const depthY = height * 0.14;
      const backLeft = left + depthX;
      const backRight = right - depthX;
      const backTopY = topY + depthY;
      const backBottomY = bottomY - depthY * 0.35;

      // Kale içi hafif gölge
      const inner = ctx.createLinearGradient(0, topY, 0, bottomY);
      inner.addColorStop(0, 'rgba(5, 10, 18, 0.45)');
      inner.addColorStop(1, 'rgba(6, 26, 16, 0.22)');
      ctx.fillStyle = inner;
      ctx.fillRect(left, topY, width, height);

      // Spring-mass file ağı
      ctx.save();
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.32)';
      ctx.lineWidth = 1.1;

      const pt = (r, c) => ({
        x: lerp(backLeft, backRight, c / NET_COLS) + netNodes[r][c].ox,
        y: lerp(backTopY, backBottomY, r / NET_ROWS) + netNodes[r][c].oy,
      });

      for (let r = 0; r <= NET_ROWS; r++) {
        ctx.beginPath();
        for (let c = 0; c <= NET_COLS; c++) {
          const p = pt(r, c);
          if (c === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
      for (let c = 0; c <= NET_COLS; c++) {
        ctx.beginPath();
        for (let r = 0; r <= NET_ROWS; r++) {
          const p = pt(r, c);
          if (r === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }

      // Yan ve üst file
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.22)';
      for (let r = 0; r <= NET_ROWS; r++) {
        const v = r / NET_ROWS;
        ctx.beginPath();
        ctx.moveTo(left, lerp(topY, bottomY, v));
        ctx.lineTo(backLeft, lerp(backTopY, backBottomY, v));
        ctx.moveTo(right, lerp(topY, bottomY, v));
        ctx.lineTo(backRight, lerp(backTopY, backBottomY, v));
        ctx.stroke();
      }
      for (let c = 0; c <= NET_COLS; c += 2) {
        const u = c / NET_COLS;
        ctx.beginPath();
        ctx.moveTo(lerp(left, right, u), topY);
        ctx.lineTo(lerp(backLeft, backRight, u), backTopY);
        ctx.stroke();
      }
      ctx.restore();

      // Özgün TV Yayın Taktik Telemetri 1–6 Kale Bölgeleri
      const phase = state?.phase || 'IDLE';
      const showGrid =
        phase === 'KEEPER_PICK' ||
        phase === 'SHOOTER_TURN' ||
        phase === 'RUNUP' ||
        phase === 'RESOLVING';

      if (showGrid) {
        const cellW = width / 3;
        const cellH = height / 2;
        const isDimmed = phase === 'RUNUP' || phase === 'KEEPER_PICK';
        const result = phase === 'RESOLVING' ? state?.lastResult : null;

        ctx.save();
        // İnce buz mavisi/beyaz yayın taktik çizgileri
        ctx.strokeStyle = isDimmed
          ? 'rgba(148, 197, 255, 0.16)'
          : 'rgba(226, 232, 240, 0.34)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(left + cellW, topY + 6);
        ctx.lineTo(left + cellW, bottomY - 6);
        ctx.moveTo(left + cellW * 2, topY + 6);
        ctx.lineTo(left + cellW * 2, bottomY - 6);
        ctx.moveTo(left + 6, topY + cellH);
        ctx.lineTo(right - 6, topY + cellH);
        ctx.stroke();

        for (let z = 1; z <= 6; z++) {
          const col = (z - 1) % 3;
          const row = z <= 3 ? 0 : 1;
          const cx = left + col * cellW;
          const cy = topY + row * cellH;
          const midX = cx + cellW * 0.5;
          const midY = cy + cellH * 0.5;

          if (result && result.shotZone === z) {
            const rad = Math.max(cellW, cellH) * 0.65;
            const glow = ctx.createRadialGradient(midX, midY, 6, midX, midY, rad);
            if (result.outcome === 'GOAL') {
              glow.addColorStop(0, 'rgba(52, 211, 153, 0.5)');
              glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
            } else {
              glow.addColorStop(0, 'rgba(56, 189, 248, 0.5)');
              glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
            }
            ctx.fillStyle = glow;
            ctx.fillRect(cx + 2, cy + 2, cellW - 4, cellH - 4);
          }

          // Modern cam rozet içinde rakamlar (1–6)
          const badgeR = Math.min(cellW, cellH) * 0.24;
          ctx.fillStyle =
            result && result.shotZone === z
              ? result.outcome === 'GOAL'
                ? 'rgba(16, 185, 129, 0.85)'
                : 'rgba(56, 189, 248, 0.85)'
              : isDimmed
                ? 'rgba(7, 15, 30, 0.35)'
                : 'rgba(7, 15, 30, 0.62)';
          ctx.strokeStyle =
            result && result.shotZone === z
              ? '#ffffff'
              : isDimmed
                ? 'rgba(148, 197, 255, 0.16)'
                : 'rgba(251, 191, 36, 0.55)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(midX, midY, badgeR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          const numSize = Math.round(badgeR * 1.28);
          ctx.font = `800 ${numSize}px "Barlow Condensed", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle =
            result && result.shotZone === z
              ? '#ffffff'
              : isDimmed
                ? 'rgba(226, 232, 240, 0.35)'
                : '#fbbf24';
          ctx.fillText(String(z), midX, midY + 1);
        }
        ctx.restore();
      }

      // Metalik beyaz kale direkleri
      const postW = Math.max(8, width * 0.019);
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.beginPath();
      ctx.ellipse(left, bottomY + 3, postW * 1.4, postW * 0.55, 0, 0, Math.PI * 2);
      ctx.ellipse(right, bottomY + 3, postW * 1.4, postW * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();

      const drawPost = (x, y, pw, ph, horizontal) => {
        const g = horizontal
          ? ctx.createLinearGradient(0, y, 0, y + ph)
          : ctx.createLinearGradient(x, 0, x + pw, 0);
        g.addColorStop(0, '#cbd5e1');
        g.addColorStop(0.4, '#ffffff');
        g.addColorStop(1, '#64748b');
        ctx.fillStyle = g;
        ctx.fillRect(x, y, pw, ph);
      };

      drawPost(left - postW / 2, topY - postW / 2, postW, height + postW / 2, false);
      drawPost(right - postW / 2, topY - postW / 2, postW, height + postW / 2, false);
      drawPost(left - postW / 2, topY - postW / 2, width + postW, postW, true);
    };

    const drawGoalkeeper = (goal, time, phase, diveZone, diveProgress) => {
      const baseX = (goal.left + goal.right) * 0.5;
      const baseY = goal.bottomY + 4;
      const scale = goal.height / 210;

      let x = baseX + Math.sin(time * 2.6) * 5 * scale;
      let y = baseY - Math.abs(Math.sin(time * 5.2)) * 3 * scale;
      let bodyAngle = Math.sin(time * 2.6) * 0.035;
      let leftArm = -0.92 + Math.sin(time * 3.4) * 0.08;
      let rightArm = 0.92 - Math.sin(time * 3.4) * 0.08;
      let legSpread = 0.28 + Math.abs(Math.sin(time * 5.2)) * 0.04;
      let crouch = 7 * scale;
      let shadowScale = 1;

      if ((phase === 'RUNUP' || phase === 'RESOLVING') && diveProgress > 0) {
        const { nx, ny, col, row } = getZoneNormalized(diveZone);
        const targetX = lerp(goal.left, goal.right, nx);
        const targetY = lerp(goal.topY, goal.bottomY, ny);
        const diveT = easeOutCubic(diveProgress);
        const dir = col === 0 ? -1 : col === 2 ? 1 : 0;

        if (dir !== 0) {
          x = lerp(baseX, targetX - dir * 16 * scale, diveT);
          y =
            row === 0
              ? lerp(baseY, targetY + 34 * scale, diveT)
              : lerp(baseY, goal.bottomY + 8 * scale, diveT);
          bodyAngle = lerp(0, row === 0 ? dir * 1.15 : dir * 1.38, diveT);
          leftArm = dir < 0 ? lerp(-0.9, -2.75, diveT) : lerp(-0.9, -2.3, diveT);
          rightArm = dir > 0 ? lerp(0.9, 2.75, diveT) : lerp(0.9, 2.3, diveT);
          legSpread = lerp(0.28, 0.14, diveT);
          crouch = 0;
          shadowScale = lerp(1, 1.45, diveT);
        } else if (row === 0) {
          // Üst Orta (2) sıçrama
          const jump = Math.sin(clamp01(diveProgress) * Math.PI * 0.78);
          x = baseX;
          y = baseY - jump * 48 * scale;
          leftArm = lerp(-0.9, -2.85, diveT);
          rightArm = lerp(0.9, 2.85, diveT);
          crouch = 0;
          shadowScale = 1 - jump * 0.25;
        } else {
          // Alt Orta (5) kapanma
          x = baseX;
          y = baseY + 4 * scale * diveT;
          crouch = lerp(7, 22, diveT) * scale;
          leftArm = lerp(-0.9, -0.5, diveT);
          rightArm = lerp(0.9, 0.5, diveT);
          legSpread = lerp(0.28, 0.42, diveT);
        }
      }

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

      // Gölge
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.beginPath();
      ctx.ellipse(x, goal.bottomY + 6, 28 * scale * shadowScale, 7 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(x, y - 48 * scale + crouch * 0.55);
      ctx.rotate(bodyAngle);

      const limb = (x1, y1, x2, y2, wPx, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = wPx;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };

      const hipY = 14 * scale;
      const footY = 48 * scale - crouch * 0.55;
      const lxFoot = -Math.sin(legSpread) * 44 * scale;
      const rxFoot = Math.sin(legSpread) * 44 * scale;

      // Siyah şort & çorap
      limb(-6 * scale, hipY, lxFoot * 0.55, lerp(hipY, footY, 0.52), 11 * scale, '#111827');
      limb(6 * scale, hipY, rxFoot * 0.55, lerp(hipY, footY, 0.52), 11 * scale, '#111827');
      limb(lxFoot * 0.55, lerp(hipY, footY, 0.52), lxFoot, footY, 7.5 * scale, '#1f2937');
      limb(rxFoot * 0.55, lerp(hipY, footY, 0.52), rxFoot, footY, 7.5 * scale, '#1f2937');

      // Krampon
      ctx.fillStyle = '#090d16';
      ctx.beginPath();
      ctx.ellipse(lxFoot - 2 * scale, footY + 1, 7.5 * scale, 4 * scale, 0, 0, Math.PI * 2);
      ctx.ellipse(rxFoot + 2 * scale, footY + 1, 7.5 * scale, 4 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Özgün Buz Mavisi / Lacivert Modern Kaleci Forması + Beyaz/Altın Eldivenler
      const torso = ctx.createLinearGradient(-15 * scale, -22 * scale, 15 * scale, 16 * scale);
      torso.addColorStop(0, '#38bdf8');
      torso.addColorStop(0.55, '#0284c7');
      torso.addColorStop(1, '#0c4a6e');
      ctx.fillStyle = torso;
      ctx.beginPath();
      ctx.roundRect(-14 * scale, -22 * scale, 28 * scale, 37 * scale, 8 * scale);
      ctx.fill();

      ctx.fillStyle = '#09111f';
      ctx.beginPath();
      ctx.roundRect(-13.5 * scale, 10 * scale, 27 * scale, 11 * scale, 3 * scale);
      ctx.fill();

      const shY = -17 * scale;
      const armLen = 31 * scale;
      const lx = -12 * scale + Math.sin(leftArm) * armLen;
      const ly = shY + Math.cos(leftArm) * armLen;
      const rx = 12 * scale + Math.sin(rightArm) * armLen;
      const ry = shY + Math.cos(rightArm) * armLen;

      limb(-12 * scale, shY, lx, ly, 7.5 * scale, '#0284c7');
      limb(12 * scale, shY, rx, ry, 7.5 * scale, '#38bdf8');

      const drawGlove = (gx, gy) => {
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2 * scale;
        ctx.beginPath();
        ctx.arc(gx, gy, 6.5 * scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      };
      drawGlove(lx, ly);
      drawGlove(rx, ry);

      // Baş
      ctx.fillStyle = '#e5b899';
      ctx.fillRect(-3.5 * scale, -27 * scale, 7 * scale, 6 * scale);
      ctx.fillStyle = '#f1c7a9';
      ctx.beginPath();
      ctx.arc(0, -34 * scale, 9.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(0, -36 * scale, 9.6 * scale, Math.PI * 1.05, Math.PI * 1.95);
      ctx.closePath();
      ctx.fill();

      ctx.restore();
    };

    /**
     * Arkadan Görünen Atıcı Karakteri (Penaltı Noktası + Koşu + Şut + İsim Etiketi)
     */
    const drawShooterBehind = (w, h, spotY, state, shotObj, time) => {
      const phase = state?.phase;
      if (
        phase !== 'KEEPER_PICK' &&
        phase !== 'SHOOTER_TURN' &&
        phase !== 'RUNUP' &&
        phase !== 'RESOLVING'
      ) {
        return;
      }

      const shooterName =
        shotObj?.data?.shooter || state?.currentShooter || state?.lastResult?.shooter;
      const jerseyColor =
        shotObj?.data?.shooterColor ||
        state?.currentShooterColor ||
        state?.lastResult?.shooterColor ||
        '#38bdf8';

      if (!shooterName) return;

      const scale = Math.max(0.75, Math.min(1.2, h / 720));
      const startX = w * 0.5 - 64 * scale;
      const startY = spotY + 72 * scale;
      const kickX = w * 0.5 - 16 * scale;
      const kickY = spotY + 12 * scale;

      let sx = startX;
      let sy = startY;
      let stride = Math.sin(time * 2.4) * 0.06;
      let kickSwing = 0;

      if (shotObj) {
        const runT = clamp01(shotObj.elapsedSec / shotObj.runupSec);
        const eased = easeInOutQuad(runT);
        sx = lerp(startX, kickX, eased);
        sy = lerp(startY, kickY, eased);

        if (runT < 1) {
          stride = Math.sin(runT * Math.PI * 5) * 0.42;
        } else {
          const followT = clamp01((shotObj.elapsedSec - shotObj.runupSec) / 0.35);
          kickSwing = Math.sin(followT * Math.PI) * 0.7;
          stride = 0.12;
        }
      }

      // Zemin gölgesi
      ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
      ctx.beginPath();
      ctx.ellipse(sx, sy + 6 * scale, 26 * scale, 8 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(sx, sy - 66 * scale);

      const limb = (x1, y1, x2, y2, wPx, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = wPx;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };

      // Sol destek bacağı & sağ şut bacağı
      const hipY = 18 * scale;
      const leftFootX = -11 * scale - stride * 14 * scale;
      const leftFootY = 66 * scale - Math.abs(stride) * 8 * scale;
      const rightFootX = 12 * scale + stride * 16 * scale + kickSwing * 22 * scale;
      const rightFootY = 66 * scale - kickSwing * 24 * scale;

      // Siyah şort & çorap
      limb(-8 * scale, hipY, leftFootX * 0.65, lerp(hipY, leftFootY, 0.52), 14 * scale, '#111827');
      limb(8 * scale, hipY, rightFootX * 0.65, lerp(hipY, rightFootY, 0.52), 14 * scale, '#111827');
      limb(leftFootX * 0.65, lerp(hipY, leftFootY, 0.52), leftFootX, leftFootY, 9.5 * scale, '#1f2937');
      limb(rightFootX * 0.65, lerp(hipY, rightFootY, 0.52), rightFootX, rightFootY, 9.5 * scale, '#1f2937');

      // Kramponlar
      ctx.fillStyle = '#090d16';
      ctx.beginPath();
      ctx.ellipse(leftFootX, leftFootY + 2 * scale, 9 * scale, 5 * scale, 0, 0, Math.PI * 2);
      ctx.ellipse(rightFootX, rightFootY + 2 * scale, 9 * scale, 5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Forma (Oyuncunun renk rozetiyle eşleşen forma!)
      ctx.fillStyle = jerseyColor;
      ctx.beginPath();
      ctx.roundRect(-20 * scale, -28 * scale, 40 * scale, 48 * scale, 10 * scale);
      ctx.fill();

      // Sırt numarası "10" detayı
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.font = `800 ${Math.round(18 * scale)}px "Barlow Condensed", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('10', 0, -4 * scale);

      ctx.fillStyle = '#09111f';
      ctx.beginPath();
      ctx.roundRect(-19 * scale, 14 * scale, 38 * scale, 14 * scale, 4 * scale);
      ctx.fill();

      // Kollar
      limb(-18 * scale, -20 * scale, -30 * scale - kickSwing * 10 * scale, 6 * scale - stride * 12 * scale, 9.5 * scale, jerseyColor);
      limb(18 * scale, -20 * scale, 30 * scale + kickSwing * 8 * scale, 6 * scale + stride * 12 * scale, 9.5 * scale, jerseyColor);

      // Baş (arkadan görünüm)
      ctx.fillStyle = '#e5b899';
      ctx.fillRect(-5 * scale, -35 * scale, 10 * scale, 8 * scale);
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(0, -44 * scale, 13 * scale, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Özgün TV Yayın Oyuncu Etiketi (sol kenar renk şeritli cam kart)
      ctx.save();
      ctx.font = `700 ${Math.round(14 * scale)}px "Barlow Condensed", sans-serif`;
      const displayTag = shooterName.toUpperCase();
      const textW = ctx.measureText(displayTag).width;
      const padX = 12 * scale;
      const pillW = textW + padX * 2 + 10 * scale;
      const pillH = 28 * scale;
      const pillX = sx - 40 * scale - pillW;
      const pillY = sy - 88 * scale;

      ctx.fillStyle = 'rgba(7, 15, 30, 0.9)';
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.25)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = jerseyColor;
      ctx.fillRect(pillX, pillY, 4 * scale, pillH);

      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(displayTag, pillX + 12 * scale, pillY + pillH * 0.5 + 0.5);
      ctx.restore();
    };

    const drawMatchBall = (x, y, radius, spinAngle, groundY) => {
      const hAbove = Math.max(0, groundY - y);
      const shadowAlpha = Math.max(0.12, 0.5 - hAbove / 320);
      ctx.fillStyle = `rgba(0, 0, 0, ${shadowAlpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(
        x,
        groundY + 3,
        radius * (1.05 + hAbove / 260),
        radius * 0.36 * (1 + hAbove / 360),
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();

      const customBall = assetsRef.current.ball;
      if (customBall) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(spinAngle);
        ctx.drawImage(customBall, -radius, -radius, radius * 2, radius * 2);
        ctx.restore();
        return;
      }

      ctx.save();
      ctx.translate(x, y);
      const grad = ctx.createRadialGradient(-radius * 0.34, -radius * 0.36, radius * 0.1, 0, 0, radius);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.6, '#e2e8f0');
      grad.addColorStop(1, '#475569');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.clip();
      ctx.rotate(spinAngle);
      ctx.fillStyle = '#0f172a';
      const drawPent = (px, py, pr) => {
        ctx.beginPath();
        for (let i = 0; i < 5; i++) {
          const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
          if (i === 0) ctx.moveTo(px + Math.cos(a) * pr, py + Math.sin(a) * pr);
          else ctx.lineTo(px + Math.cos(a) * pr, py + Math.sin(a) * pr);
        }
        ctx.closePath();
        ctx.fill();
      };
      drawPent(0, 0, radius * 0.35);
      for (let i = 0; i < 5; i++) {
        const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
        drawPent(Math.cos(a) * radius * 0.85, Math.sin(a) * radius * 0.85, radius * 0.28);
      }
      ctx.restore();
    };

    const renderFrame = (now) => {
      const dt = Math.min(0.05, (now - prevTs) / 1000);
      prevTs = now;
      anim.time += dt;

      const state = stateRef.current;
      const phase = state?.phase || 'IDLE';

      // Yeni şut (RUNUP) başladıysa animasyonu kur
      if (
        (phase === 'RUNUP' || phase === 'RESOLVING') &&
        state?.activeShot?.startedAt &&
        state.activeShot.startedAt !== anim.lastShotStartedAt
      ) {
        anim.lastShotStartedAt = state.activeShot.startedAt;
        anim.shot = {
          data: state.activeShot,
          elapsedSec: 0,
          runupSec: (state.activeShot.runupMs || 760) / 1000,
          flightSec: (state.activeShot.flightMs || 580) / 1000,
          kicked: false,
          impacted: false,
        };
        anim.diveStartSec = -1;
      } else if (phase !== 'RUNUP' && phase !== 'RESOLVING') {
        anim.shot = null;
        anim.diveStartSec = -1;
      }

      // Kaleci atlayışı yalnızca RUNUP (topa vuruş anında) ve RESOLVING sırasında oynatılır
      const targetDive =
        phase === 'RESOLVING' && state?.lastResult?.keeperZone
          ? state.lastResult.keeperZone
          : phase === 'RUNUP'
            ? state?.activeShot?.keeperZone || state?.keeperDiveZone || 5
            : 5;

      if (phase === 'RUNUP' || phase === 'RESOLVING') {
        anim.diveZone = targetDive;
      } else {
        anim.diveZone = 5;
      }

      if (anim.shot) {
        anim.shot.elapsedSec += dt;
      }

      const targetZoom = anim.shot && anim.shot.kicked ? 1.035 : 1.0;
      anim.zoom = lerp(anim.zoom, targetZoom, Math.min(1, dt * 4));
      anim.shake *= Math.exp(-9.5 * dt);
      if (anim.shake < 0.15) anim.shake = 0;

      updateNetPhysics(dt);

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const sx = anim.shake ? (Math.random() - 0.5) * 2 * anim.shake : 0;
      const sy = anim.shake ? (Math.random() - 0.5) * 2 * anim.shake : 0;
      ctx.translate(w * 0.5 + sx, h * 0.48 + sy);
      ctx.scale(anim.zoom, anim.zoom);
      ctx.translate(-w * 0.5, -h * 0.48);

      const horizonY = h * 0.43;
      const goalW = Math.min(w * 0.52, h * 0.8);
      const goalH = goalW * 0.375;
      const goalBottomY = horizonY + h * 0.11;
      const goal = {
        left: (w - goalW) * 0.5,
        right: (w + goalW) * 0.5,
        topY: goalBottomY - goalH,
        bottomY: goalBottomY,
        width: goalW,
        height: goalH,
      };
      const spotY = h * 0.8;

      if (!transparent) {
        drawNightStadium(w, h, horizonY, anim.time);
      }

      drawPitchLines(w, h, goal, spotY, transparent);
      drawGoalAndGrid(goal, state, anim.shot);

      // Kaleci dalışı şut vuruş anından hemen önce başlar ve topun uçuşuyla senkron uçar
      let diveProgress = 0;
      if (anim.shot) {
        const diveTriggerSec = Math.max(0.15, anim.shot.runupSec - 0.08);
        if (anim.shot.elapsedSec >= diveTriggerSec) {
          diveProgress = clamp01((anim.shot.elapsedSec - diveTriggerSec) / 0.46);
        }
      }
      drawGoalkeeper(goal, anim.time, phase, anim.diveZone, diveProgress);

      // Top fiziği
      let ballX = w * 0.5;
      let ballY = spotY - 12;
      let ballGroundY = spotY;
      let ballR = Math.max(14, w * 0.017);
      let ballSpin = 0;

      if (anim.shot) {
        const { runupSec, flightSec, data } = anim.shot;
        const { nx, ny, col, row } = getZoneNormalized(data.shotZone);
        const targetX = lerp(goal.left, goal.right, nx);
        const targetY = lerp(goal.topY, goal.bottomY, ny);

        if (anim.shot.elapsedSec >= runupSec) {
          if (!anim.shot.kicked) {
            anim.shot.kicked = true;
            if (typeof callbacksRef.current.onShotKick === 'function') {
              callbacksRef.current.onShotKick(data);
            }
          }

          const flightElapsed = anim.shot.elapsedSec - runupSec;
          const tRaw = flightElapsed / flightSec;

          if (tRaw <= 1) {
            const t = clamp01(tRaw);
            const easeT = 1 - Math.pow(1 - t, 1.3);
            const curveDir = col === 0 ? -1 : col === 2 ? 1 : 0.2;
            const curveAmp = row === 0 ? goalW * 0.07 : goalW * 0.028;

            ballX = lerp(w * 0.5, targetX, easeT) + Math.sin(t * Math.PI) * curveAmp * curveDir;
            ballGroundY = lerp(spotY, goal.bottomY, easeT);
            ballY =
              row === 0
                ? lerp(spotY - 12, targetY, easeT) - Math.sin(t * Math.PI) * (goalH * 0.3)
                : lerp(spotY - 12, targetY, easeT) - Math.abs(Math.sin(t * Math.PI * 2)) * (1 - t) * 16;
            ballR = lerp(Math.max(14, w * 0.017), Math.max(8.5, w * 0.0095), easeT);
            ballSpin = t * (curveDir >= 0 ? 11 : -11);
          } else {
            const afterT = flightElapsed - flightSec;
            const outcome =
              state?.lastResult?.outcome ||
              (anim.diveZone === data.shotZone ? 'SAVE' : 'GOAL');

            if (!anim.shot.impacted) {
              anim.shot.impacted = true;
              anim.shake = outcome === 'GOAL' ? 6.5 : 8;
              if (outcome === 'GOAL') {
                impulseNet(nx, ny, 28);
                spawnParticles(targetX, targetY, 12, 'droplet');
              } else {
                spawnParticles(targetX, targetY, 18, 'droplet');
                spawnParticles(targetX, goal.bottomY, 10, 'turf');
              }
              if (typeof callbacksRef.current.onShotImpact === 'function') {
                callbacksRef.current.onShotImpact({ outcome });
              }
            }

            ballR = Math.max(8.5, w * 0.0095);
            if (outcome === 'GOAL') {
              const settle = easeOutCubic(afterT / 0.7);
              const bounce = Math.abs(Math.sin(afterT * 7.5)) * Math.exp(-afterT * 3.8) * 16;
              ballX = targetX + (col === 0 ? 6 : col === 2 ? -6 : 0) * settle;
              ballGroundY = goal.bottomY - 6;
              ballY = lerp(targetY, goal.bottomY - ballR - 4, settle) - bounce;
              ballSpin = 11 + afterT * 3;
            } else {
              const deflectDir = col === 0 ? -1 : col === 2 ? 1 : 1;
              ballX = targetX + deflectDir * 210 * afterT;
              ballGroundY = lerp(goal.bottomY, spotY * 0.9, clamp01(afterT * 0.8));
              let rawY = targetY - 135 * afterT + 0.5 * 520 * afterT * afterT;
              if (rawY > ballGroundY - ballR) rawY = ballGroundY - ballR;
              ballY = rawY;
              ballSpin = deflectDir * (12 + afterT * 14);
            }
          }
        }
      }

      drawMatchBall(ballX, ballY, ballR, ballSpin, ballGroundY);
      drawShooterBehind(w, h, spotY, state, anim.shot, anim.time);

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          particles.splice(i, 1);
          continue;
        }
        p.vy += 420 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        ctx.globalAlpha = 1 - p.life / p.maxLife;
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
      ro.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [transparent]);

  return <canvas ref={canvasRef} className="stadium-canvas" />;
}
