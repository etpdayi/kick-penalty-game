import React, { useEffect, useRef } from 'react';
import { loadOptionalAssets } from '../lib/assetConfig.js';

/* =====================================================================
   GERÇEKÇİ GECE STADYUMU — PROSEDÜREL CANVAS SAHNESİ
   - Statik katmanlar (gökyüzü, tribün, pano, çim, çizgiler, kale gölgeleri)
     her boyut değişiminde bir kez önbelleğe çizilir (yüksek performans).
   - Kaleci ve atıcı: eklemli iskelet + gölgeli kapsül uzuvlar.
   - Kale: silindirik direkler, elmas örgülü yay-kütle file, arka destek boruları.
   ===================================================================== */

const NET_COLS = 36;
const NET_ROWS = 12;
const LIGHT = { x: -0.55, y: -0.83 };

const SKIN_TONES = ['#f1c9a8', '#e3b08b', '#cf9670', '#a8724d', '#7b5136'];
const HAIR_TONES = ['#1b1410', '#2b1d14', '#4a3222', '#0e0e10', '#6b4a2e'];

/* ----------------------------- Yardımcılar ----------------------------- */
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
function easeOutQuad(t) {
  const x = clamp01(t);
  return 1 - (1 - x) * (1 - x);
}
function easeInOutQuad(t) {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}
function midPt(a, b, t = 0.5) {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}
function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let s = seed >>> 0;
  return function rand() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hexToRgb(hex) {
  let h = typeof hex === 'string' ? hex.replace('#', '').trim() : '';
  if (!/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(h)) h = '888888';
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function tone(hex, amt) {
  const [r, g, b] = hexToRgb(hex);
  const target = amt < 0 ? 0 : 255;
  const p = Math.min(1, Math.abs(amt));
  return `rgb(${Math.round(r + (target - r) * p)},${Math.round(g + (target - g) * p)},${Math.round(
    b + (target - b) * p
  )})`;
}
function shades(hex, light = 0.28, dark = 0.45) {
  return [tone(hex, light), tone(hex, 0), tone(hex, -dark)];
}
function lerpPose(a, b, t) {
  if (typeof a === 'number' && typeof b === 'number') return lerp(a, b, t);
  if (a && b && typeof a === 'object') {
    const out = {};
    for (const k of Object.keys(a)) {
      out[k] = k in b ? lerpPose(a[k], b[k], t) : a[k];
    }
    return out;
  }
  return t < 0.5 ? a : b;
}

function getZoneNormalized(zone) {
  const z = Number(zone) || 5;
  const col = (z - 1) % 3;
  const row = z <= 3 ? 0 : 1;
  const xMap = [0.18, 0.5, 0.82];
  const yMap = [0.28, 0.72];
  return { nx: xMap[col], ny: yMap[row], col, row };
}

/* ------------------------------ Yerleşim ------------------------------ */
function getLayout(w, h) {
  const horizonY = h * 0.43;
  const goalW = Math.min(w * 0.5, h * 0.82);
  const goalH = goalW * 0.333; // 7.32m x 2.44m
  const goalBottomY = horizonY + h * 0.115;
  const goal = {
    left: (w - goalW) * 0.5,
    right: (w + goalW) * 0.5,
    topY: goalBottomY - goalH,
    bottomY: goalBottomY,
    width: goalW,
    height: goalH,
  };
  goal.backLeft = goal.left + goalW * 0.07;
  goal.backRight = goal.right - goalW * 0.07;
  goal.backTopY = goal.topY + goalH * 0.17;
  goal.backBottomY = goal.bottomY - goalH * 0.07;

  const U = goalH / 2.44; // piksel / metre (kale düzlemi)
  return {
    w,
    h,
    horizonY,
    goal,
    U,
    U2: U * 1.35, // atıcı kameraya daha yakın
    spotY: h * 0.8,
    ballX: w * 0.5,
    boardH: Math.max(18, h * 0.034),
  };
}

/* ------------------------- İskelet & Uzuv Çizimi ------------------------- */
function legDrop(p) {
  return (
    0.03 +
    0.45 * Math.cos(p.hip) * (p.thighS ?? 1) +
    0.44 * Math.cos(p.hip + (p.knee ?? 0)) * (p.shinS ?? 1)
  );
}

function solveFigure(pose) {
  const { x, y, rot = 0, U } = pose;
  const ts = pose.torsoScale ?? 1;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const tf = (px, py) => {
    const lx = px * U;
    const ly = py * U;
    return { x: x + lx * c - ly * s, y: y + lx * s + ly * c };
  };

  const neckY = -0.52 * ts;
  const local = {
    pelvis: { x: 0, y: 0 },
    neck: { x: 0, y: neckY },
    head: { x: pose.headX ?? 0, y: neckY - 0.165 },
    shL: { x: -0.19, y: neckY + 0.06 },
    shR: { x: 0.19, y: neckY + 0.06 },
    hipL: { x: -0.094, y: 0.03 },
    hipR: { x: 0.094, y: 0.03 },
  };

  const leg = (hip, p) => {
    const knee = {
      x: hip.x + 0.45 * Math.sin(p.hip),
      y: hip.y + 0.45 * Math.cos(p.hip) * (p.thighS ?? 1),
    };
    const a2 = p.hip + (p.knee ?? 0);
    const ankle = {
      x: knee.x + 0.44 * Math.sin(a2),
      y: knee.y + 0.44 * Math.cos(a2) * (p.shinS ?? 1),
    };
    return { knee, ankle };
  };
  const arm = (sh, p) => {
    const elbow = {
      x: sh.x + 0.29 * Math.sin(p.sh),
      y: sh.y + 0.29 * Math.cos(p.sh) * (p.upS ?? 1),
    };
    const a2 = p.sh + (p.el ?? 0);
    const hand = {
      x: elbow.x + 0.27 * Math.sin(a2),
      y: elbow.y + 0.27 * Math.cos(a2) * (p.foS ?? 1),
    };
    return { elbow, hand };
  };

  const lL = leg(local.hipL, pose.legL);
  const lR = leg(local.hipR, pose.legR);
  const aL = arm(local.shL, pose.armL);
  const aR = arm(local.shR, pose.armR);
  Object.assign(local, {
    kneeL: lL.knee,
    ankleL: lL.ankle,
    kneeR: lR.knee,
    ankleR: lR.ankle,
    elbowL: aL.elbow,
    handL: aL.hand,
    elbowR: aR.elbow,
    handR: aR.hand,
  });

  const J = { local, tf, U, rot };
  for (const k of Object.keys(local)) J[k] = tf(local[k].x, local[k].y);
  return J;
}

function capsule(ctx, a, b, ra, rb, cols) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.6) {
    ctx.fillStyle = cols[1];
    ctx.beginPath();
    ctx.arc(a.x, a.y, Math.max(ra, rb), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const nx = -dy / len;
  const ny = dx / len;
  const r = Math.max(ra, rb);
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  let sx = nx;
  let sy = ny;
  if (nx * LIGHT.x + ny * LIGHT.y < 0) {
    sx = -nx;
    sy = -ny;
  }
  const g = ctx.createLinearGradient(mx + sx * r, my + sy * r, mx - sx * r, my - sy * r);
  g.addColorStop(0, cols[0]);
  g.addColorStop(0.42, cols[1]);
  g.addColorStop(1, cols[2]);
  ctx.fillStyle = g;

  const an = Math.atan2(ny, nx);
  ctx.beginPath();
  ctx.moveTo(a.x + nx * ra, a.y + ny * ra);
  ctx.lineTo(b.x + nx * rb, b.y + ny * rb);
  ctx.arc(b.x, b.y, rb, an, an - Math.PI, true);
  ctx.lineTo(a.x - nx * ra, a.y - ny * ra);
  ctx.arc(a.x, a.y, ra, an + Math.PI, an, true);
  ctx.closePath();
  ctx.fill();
}

function smoothClosedPath(ctx, pts) {
  const n = pts.length;
  ctx.beginPath();
  const m0 = midPt(pts[n - 1], pts[0]);
  ctx.moveTo(m0.x, m0.y);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const nx = pts[(i + 1) % n];
    const m = midPt(p, nx);
    ctx.quadraticCurveTo(p.x, p.y, m.x, m.y);
  }
  ctx.closePath();
}

function softEllipse(ctx, cx, cy, rx, ry, rotation, alpha) {
  if (rx <= 0 || ry <= 0 || alpha <= 0) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.scale(1, ry / rx);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  g.addColorStop(0, `rgba(0,0,0,${alpha})`);
  g.addColorStop(0.55, `rgba(0,0,0,${alpha * 0.6})`);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawFigureShadows(ctx, cx, groundY, U, spread = 1, airborne = 0) {
  const fade = clamp01(1 - airborne / (1.6 * U));
  // Temas gölgesi
  softEllipse(ctx, cx, groundY, 0.36 * U * spread, 0.085 * U, 0, 0.5 * fade);
  // Projektörlerden düşen iki uzun yumuşak gölge
  softEllipse(ctx, cx - 0.35 * U, groundY + 0.28 * U, 0.6 * U, 0.12 * U, -0.95, 0.16 * fade);
  softEllipse(ctx, cx + 0.35 * U, groundY + 0.28 * U, 0.6 * U, 0.12 * U, 0.95, 0.16 * fade);
}

function drawBoot(ctx, knee, ankle, U, accent) {
  const dx = ankle.x - knee.x;
  const dy = ankle.y - knee.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const cx = ankle.x + ux * 0.035 * U;
  const cy = ankle.y + uy * 0.035 * U;
  const lifted = uy < -0.15;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.atan2(uy, ux) - Math.PI / 2);
  const g = ctx.createLinearGradient(-0.07 * U, 0, 0.07 * U, 0);
  g.addColorStop(0, '#3b4150');
  g.addColorStop(0.45, '#15181f');
  g.addColorStop(1, '#050608');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.058 * U, 0.075 * U, 0, 0, Math.PI * 2);
  ctx.fill();

  if (lifted) {
    // Taban & kramponlar
    ctx.fillStyle = '#c9d0da';
    ctx.beginPath();
    ctx.ellipse(0, 0.012 * U, 0.042 * U, 0.06 * U, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7d8693';
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.arc(i * 0.018 * U, 0.03 * U, 0.008 * U, 0, Math.PI * 2);
      ctx.arc(i * 0.018 * U, -0.012 * U, 0.008 * U, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(1, 0.012 * U);
    ctx.beginPath();
    ctx.moveTo(-0.045 * U, -0.01 * U);
    ctx.quadraticCurveTo(0, 0.03 * U, 0.045 * U, -0.01 * U);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGlove(ctx, elbow, hand, U, kit) {
  const dx = hand.x - elbow.x;
  const dy = hand.y - elbow.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const cx = hand.x + ux * 0.05 * U;
  const cy = hand.y + uy * 0.05 * U;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.atan2(uy, ux));
  // Bilek manşeti
  ctx.fillStyle = kit.gloveCuff;
  ctx.beginPath();
  ctx.roundRect(-0.09 * U, -0.055 * U, 0.06 * U, 0.11 * U, 0.02 * U);
  ctx.fill();
  // Avuç
  const g = ctx.createLinearGradient(0, -0.08 * U, 0, 0.08 * U);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.5, kit.glove);
  g.addColorStop(1, tone(kit.glove, -0.35));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(-0.04 * U, -0.075 * U, 0.17 * U, 0.15 * U, 0.05 * U);
  ctx.fill();
  // Parmak ayrımları
  ctx.strokeStyle = 'rgba(0,0,0,0.28)';
  ctx.lineWidth = Math.max(0.8, 0.008 * U);
  ctx.beginPath();
  for (let i = -1; i <= 1; i++) {
    ctx.moveTo(0.06 * U, i * 0.035 * U);
    ctx.lineTo(0.125 * U, i * 0.035 * U);
  }
  ctx.stroke();
  // Başparmak
  ctx.fillStyle = kit.glove;
  ctx.beginPath();
  ctx.ellipse(0.02 * U, -0.08 * U, 0.045 * U, 0.025 * U, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawTorso(ctx, J, kit, view) {
  const { tf, local } = J;
  const ny = local.neck.y;
  const P = (x, y) => tf(x, y);
  const pts = [
    P(-0.11, ny + 0.005),
    P(-0.225, ny + 0.045),
    P(-0.24, ny + 0.14),
    P(-0.205, ny + 0.3),
    P(-0.175, -0.02),
    P(-0.17, 0.06),
    P(0.17, 0.06),
    P(0.175, -0.02),
    P(0.205, ny + 0.3),
    P(0.24, ny + 0.14),
    P(0.225, ny + 0.045),
    P(0.11, ny + 0.005),
  ];

  const a = P(-0.25, ny + 0.2);
  const b = P(0.25, ny + 0.2);
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  g.addColorStop(0, tone(kit.jersey, 0.3));
  g.addColorStop(0.35, kit.jersey);
  g.addColorStop(0.75, tone(kit.jersey, -0.25));
  g.addColorStop(1, tone(kit.jersey, -0.5));
  smoothClosedPath(ctx, pts);
  ctx.fillStyle = g;
  ctx.fill();

  // Dikey ışık-gölge (üst parlak, bel karanlık)
  const t1 = P(0, ny);
  const t2 = P(0, 0.06);
  const vg = ctx.createLinearGradient(t1.x, t1.y, t2.x, t2.y);
  vg.addColorStop(0, 'rgba(255,255,255,0.10)');
  vg.addColorStop(0.6, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.30)');
  ctx.fillStyle = vg;
  ctx.fill();

  ctx.save();
  smoothClosedPath(ctx, pts);
  ctx.clip();

  // Yan paneller (forma kesimi)
  ctx.fillStyle = kit.accent;
  ctx.globalAlpha = 0.85;
  for (const sx of [-1, 1]) {
    const q1 = P(sx * 0.215, ny + 0.12);
    const q2 = P(sx * 0.165, 0.05);
    const q3 = P(sx * 0.19, 0.05);
    const q4 = P(sx * 0.245, ny + 0.12);
    ctx.beginPath();
    ctx.moveTo(q1.x, q1.y);
    ctx.lineTo(q2.x, q2.y);
    ctx.lineTo(q3.x, q3.y);
    ctx.lineTo(q4.x, q4.y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Kumaş kırışıklıkları
  ctx.strokeStyle = 'rgba(0,0,0,0.12)';
  ctx.lineWidth = Math.max(0.8, 0.01 * J.U);
  for (const k of [0.32, 0.45]) {
    const c1 = P(-0.12, ny + k);
    const c2 = P(0.0, ny + k + 0.03);
    const c3 = P(0.13, ny + k - 0.01);
    ctx.beginPath();
    ctx.moveTo(c1.x, c1.y);
    ctx.quadraticCurveTo(c2.x, c2.y, c3.x, c3.y);
    ctx.stroke();
  }
  ctx.restore();

  // Yaka
  const n1 = P(-0.085, ny + 0.01);
  const n2 = P(0, view === 'front' ? ny + 0.085 : ny + 0.035);
  const n3 = P(0.085, ny + 0.01);
  ctx.strokeStyle = kit.accent;
  ctx.lineWidth = Math.max(1.2, 0.02 * J.U);
  ctx.beginPath();
  ctx.moveTo(n1.x, n1.y);
  ctx.quadraticCurveTo(n2.x, n2.y, n3.x, n3.y);
  ctx.stroke();

  if (view === 'front') {
    // Arma
    const crest = P(-0.09, ny + 0.15);
    ctx.fillStyle = kit.accent;
    ctx.beginPath();
    ctx.arc(crest.x, crest.y, 0.026 * J.U, 0, Math.PI * 2);
    ctx.fill();
  } else if (kit.number) {
    // Sırt numarası
    const np = P(0, ny + 0.24);
    ctx.save();
    ctx.translate(np.x, np.y);
    ctx.rotate(J.rot);
    ctx.font = `800 ${Math.round(0.2 * J.U)}px "Barlow Condensed", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(1, 0.012 * J.U);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.strokeText(String(kit.number), 0, 0);
    ctx.fillStyle = kit.numberColor;
    ctx.fillText(String(kit.number), 0, 0);
    ctx.restore();
  }
}

function drawShorts(ctx, J, kit) {
  const { tf } = J;
  const pts = [tf(-0.175, -0.035), tf(0.175, -0.035), tf(0.195, 0.1), tf(-0.195, 0.1)];
  const g = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
  g.addColorStop(0, tone(kit.shorts, 0.25));
  g.addColorStop(0.5, kit.shorts);
  g.addColorStop(1, tone(kit.shorts, -0.45));
  ctx.fillStyle = g;
  smoothClosedPath(ctx, pts);
  ctx.fill();
  // Bel bandı
  const w1 = tf(-0.172, -0.03);
  const w2 = tf(0.172, -0.03);
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = Math.max(1, 0.014 * J.U);
  ctx.beginPath();
  ctx.moveTo(w1.x, w1.y);
  ctx.lineTo(w2.x, w2.y);
  ctx.stroke();
}

function drawHead(ctx, J, kit, view) {
  const U = J.U;
  const hc = J.head;
  ctx.save();
  ctx.translate(hc.x, hc.y);
  ctx.rotate(J.rot);

  // Kulaklar
  ctx.fillStyle = tone(kit.skin, -0.18);
  for (const sx of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(sx * 0.097 * U, 0.012 * U, 0.022 * U, 0.036 * U, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  if (view === 'front') {
    // Saç kütlesi (arka)
    ctx.fillStyle = kit.hair;
    ctx.beginPath();
    ctx.ellipse(0, -0.03 * U, 0.104 * U, 0.106 * U, 0, 0, Math.PI * 2);
    ctx.fill();

    // Yüz
    const fg = ctx.createRadialGradient(-0.03 * U, -0.03 * U, 0.01 * U, 0, 0.01 * U, 0.13 * U);
    fg.addColorStop(0, tone(kit.skin, 0.18));
    fg.addColorStop(0.6, kit.skin);
    fg.addColorStop(1, tone(kit.skin, -0.35));
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.ellipse(0, 0.012 * U, 0.09 * U, 0.112 * U, 0, 0, Math.PI * 2);
    ctx.fill();

    // Saç çizgisi
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0.012 * U, 0.09 * U, 0.112 * U, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = kit.hair;
    ctx.beginPath();
    ctx.ellipse(0, -0.085 * U, 0.12 * U, 0.068 * U, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (U > 45) {
      // Kaşlar, gözler, burun gölgesi, ağız
      ctx.strokeStyle = tone(kit.hair, 0.05);
      ctx.lineWidth = Math.max(1, 0.011 * U);
      ctx.beginPath();
      ctx.moveTo(-0.055 * U, -0.018 * U);
      ctx.lineTo(-0.018 * U, -0.022 * U);
      ctx.moveTo(0.018 * U, -0.022 * U);
      ctx.lineTo(0.055 * U, -0.018 * U);
      ctx.stroke();

      ctx.fillStyle = '#1a120d';
      ctx.beginPath();
      ctx.ellipse(-0.036 * U, 0.004 * U, 0.011 * U, 0.008 * U, 0, 0, Math.PI * 2);
      ctx.ellipse(0.036 * U, 0.004 * U, 0.011 * U, 0.008 * U, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = tone(kit.skin, -0.3);
      ctx.lineWidth = Math.max(0.8, 0.009 * U);
      ctx.beginPath();
      ctx.moveTo(0.004 * U, 0.01 * U);
      ctx.lineTo(0.01 * U, 0.042 * U);
      ctx.stroke();

      ctx.strokeStyle = tone(kit.skin, -0.42);
      ctx.beginPath();
      ctx.moveTo(-0.022 * U, 0.068 * U);
      ctx.quadraticCurveTo(0, 0.074 * U, 0.022 * U, 0.068 * U);
      ctx.stroke();
    }
  } else {
    // Arkadan görünüm: ense derisi + saç
    const sg = ctx.createRadialGradient(-0.02 * U, 0.03 * U, 0.01 * U, 0, 0.02 * U, 0.12 * U);
    sg.addColorStop(0, kit.skin);
    sg.addColorStop(1, tone(kit.skin, -0.35));
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.ellipse(0, 0.012 * U, 0.092 * U, 0.112 * U, 0, 0, Math.PI * 2);
    ctx.fill();

    const hg = ctx.createRadialGradient(-0.03 * U, -0.05 * U, 0.01 * U, 0, -0.01 * U, 0.12 * U);
    hg.addColorStop(0, tone(kit.hair, 0.22));
    hg.addColorStop(0.7, kit.hair);
    hg.addColorStop(1, tone(kit.hair, -0.4));
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.ellipse(0, -0.012 * U, 0.1 * U, 0.104 * U, 0, Math.PI * 0.92, Math.PI * 2.08);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, -0.012 * U, 0.1 * U, 0.075 * U, 0, 0, Math.PI);
    ctx.fill();
  }
  ctx.restore();
}

function drawFigure(ctx, J, kit, view) {
  const U = J.U;
  const skinC = shades(kit.skin, 0.16, 0.38);
  const shortsC = shades(kit.shorts, 0.25, 0.5);
  const sockC = shades(kit.socks, 0.25, 0.45);
  const sleeveC = shades(kit.jersey, 0.26, 0.48);

  // Bacaklar
  for (const side of ['L', 'R']) {
    const hip = J['hip' + side];
    const knee = J['knee' + side];
    const ankle = J['ankle' + side];
    capsule(ctx, midPt(hip, knee, 0.3), knee, 0.074 * U, 0.056 * U, skinC);
    capsule(ctx, midPt(knee, ankle, 0.14), ankle, 0.058 * U, 0.04 * U, sockC);
    // Gerçekçi düz çorap üst şeridi (yuvarlak nokta değil)
    capsule(
      ctx,
      midPt(knee, ankle, 0.13),
      midPt(knee, ankle, 0.19),
      0.06 * U,
      0.058 * U,
      shades(kit.accent, 0.18, 0.45)
    );
    drawBoot(ctx, knee, ankle, U, kit.accent);
  }

  // Şort
  drawShorts(ctx, J, kit);
  for (const side of ['L', 'R']) {
    const hip = J['hip' + side];
    const knee = J['knee' + side];
    capsule(ctx, hip, midPt(hip, knee, 0.42), 0.1 * U, 0.088 * U, shortsC);
  }

  // Gövde
  drawTorso(ctx, J, kit, view);

  // Boyun
  capsule(ctx, J.neck, midPt(J.neck, J.head, 0.55), 0.05 * U, 0.046 * U, skinC);

  // Kollar
  for (const side of ['L', 'R']) {
    const sh = J['sh' + side];
    const el = J['elbow' + side];
    const hd = J['hand' + side];
    capsule(ctx, sh, el, 0.064 * U, 0.05 * U, sleeveC);
    capsule(ctx, el, hd, 0.049 * U, 0.037 * U, kit.longSleeve ? sleeveC : skinC);
    if (kit.gloves) {
      drawGlove(ctx, el, hd, U, kit);
    } else {
      ctx.fillStyle = kit.skin;
      ctx.beginPath();
      ctx.arc(hd.x, hd.y, 0.042 * U, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawHead(ctx, J, kit, view);
}

/* --------------------------- Kaleci Pozları --------------------------- */
const KEEPER_KIT = {
  jersey: '#0ea5e9',
  accent: '#0b3b5c',
  shorts: '#0b1220',
  socks: '#0ea5e9',
  skin: '#e2b08c',
  hair: '#24170f',
  glove: '#f4f7fb',
  gloveCuff: '#f59e0b',
  longSleeve: true,
  gloves: true,
};

function keeperReadyPose(time, active) {
  const sway = active ? Math.sin(time * 1.7) : Math.sin(time * 0.9) * 0.4;
  return {
    rot: sway * 0.028,
    torsoScale: active ? 0.88 : 0.95,
    legL: { hip: active ? -0.42 : -0.16, knee: active ? 0.54 : 0.12, thighS: active ? 0.8 : 0.97, shinS: 0.97 },
    legR: { hip: active ? 0.42 : 0.16, knee: active ? -0.54 : -0.12, thighS: active ? 0.8 : 0.97, shinS: 0.97 },
    armL: { sh: active ? -0.62 : -0.3, el: active ? -0.55 : -0.25 },
    armR: { sh: active ? 0.62 : 0.3, el: active ? 0.55 : 0.25 },
  };
}

function computeKeeperPose(L, time, phase, shot) {
  const { goal, U } = L;
  const groundY = goal.bottomY + 0.05 * U;
  const baseX = (goal.left + goal.right) / 2;
  const active =
    phase === 'KEEPER_PICK' || phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING';

  const ready = keeperReadyPose(time, active);
  const shuffleX = active ? Math.sin(time * 1.6) * 0.12 * U : 0;
  const bounce = active ? Math.abs(Math.sin(time * 4.2)) * 0.025 * U : 0;
  const readyDrop = Math.max(legDrop(ready.legL), legDrop(ready.legR)) + 0.05;
  const readyY = groundY - readyDrop * U - bounce;

  let pose = { ...ready, x: baseX + shuffleX, y: readyY, U };
  let shadowX = pose.x;
  let spread = 1;

  if (shot && shot.data) {
    const trigger = shot.runupSec - 0.06;
    const reachDur = shot.flightSec * 0.92 + 0.06;
    const e = shot.elapsedSec;
    const startX = baseX + shuffleX * 0.3;

    if (e < trigger) {
      // Vuruş öncesi gerilme: hafif çökme
      const pre = clamp01((e - (trigger - 0.25)) / 0.25);
      pose.x = lerp(pose.x, startX, pre);
      pose.y = readyY + pre * 0.03 * U;
    } else {
      const t = (e - trigger) / reachDur;
      const p = easeOutCubic(t);
      const landT = clamp01((e - trigger - reachDur) / 0.45);
      const zone = shot.data.keeperZone || 5;
      const { nx, ny, col, row } = getZoneNormalized(zone);
      const target = {
        x: lerp(goal.left, goal.right, nx),
        y: lerp(goal.topY, goal.bottomY, ny),
      };

      if (col !== 1) {
        // Yan köşeye tam uzanarak dalış
        const dir = col === 0 ? -1 : 1;
        const rotFinal = dir * (row === 0 ? 1.12 : 1.4);
        const reach = 1.12;
        const dv = { x: Math.sin(rotFinal), y: -Math.cos(rotFinal) };
        const pelvisT = {
          x: target.x - dv.x * reach * U,
          y: Math.min(target.y - dv.y * reach * U, groundY - 0.24 * U),
        };

        const diveLegs = {
          legL: { hip: dir > 0 ? -0.22 : -0.08, knee: dir > 0 ? 0.35 : 0.1, thighS: 1, shinS: 1 },
          legR: { hip: dir > 0 ? 0.08 : 0.22, knee: dir > 0 ? -0.1 : -0.35, thighS: 1, shinS: 1 },
        };
        const diveArms = {
          armL: { sh: -2.88, el: 0.06 },
          armR: { sh: 2.88, el: -0.06 },
        };

        pose = {
          ...lerpPose(ready, { ...ready, ...diveLegs, ...diveArms, torsoScale: 1 }, p),
          U,
          rot: lerp(ready.rot, rotFinal, p),
          x: lerp(startX, pelvisT.x, easeOutQuad(t)),
          y: lerp(readyY, pelvisT.y, p) - Math.sin(clamp01(t) * Math.PI) * (row === 0 ? 0.3 : 0.12) * U,
        };

        if (landT > 0) {
          const k = easeInOutQuad(landT);
          pose.rot = lerp(rotFinal, dir * 1.54, k);
          pose.y = lerp(pelvisT.y, groundY - 0.2 * U, k);
          pose.x = pelvisT.x + dir * 0.14 * U * k;
        }
        shadowX = pose.x + dir * 0.3 * U * p;
        spread = 1 + p * 1.4;
      } else if (row === 0) {
        // Üst orta: dikey sıçrama
        const jumpArms = { armL: { sh: -2.96, el: 0.04 }, armR: { sh: 2.96, el: -0.04 } };
        const jumpLegs = {
          legL: { hip: -0.1, knee: 0.22, thighS: 0.95, shinS: 0.95 },
          legR: { hip: 0.1, knee: -0.22, thighS: 0.95, shinS: 0.95 },
        };
        pose = {
          ...lerpPose(ready, { ...ready, ...jumpArms, ...jumpLegs, torsoScale: 1 }, p),
          U,
          x: startX,
          y: readyY - (t < 1 ? easeOutCubic(t) * 0.46 : lerp(0.46, 0, easeInOutQuad(landT))) * U,
        };
        shadowX = startX;
      } else {
        // Alt orta: çökerek kapatma
        const block = {
          torsoScale: 0.82,
          legL: { hip: -0.82, knee: 0.38, thighS: 0.72, shinS: 0.95 },
          legR: { hip: 0.82, knee: -0.38, thighS: 0.72, shinS: 0.95 },
          armL: { sh: -0.32, el: -0.12 },
          armR: { sh: 0.32, el: 0.12 },
        };
        const bp = lerpPose(ready, { ...ready, ...block }, p);
        const drop = Math.max(legDrop(bp.legL), legDrop(bp.legR)) + 0.05;
        pose = { ...bp, U, x: startX, y: groundY - drop * U };
        shadowX = startX;
        spread = 1 + p * 0.6;
      }
    }
  }

  return { pose, groundY, shadowX, spread, airborne: Math.max(0, groundY - 0.75 * U - pose.y) };
}

/* ---------------------------- Atıcı Pozları ---------------------------- */
function shooterKitFor(name, color) {
  const hsh = hashStr(String(name || 'oyuncu'));
  return {
    jersey: color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#38bdf8',
    accent: '#0b1220',
    shorts: '#f1f5f9',
    socks: color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#38bdf8',
    skin: SKIN_TONES[hsh % SKIN_TONES.length],
    hair: HAIR_TONES[(hsh >>> 3) % HAIR_TONES.length],
    number: (hsh % 22) + 2,
    numberColor: '#ffffff',
    longSleeve: false,
    gloves: false,
  };
}

const SHOOTER_STAND = {
  rot: 0,
  torsoScale: 1,
  legL: { hip: -0.07, knee: 0.02, thighS: 1, shinS: 1 },
  legR: { hip: 0.07, knee: -0.02, thighS: 1, shinS: 1 },
  armL: { sh: -0.2, el: 0.22, foS: 1 },
  armR: { sh: 0.2, el: -0.22, foS: 1 },
};

function computeShooterPose(L, time, shot) {
  const U0 = L.U2;
  const startX = L.ballX - 0.96 * U0;
  const startG = L.spotY + 0.34 * U0;
  const plantX = L.ballX - 0.24 * U0;
  const plantG = L.spotY + 0.06 * U0;

  let gx = startX;
  let gy = startG;
  let scaleK = 1.06;
  let pose = {
    ...SHOOTER_STAND,
    rot: Math.sin(time * 1.3) * 0.012,
    torsoScale: 1 + Math.sin(time * 2.1) * 0.008,
  };

  if (shot && shot.data) {
    const e = shot.elapsedSec;
    const R = shot.runupSec;
    const a = easeInOutQuad(clamp01(e / Math.max(0.2, R - 0.14)));
    gx = lerp(startX, plantX, a);
    gy = lerp(startG, plantG, a);
    scaleK = lerp(1.06, 1.0, a);

    if (e < R - 0.24) {
      // Koşu döngüsü
      const phi = e * ((Math.PI * 2 * 2.3) / Math.max(0.3, R));
      const s = Math.sin(phi);
      const legFor = (sv) => ({
        hip: 0.045 * sv,
        knee: 0,
        thighS: 1 - 0.24 * Math.max(0, sv),
        shinS: 1 - 1.55 * Math.max(0, -sv),
      });
      pose = {
        rot: 0.045 * s,
        torsoScale: 0.95,
        legL: { ...legFor(s), hip: -0.06 + 0.045 * s },
        legR: { ...legFor(-s), hip: 0.06 - 0.045 * s },
        armL: { sh: -0.34 - 0.1 * s, el: 0.65, foS: 0.25 + 0.35 * s },
        armR: { sh: 0.34 - 0.1 * s, el: -0.65, foS: 0.25 - 0.35 * s },
      };
      gy -= Math.abs(Math.cos(phi)) * 0.035 * U0;
    } else {
      // Vuruş: e === R anında ayak tam topa temas eder
      const k = clamp01((e - (R - 0.24)) / 0.42);
      const kk = easeOutCubic(Math.min(1, k * 1.5));
      let legR;
      if (k < 0.32) {
        const q = k / 0.32;
        legR = { hip: 0.1, knee: 0, thighS: 1, shinS: 1 - 1.9 * q };
      } else {
        const q = easeOutCubic((k - 0.32) / 0.68);
        legR = {
          hip: lerp(0.1, 0.03, q),
          knee: 0,
          thighS: lerp(1, -0.58, q),
          shinS: lerp(-0.9, 0.58, q),
        };
      }
      const kickPose = {
        rot: lerp(0, -0.16, kk),
        torsoScale: lerp(0.95, 0.9, kk),
        legL: { hip: -0.03, knee: 0.04, thighS: 0.97, shinS: 1 },
        legR,
        armL: { sh: lerp(-0.3, -1.35, kk), el: lerp(0.5, 0.25, kk), foS: 1 },
        armR: { sh: lerp(0.3, 0.78, kk), el: lerp(-0.5, -0.3, kk), foS: 1 },
      };
      const rel = easeInOutQuad(clamp01((e - R - 0.85) / 0.6));
      pose = rel > 0 ? lerpPose(kickPose, SHOOTER_STAND, rel) : kickPose;
    }
  }

  const U = U0 * scaleK;
  const drop = Math.max(legDrop(pose.legL), legDrop(pose.legR)) + 0.05;
  return {
    pose: { ...pose, x: gx, y: gy - drop * U, U },
    groundY: gy,
    U,
  };
}

/* ------------------------------ File & Kale ------------------------------ */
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

function strokeDiamondMesh(ctx, P, nu, nv) {
  ctx.beginPath();
  for (let k = -nv; k <= nu; k++) {
    let started = false;
    for (let j = 0; j <= nv; j++) {
      const i = j + k;
      if (i < 0 || i > nu) continue;
      const p = P(i, j);
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else ctx.lineTo(p.x, p.y);
    }
  }
  for (let k = 0; k <= nu + nv; k++) {
    let started = false;
    for (let j = 0; j <= nv; j++) {
      const i = k - j;
      if (i < 0 || i > nu) continue;
      const p = P(i, j);
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else ctx.lineTo(p.x, p.y);
    }
  }
  ctx.stroke();
}

function drawGoalBack(ctx, L, netNodes) {
  const g = L.goal;
  const lw = Math.max(0.7, L.U * 0.011);

  // Kale içi derinlik gölgesi (düzgün dışbükey çokgen)
  const inner = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
  inner.addColorStop(0, 'rgba(2, 6, 14, 0.42)');
  inner.addColorStop(1, 'rgba(2, 14, 8, 0.16)');
  ctx.fillStyle = inner;
  ctx.beginPath();
  ctx.moveTo(g.left, g.topY);
  ctx.lineTo(g.right, g.topY);
  ctx.lineTo(g.right, g.bottomY);
  ctx.lineTo(g.backRight, g.backBottomY);
  ctx.lineTo(g.backLeft, g.backBottomY);
  ctx.lineTo(g.left, g.bottomY);
  ctx.closePath();
  ctx.fill();

  // Arka zemin çubuğu temas gölgesi
  const baseShadow = ctx.createLinearGradient(0, g.backBottomY - 4, 0, g.backBottomY + 6);
  baseShadow.addColorStop(0, 'rgba(0,0,0,0.28)');
  baseShadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = baseShadow;
  ctx.fillRect(g.backLeft, g.backBottomY - 2, g.backRight - g.backLeft, 8);

  // Arka file (yay-kütle, elmas örgü)
  const backP = (c, r) => {
    const n = netNodes[r][c];
    const u = c / NET_COLS;
    const v = r / NET_ROWS;
    const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * L.U * 0.04;
    return {
      x: lerp(g.backLeft, g.backRight, u) + n.ox,
      y: lerp(g.backTopY, g.backBottomY, v) + n.oy + sag,
    };
  };
  ctx.strokeStyle = 'rgba(236, 242, 250, 0.36)';
  ctx.lineWidth = lw;
  strokeDiamondMesh(ctx, backP, NET_COLS, NET_ROWS);

  // Yan fileler
  ctx.strokeStyle = 'rgba(236, 242, 250, 0.26)';
  const sideRows = NET_ROWS;
  const sideCols = 3;
  const leftP = (i, j) => {
    const u = i / sideCols;
    const v = j / sideRows;
    return {
      x: lerp(g.left, g.backLeft, u),
      y: lerp(lerp(g.topY, g.bottomY, v), lerp(g.backTopY, g.backBottomY, v), u),
    };
  };
  const rightP = (i, j) => {
    const u = i / sideCols;
    const v = j / sideRows;
    return {
      x: lerp(g.right, g.backRight, u),
      y: lerp(lerp(g.topY, g.bottomY, v), lerp(g.backTopY, g.backBottomY, v), u),
    };
  };
  strokeDiamondMesh(ctx, leftP, sideCols, sideRows);
  strokeDiamondMesh(ctx, rightP, sideCols, sideRows);

  // Tavan filesi
  const roofP = (i, j) => {
    const u = i / NET_COLS;
    const v = j / 2;
    return {
      x: lerp(lerp(g.left, g.right, u), lerp(g.backLeft, g.backRight, u), v),
      y: lerp(g.topY, g.backTopY, v),
    };
  };
  strokeDiamondMesh(ctx, roofP, NET_COLS, 2);

  // Arka destek boruları
  ctx.strokeStyle = 'rgba(205, 214, 228, 0.6)';
  ctx.lineWidth = Math.max(1.3, L.U * 0.04);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(g.left, g.topY);
  ctx.lineTo(g.backLeft, g.backTopY);
  ctx.lineTo(g.backLeft, g.backBottomY);
  ctx.lineTo(g.left, g.bottomY);
  ctx.moveTo(g.right, g.topY);
  ctx.lineTo(g.backRight, g.backTopY);
  ctx.lineTo(g.backRight, g.backBottomY);
  ctx.lineTo(g.right, g.bottomY);
  ctx.stroke();
  ctx.lineWidth = Math.max(1, L.U * 0.025);
  ctx.strokeStyle = 'rgba(205, 214, 228, 0.4)';
  ctx.beginPath();
  ctx.moveTo(g.backLeft, g.backTopY);
  ctx.lineTo(g.backRight, g.backTopY);
  ctx.moveTo(g.backLeft, g.backBottomY);
  ctx.lineTo(g.backRight, g.backBottomY);
  ctx.stroke();
}

function drawGoalFrame(ctx, L) {
  const g = L.goal;
  const r = Math.max(3.2, L.U * 0.065);

  const vPost = (x) => {
    const grad = ctx.createLinearGradient(x - r, 0, x + r, 0);
    grad.addColorStop(0, '#8e99a8');
    grad.addColorStop(0.3, '#ffffff');
    grad.addColorStop(0.55, '#eef2f7');
    grad.addColorStop(1, '#6f7a89');
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, g.topY - r, r * 2, g.height + r);
    // Zemin teması
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x - r, g.bottomY - 1.5, r * 2, 2.5);
  };
  vPost(g.left);
  vPost(g.right);

  const hg = ctx.createLinearGradient(0, g.topY - r, 0, g.topY + r);
  hg.addColorStop(0, '#ffffff');
  hg.addColorStop(0.45, '#eef2f7');
  hg.addColorStop(1, '#6f7a89');
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.roundRect(g.left - r, g.topY - r, g.width + r * 2, r * 2, r * 0.6);
  ctx.fill();

  // İnce parlama (bloom)
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = r * 2.6;
  ctx.filter = 'blur(3px)';
  ctx.beginPath();
  ctx.moveTo(g.left, g.bottomY);
  ctx.lineTo(g.left, g.topY);
  ctx.lineTo(g.right, g.topY);
  ctx.lineTo(g.right, g.bottomY);
  ctx.stroke();
  ctx.restore();
}

function drawZoneTelemetry(ctx, L, state) {
  const phase = state?.phase || 'IDLE';
  const show =
    phase === 'KEEPER_PICK' || phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING';
  if (!show) return;

  const { left, right, topY, bottomY, width, height } = L.goal;
  const cellW = width / 3;
  const cellH = height / 2;
  const isDimmed = phase === 'RUNUP' || phase === 'KEEPER_PICK';
  const result = phase === 'RESOLVING' ? state?.lastResult : null;

  ctx.save();
  ctx.strokeStyle = isDimmed ? 'rgba(148, 197, 255, 0.14)' : 'rgba(226, 232, 240, 0.3)';
  ctx.lineWidth = 1.1;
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
    const hit = result && result.shotZone === z;

    if (hit) {
      const rad = Math.max(cellW, cellH) * 0.65;
      const glow = ctx.createRadialGradient(midX, midY, 6, midX, midY, rad);
      if (result.outcome === 'GOAL') {
        glow.addColorStop(0, 'rgba(52, 211, 153, 0.45)');
        glow.addColorStop(1, 'rgba(16, 185, 129, 0)');
      } else {
        glow.addColorStop(0, 'rgba(56, 189, 248, 0.45)');
        glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
      }
      ctx.fillStyle = glow;
      ctx.fillRect(cx + 2, cy + 2, cellW - 4, cellH - 4);
    }

    const badgeR = Math.min(cellW, cellH) * 0.2;
    ctx.fillStyle = hit
      ? result.outcome === 'GOAL'
        ? 'rgba(16, 185, 129, 0.85)'
        : 'rgba(56, 189, 248, 0.85)'
      : isDimmed
        ? 'rgba(7, 15, 30, 0.45)'
        : 'rgba(7, 15, 30, 0.65)';
    ctx.strokeStyle = hit
      ? '#ffffff'
      : isDimmed
        ? 'rgba(251, 191, 36, 0.34)'
        : 'rgba(251, 191, 36, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(midX, midY, badgeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.font = `800 ${Math.round(badgeR * 1.25)}px "Barlow Condensed", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = hit ? '#ffffff' : isDimmed ? 'rgba(251, 191, 36, 0.62)' : '#fbbf24';
    ctx.fillText(String(z), midX, midY + 1);
  }
  ctx.restore();
}

/* ----------------------------- Statik Arka Plan ----------------------------- */
function drawProceduralStands(ctx, L, seed) {
  const { w, horizonY, boardH } = L;
  const rand = mulberry32(seed);
  const standBottom = horizonY - boardH;
  const k = L.h / 720;

  // Gökyüzü
  const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
  sky.addColorStop(0, '#02050c');
  sky.addColorStop(1, '#0b1a33');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizonY);

  // Çatı
  const roofTop = horizonY * 0.03;
  const roofBottom = horizonY * 0.17;
  const rg = ctx.createLinearGradient(0, roofTop, 0, roofBottom);
  rg.addColorStop(0, '#0a0f1a');
  rg.addColorStop(1, '#141c2b');
  ctx.fillStyle = rg;
  ctx.fillRect(0, roofTop, w, roofBottom - roofTop);
  ctx.strokeStyle = 'rgba(148, 170, 200, 0.12)';
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 26 * k) {
    ctx.beginPath();
    ctx.moveTo(x, roofTop);
    ctx.lineTo(x + 13 * k, roofBottom);
    ctx.stroke();
  }

  // Kalabalık katmanı (ayrı tuvalde, alan derinliği bulanıklığı için)
  const crowd = document.createElement('canvas');
  crowd.width = Math.ceil(w);
  crowd.height = Math.ceil(standBottom);
  const cc = crowd.getContext('2d');

  const shirtPalette = [
    '#e5e7eb', '#f8fafc', '#0f2a4a', '#13315c', '#10b981', '#0e7a55',
    '#1f2937', '#94a3b8', '#b91c1c', '#facc15', '#38bdf8', '#334155',
  ];

  const drawTier = (y0, y1, rows, sTop, sBot, light) => {
    const tg = cc.createLinearGradient(0, y0, 0, y1);
    tg.addColorStop(0, '#0b1222');
    tg.addColorStop(1, '#121c31');
    cc.fillStyle = tg;
    cc.fillRect(0, y0, w, y1 - y0);

    const aisleEvery = w / 7;
    for (let r = 0; r < rows; r++) {
      const t = rows === 1 ? 1 : r / (rows - 1);
      const s = lerp(sTop, sBot, t) * k;
      const ry = lerp(y0 + s * 1.4, y1 - s * 0.4, t);
      // Koltuk sırası çizgisi
      cc.fillStyle = 'rgba(30, 41, 59, 0.9)';
      cc.fillRect(0, ry + s * 0.55, w, Math.max(1, s * 0.25));

      let x = rand() * s;
      while (x < w) {
        const aislePos = x % aisleEvery;
        if (aislePos < s * 1.6) {
          x += s * 1.2;
          continue;
        }
        if (rand() < 0.06) {
          x += s * 1.1;
          continue;
        }
        const jitterY = (rand() - 0.5) * s * 0.3;
        const shirt = shirtPalette[Math.floor(rand() * shirtPalette.length)];
        const skin = SKIN_TONES[Math.floor(rand() * SKIN_TONES.length)];
        const bright = light * lerp(0.55, 1, t);

        // Omuzlar
        cc.globalAlpha = bright;
        cc.fillStyle = shirt;
        cc.beginPath();
        cc.roundRect(x - s * 0.48, ry - s * 0.1 + jitterY, s * 0.96, s * 0.75, s * 0.3);
        cc.fill();
        // Kaldırılmış kollar / atkı
        if (rand() < 0.07) {
          cc.strokeStyle = rand() < 0.5 ? '#10b981' : '#f8fafc';
          cc.lineWidth = Math.max(1, s * 0.18);
          cc.beginPath();
          cc.moveTo(x - s * 0.5, ry - s * 0.4 + jitterY);
          cc.lineTo(x + s * 0.5, ry - s * 0.55 + jitterY);
          cc.stroke();
        } else if (rand() < 0.06) {
          cc.strokeStyle = shirt;
          cc.lineWidth = Math.max(1, s * 0.16);
          cc.beginPath();
          cc.moveTo(x + s * 0.3, ry + jitterY);
          cc.lineTo(x + s * 0.45, ry - s * 0.9 + jitterY);
          cc.stroke();
        }
        // Baş
        cc.fillStyle = skin;
        cc.beginPath();
        cc.arc(x, ry - s * 0.32 + jitterY, s * 0.27, 0, Math.PI * 2);
        cc.fill();
        if (rand() < 0.7) {
          cc.fillStyle = HAIR_TONES[Math.floor(rand() * HAIR_TONES.length)];
          cc.beginPath();
          cc.arc(x, ry - s * 0.38 + jitterY, s * 0.25, Math.PI, Math.PI * 2);
          cc.fill();
        }
        // Telefon ışığı
        if (rand() < 0.012) {
          cc.globalAlpha = 1;
          cc.fillStyle = '#ffffff';
          cc.beginPath();
          cc.arc(x + s * 0.2, ry - s * 0.6 + jitterY, s * 0.14, 0, Math.PI * 2);
          cc.fill();
        }
        cc.globalAlpha = 1;
        x += s * lerp(1.0, 1.25, rand());
      }
    }
    // Merdivenler
    cc.fillStyle = 'rgba(15, 23, 42, 0.75)';
    for (let ax = 0; ax < w; ax += aisleEvery) {
      cc.fillRect(ax, y0, 1.2 * sBot * k, y1 - y0);
    }
  };

  const upper0 = roofBottom;
  const upper1 = horizonY * 0.5;
  const band1 = horizonY * 0.56;
  drawTier(upper0, upper1, 10, 3.4, 5.6, 0.7);

  // Localar (cam bant, sıcak ışık)
  const bg = cc.createLinearGradient(0, upper1, 0, band1);
  bg.addColorStop(0, '#1c2a40');
  bg.addColorStop(0.5, '#3a3020');
  bg.addColorStop(1, '#141c2c');
  cc.fillStyle = bg;
  cc.fillRect(0, upper1, w, band1 - upper1);
  for (let x = 0; x < w; x += 34 * k) {
    cc.fillStyle = rand() < 0.75 ? 'rgba(255, 214, 150, 0.35)' : 'rgba(150, 190, 255, 0.25)';
    cc.fillRect(x + 2, upper1 + (band1 - upper1) * 0.25, 30 * k, (band1 - upper1) * 0.5);
  }

  drawTier(band1, standBottom, 9, 6.2, 9.4, 0.95);

  // Alan derinliği bulanıklığı ile ana tuvale aktar
  ctx.save();
  ctx.filter = `blur(${Math.max(0.6, 1.1 * k)}px)`;
  ctx.drawImage(crowd, 0, 0);
  ctx.restore();

  // Çatı kenarı projektör sırası
  const lightsY = roofBottom - 3 * k;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let x = 12 * k; x < w; x += 22 * k) {
    const halo = ctx.createRadialGradient(x, lightsY, 0, x, lightsY, 26 * k);
    halo.addColorStop(0, 'rgba(255,255,255,0.55)');
    halo.addColorStop(0.3, 'rgba(200,225,255,0.16)');
    halo.addColorStop(1, 'rgba(200,225,255,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(x - 26 * k, lightsY - 26 * k, 52 * k, 52 * k);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x - 4 * k, lightsY - 2 * k, 8 * k, 4 * k);
  }
  ctx.restore();
}

function drawStandsImage(ctx, L, img) {
  const { w, horizonY, boardH } = L;
  const standBottom = horizonY - boardH + 2;

  const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
  sky.addColorStop(0, '#02050c');
  sky.addColorStop(1, '#0b1a33');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizonY);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, standBottom);
  ctx.clip();
  ctx.filter = `blur(${Math.max(0.6, 1.1 * (L.h / 720))}px) saturate(0.95) brightness(0.94)`;

  // Eğer görsel dikey oran olarak çok uzunsa (ör. 16:9 / 2:1 tam stadyum tribünü),
  // çatı projektör sırası ile alt/orta tribünleri yumuşak sis geçişiyle dengeli yerleştir
  const imgAspect = img.width / img.height;
  const boxAspect = w / Math.max(1, standBottom);

  if (boxAspect / imgAspect > 1.55) {
    const roofH = Math.round(standBottom * 0.22);
    // Alt bölüm: üst tribün alt sıraları + loca camları + alt tribün tamamı
    const crowdSy = Math.round(img.height * 0.36);
    const crowdSh = img.height - crowdSy;
    const crowdY = roofH - 12;
    ctx.drawImage(img, 0, crowdSy, img.width, crowdSh, 0, crowdY, w, standBottom - crowdY);

    // Üst bölüm: stadyum çatısı ve projektör sırası
    const roofSy = Math.round(img.height * 0.11);
    const roofSh = Math.round(img.height * 0.18);
    ctx.drawImage(img, 0, roofSy, img.width, roofSh, 0, 0, w, roofH);

    // Çatı ile tribün arasındaki projektör sisi geçişi
    ctx.filter = 'none';
    const seam = ctx.createLinearGradient(0, roofH - 18, 0, roofH + 18);
    seam.addColorStop(0, 'rgba(24, 36, 52, 0.25)');
    seam.addColorStop(0.5, 'rgba(30, 44, 62, 0.42)');
    seam.addColorStop(1, 'rgba(14, 24, 42, 0)');
    ctx.fillStyle = seam;
    ctx.fillRect(0, roofH - 18, w, 36);
  } else {
    const scale = Math.max(w / img.width, standBottom / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    const dx = (w - dw) / 2;
    const dy = standBottom - dh;
    ctx.drawImage(img, dx, dy, dw, dh);
  }
  ctx.restore();

  // Gece renk düzenlemesi
  const grade = ctx.createLinearGradient(0, 0, 0, standBottom);
  grade.addColorStop(0, 'rgba(3, 8, 20, 0.24)');
  grade.addColorStop(0.7, 'rgba(6, 14, 32, 0.08)');
  grade.addColorStop(1, 'rgba(6, 14, 32, 0.26)');
  ctx.fillStyle = grade;
  ctx.fillRect(0, 0, w, standBottom);
}

function drawBoards(ctx, L) {
  const { w, horizonY, boardH } = L;
  const y = horizonY - boardH;
  const g = ctx.createLinearGradient(0, y, 0, horizonY);
  g.addColorStop(0, '#081530');
  g.addColorStop(1, '#040b1a');
  ctx.fillStyle = g;
  ctx.fillRect(0, y, w, boardH);

  const strip = ctx.createLinearGradient(0, 0, w, 0);
  strip.addColorStop(0, 'rgba(16, 185, 129, 0.55)');
  strip.addColorStop(0.5, 'rgba(251, 191, 36, 0.7)');
  strip.addColorStop(1, 'rgba(56, 189, 248, 0.55)');
  ctx.fillStyle = strip;
  ctx.fillRect(0, y, w, 2);

  ctx.save();
  ctx.shadowColor = 'rgba(120, 200, 255, 0.55)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = 'rgba(232, 240, 250, 0.82)';
  ctx.font = `700 ${Math.round(boardH * 0.52)}px "Barlow Condensed", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const items = ['GECE DERBİSİ', 'CANLI PENALTI ARENA', 'KICK LIVE', 'GECE DERBİSİ', 'CANLI PENALTI ARENA'];
  for (let i = 0; i < items.length; i++) {
    ctx.fillText(items[i], (w / items.length) * (i + 0.5), y + boardH * 0.56);
  }
  ctx.restore();

  // Pano zemin gölgesi
  const sh = ctx.createLinearGradient(0, horizonY, 0, horizonY + boardH * 0.8);
  sh.addColorStop(0, 'rgba(0,0,0,0.45)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sh;
  ctx.fillRect(0, horizonY, w, boardH * 0.8);
}

function drawPitch(ctx, L, seed) {
  const { w, h, horizonY } = L;
  const rand = mulberry32(seed + 77);

  const pg = ctx.createLinearGradient(0, horizonY, 0, h);
  pg.addColorStop(0, '#0b3a24');
  pg.addColorStop(0.4, '#11552f');
  pg.addColorStop(1, '#0a3820');
  ctx.fillStyle = pg;
  ctx.fillRect(0, horizonY, w, h - horizonY);

  // Biçim şeritleri (perspektif)
  const stripes = 10;
  for (let i = 0; i < stripes; i++) {
    const y0 = lerp(horizonY, h, Math.pow(i / stripes, 1.5));
    const y1 = lerp(horizonY, h, Math.pow((i + 1) / stripes, 1.5));
    ctx.fillStyle = i % 2 === 0 ? 'rgba(170, 255, 200, 0.045)' : 'rgba(0, 0, 0, 0.08)';
    ctx.fillRect(0, y0, w, y1 - y0);
  }

  // Çim dokusu (perspektif ölçekli kısa lifler)
  const blades = Math.floor((w * (h - horizonY)) / 90);
  for (let i = 0; i < blades; i++) {
    const t = Math.pow(rand(), 0.8);
    const y = lerp(horizonY + 2, h, t);
    const x = rand() * w;
    const len = lerp(0.6, 3.2, t);
    ctx.strokeStyle =
      rand() < 0.5 ? `rgba(160, 240, 180, ${0.04 + rand() * 0.05})` : `rgba(0, 20, 8, ${0.06 + rand() * 0.06})`;
    ctx.lineWidth = lerp(0.5, 1.2, t);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * len * 0.6, y - len);
    ctx.stroke();
  }

  // Projektör ışık havuzları
  const pools = [
    { x: w * 0.5, y: L.goal.bottomY + (h - L.goal.bottomY) * 0.15, r: w * 0.42, a: 0.12 },
    { x: w * 0.5, y: L.spotY, r: w * 0.3, a: 0.08 },
  ];
  for (const p of pools) {
    const rg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
    rg.addColorStop(0, `rgba(190, 255, 215, ${p.a})`);
    rg.addColorStop(1, 'rgba(190, 255, 215, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, horizonY, w, h - horizonY);
  }
}

function drawPitchLines(ctx, L, transparent) {
  const { w, h, goal, spotY } = L;
  const k = h / 720;
  const col = transparent ? 'rgba(255,255,255,0.7)' : 'rgba(244, 248, 252, 0.84)';
  ctx.save();
  ctx.fillStyle = col;
  ctx.strokeStyle = col;
  ctx.lineCap = 'round';

  // Kale çizgisi
  ctx.lineWidth = 2.2 * k;
  ctx.beginPath();
  ctx.moveTo(transparent ? goal.left - goal.width * 0.25 : 0, goal.bottomY);
  ctx.lineTo(transparent ? goal.right + goal.width * 0.25 : w, goal.bottomY);
  ctx.stroke();

  // Altıpas (perspektif kalınlıklı)
  const sixY = lerp(goal.bottomY, h, 0.2);
  const sixTop = goal.width * 0.68;
  const sixBot = goal.width * 0.86;
  const trap = (x0, y0, x1, y1, w0, w1) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    ctx.beginPath();
    ctx.moveTo(x0 + nx * w0, y0 + ny * w0);
    ctx.lineTo(x1 + nx * w1, y1 + ny * w1);
    ctx.lineTo(x1 - nx * w1, y1 - ny * w1);
    ctx.lineTo(x0 - nx * w0, y0 - ny * w0);
    ctx.closePath();
    ctx.fill();
  };
  trap(w * 0.5 - sixTop, goal.bottomY, w * 0.5 - sixBot, sixY, 1.1 * k, 1.5 * k);
  trap(w * 0.5 + sixTop, goal.bottomY, w * 0.5 + sixBot, sixY, 1.1 * k, 1.5 * k);
  ctx.lineWidth = 2.6 * k;
  ctx.beginPath();
  ctx.moveTo(w * 0.5 - sixBot, sixY);
  ctx.lineTo(w * 0.5 + sixBot, sixY);
  ctx.stroke();

  if (!transparent) {
    // Ceza sahası yan çizgileri
    const boxTop = goal.width * 1.12;
    const boxBot = w * 0.66;
    trap(w * 0.5 - boxTop, goal.bottomY, w * 0.5 - boxBot, h * 1.02, 1.1 * k, 2.6 * k);
    trap(w * 0.5 + boxTop, goal.bottomY, w * 0.5 + boxBot, h * 1.02, 1.1 * k, 2.6 * k);
  }

  // Penaltı noktası
  ctx.beginPath();
  ctx.ellipse(w * 0.5, spotY + 2 * k, 7 * k, 2.8 * k, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawGoalShadows(ctx, L) {
  const g = L.goal;
  const r = Math.max(3.2, L.U * 0.065);
  const len = g.height * 0.62;
  ctx.save();
  ctx.filter = `blur(${Math.max(1, L.U * 0.02)}px)`;
  for (const dir of [-0.42, 0.42]) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
    const tips = [];
    for (const px of [g.left, g.right]) {
      const tx = px + dir * len;
      const ty = g.bottomY + len * 0.55;
      tips.push({ x: tx, y: ty });
      ctx.beginPath();
      ctx.moveTo(px - r, g.bottomY);
      ctx.lineTo(px + r, g.bottomY);
      ctx.lineTo(tx + r * 1.4, ty);
      ctx.lineTo(tx - r * 1.4, ty);
      ctx.closePath();
      ctx.fill();
    }
    // Üst direk gölgesi
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.lineWidth = r * 2.4;
    ctx.beginPath();
    ctx.moveTo(tips[0].x, tips[0].y);
    ctx.lineTo(tips[1].x, tips[1].y);
    ctx.stroke();
  }
  ctx.restore();
}

function buildBackground(bgCanvas, w, h, dpr, L, assets, transparent) {
  bgCanvas.width = Math.max(1, Math.round(w * dpr));
  bgCanvas.height = Math.max(1, Math.round(h * dpr));
  const ctx = bgCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const seed = 1337;

  if (transparent) {
    // OBS overlay: yalnızca kale çevresinde yumuşak çim lekesi
    const g = L.goal;
    const patch = ctx.createRadialGradient(w * 0.5, g.bottomY + 20, 10, w * 0.5, g.bottomY + 30, g.width * 0.8);
    patch.addColorStop(0, 'rgba(14, 66, 38, 0.8)');
    patch.addColorStop(1, 'rgba(14, 66, 38, 0)');
    ctx.fillStyle = patch;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, g.bottomY + 26, g.width * 0.82, h * 0.1, 0, 0, Math.PI * 2);
    ctx.fill();
    const spot = ctx.createRadialGradient(w * 0.5, L.spotY, 4, w * 0.5, L.spotY, w * 0.12);
    spot.addColorStop(0, 'rgba(14, 66, 38, 0.7)');
    spot.addColorStop(1, 'rgba(14, 66, 38, 0)');
    ctx.fillStyle = spot;
    ctx.fillRect(0, L.spotY - w * 0.12, w, w * 0.24);
    drawGoalShadows(ctx, L);
    drawPitchLines(ctx, L, true);
    return;
  }

  if (assets.stands) drawStandsImage(ctx, L, assets.stands);
  else drawProceduralStands(ctx, L, seed);

  drawBoards(ctx, L);
  drawPitch(ctx, L, seed);
  drawGoalShadows(ctx, L);
  drawPitchLines(ctx, L, false);

  // Sinematik vinyet
  const vg = ctx.createRadialGradient(w * 0.5, h * 0.48, h * 0.35, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.62);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);
}

/* ------------------------------- Top ------------------------------- */
function drawMatchBall(ctx, x, y, radius, spinAngle, groundY, customBall) {
  const hAbove = Math.max(0, groundY - y - radius);
  const shadowAlpha = Math.max(0.1, 0.5 - hAbove / 300);
  softEllipse(ctx, x + hAbove * 0.08, groundY + 1, radius * (1.2 + hAbove / 200), radius * 0.38 * (1 + hAbove / 320), 0, shadowAlpha);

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
  const grad = ctx.createRadialGradient(-radius * 0.35, -radius * 0.38, radius * 0.1, 0, 0, radius);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.6, '#e5e9ef');
  grad.addColorStop(1, '#5b6577');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.rotate(spinAngle);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  const pent = (px, py, pr) => {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
      if (i === 0) ctx.moveTo(px + Math.cos(a) * pr, py + Math.sin(a) * pr);
      else ctx.lineTo(px + Math.cos(a) * pr, py + Math.sin(a) * pr);
    }
    ctx.closePath();
    ctx.fill();
  };
  pent(0, 0, radius * 0.33);
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
    pent(Math.cos(a) * radius * 0.86, Math.sin(a) * radius * 0.86, radius * 0.26);
  }
  ctx.rotate(-spinAngle);
  const shade = ctx.createRadialGradient(-radius * 0.3, -radius * 0.35, radius * 0.2, 0, 0, radius * 1.05);
  shade.addColorStop(0, 'rgba(255,255,255,0.25)');
  shade.addColorStop(0.7, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = shade;
  ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
  ctx.restore();
}

function drawShooterTag(ctx, name, color, x, y, U) {
  const k = U / 100;
  ctx.save();
  ctx.font = `700 ${Math.round(15 * k)}px "Barlow Condensed", sans-serif`;
  const label = String(name).toUpperCase();
  const tw = ctx.measureText(label).width;
  const pw = tw + 26 * k;
  const ph = 26 * k;
  const px = x - pw;
  const py = y - ph / 2;
  ctx.fillStyle = 'rgba(7, 15, 30, 0.88)';
  ctx.strokeStyle = 'rgba(148, 197, 255, 0.28)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(px, py, 4 * k, ph);
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, px + 13 * k, py + ph / 2 + 0.5);
  ctx.restore();
}

function drawPhotorealKeeper(ctx, L, time, phase, shot, keeperReady, keeperDive) {
  const { goal, U } = L;
  const groundY = goal.bottomY + 0.05 * U;
  const baseX = (goal.left + goal.right) / 2;
  const active =
    phase === 'KEEPER_PICK' || phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING';

  const kh = 1.72 * U;
  const kw = kh * (keeperReady.width / keeperReady.height);
  const shuffleX = active ? Math.sin(time * 1.6) * 0.1 * U : 0;
  const bounce = active ? Math.abs(Math.sin(time * 4.2)) * 0.018 * U : 0;
  const breathe = 1 - Math.abs(Math.sin(time * 4.2)) * 0.015;

  const drawReadyAt = (cx, footY, scaleX = 1, scaleY = 1, alpha = 1) => {
    const dw = kw * scaleX;
    const dh = kh * scaleY;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(keeperReady, cx - dw / 2, footY - dh, dw, dh);
    ctx.restore();
  };

  if (!shot || !shot.data) {
    drawFigureShadows(ctx, baseX + shuffleX, groundY, U, 1, 0);
    drawReadyAt(baseX + shuffleX, groundY - bounce, 1, breathe, 1);
    return;
  }

  const trigger = shot.runupSec - 0.06;
  const reachDur = shot.flightSec * 0.92 + 0.06;
  const e = shot.elapsedSec;
  const startX = baseX + shuffleX * 0.3;

  if (e < trigger) {
    const pre = clamp01((e - (trigger - 0.25)) / 0.25);
    const cx = lerp(baseX + shuffleX, startX, pre);
    drawFigureShadows(ctx, cx, groundY, U, 1 + pre * 0.08, 0);
    drawReadyAt(cx, groundY - bounce * (1 - pre), 1 + pre * 0.04, breathe * (1 - pre * 0.06), 1);
    return;
  }

  const t = (e - trigger) / reachDur;
  const p = easeOutCubic(t);
  const landT = clamp01((e - trigger - reachDur) / 0.45);
  const zone = shot.data.keeperZone || 5;
  const { nx, ny, col, row } = getZoneNormalized(zone);
  const target = {
    x: lerp(goal.left, goal.right, nx),
    y: lerp(goal.topY, goal.bottomY, ny),
  };

  if (col !== 1 && keeperDive) {
    const dir = col === 0 ? -1 : 1;
    const dw = 2.38 * U;
    const dh = dw * (keeperDive.height / keeperDive.width);
    const targetTilt = row === 0 ? -0.34 : 0.07;

    // Parmak uçları görsel merkezine göre (+0.47 * dw, -0.09 * dh) konumunda
    const tipLx = 0.47 * dw;
    const tipLy = -0.09 * dh;
    const rx = tipLx * Math.cos(targetTilt) - tipLy * Math.sin(targetTilt);
    const ry = tipLx * Math.sin(targetTilt) + tipLy * Math.cos(targetTilt);

    const peakCx = target.x - dir * rx;
    const peakCy = Math.min(target.y - ry, groundY - 0.36 * dh);

    const startCx = startX;
    const startCy = groundY - 0.5 * kh;

    let cx = lerp(startCx, peakCx, easeOutQuad(t));
    let cy =
      lerp(startCy, peakCy, p) -
      Math.sin(clamp01(t) * Math.PI) * (row === 0 ? 0.24 : 0.09) * U;
    let curTilt = lerp(0.18, targetTilt, p);

    if (landT > 0) {
      const k = easeInOutQuad(landT);
      cx = peakCx + dir * 0.14 * U * k;
      cy = lerp(peakCy, groundY - 0.33 * dh, k);
      curTilt = lerp(targetTilt, 0.03, k);
    }

    const airborne = Math.max(0, groundY - 0.48 * dh - cy);
    drawFigureShadows(ctx, cx + dir * 0.25 * U * p, groundY, U, 1 + p * 1.45, airborne);

    // Kalkışın ilk anında ready -> dive yumuşak geçişi
    const blend = clamp01(t / 0.14);
    if (blend < 1) {
      drawReadyAt(lerp(startCx, cx, blend * 0.35), groundY, 1.04, 0.94, 1 - blend);
    }
    ctx.save();
    ctx.globalAlpha = blend;
    ctx.translate(cx, cy);
    ctx.scale(dir, 1);
    ctx.rotate(curTilt);
    ctx.drawImage(keeperDive, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
    return;
  }

  if (row === 0) {
    // Üst orta: dikey sıçrama
    const jump = t < 1 ? easeOutCubic(t) * 0.56 : lerp(0.56, 0, easeInOutQuad(landT));
    drawFigureShadows(ctx, startX, groundY, U, 1, jump * U);
    drawReadyAt(startX, groundY - jump * U, 1, 1 + clamp01(t) * 0.07, 1);
    return;
  }

  // Alt orta: çökerek kapatma
  const dropK = t < 1 ? p : lerp(1, 0.25, easeInOutQuad(landT));
  drawFigureShadows(ctx, startX, groundY, U, 1 + dropK * 0.55, 0);
  drawReadyAt(startX, groundY, lerp(1, 1.12, dropK), lerp(1, 0.8, dropK), 1);
}

function drawPhotorealShooter(ctx, L, time, shot, shooterName, shooterColor, shooterReady, shooterKick) {
  const U0 = L.U2;
  const startX = L.ballX - 0.88 * U0;
  const startG = L.spotY + 0.32 * U0;
  const plantX = L.ballX - 0.24 * U0;
  const plantG = L.spotY + 0.06 * U0;

  let gx = startX;
  let gy = startG;
  let scaleK = 1.05;
  let runTilt = Math.sin(time * 1.3) * 0.01;
  let breatheY = 1 + Math.sin(time * 2.1) * 0.008;
  let kickMix = 0;

  if (shot && shot.data) {
    const e = shot.elapsedSec;
    const R = shot.runupSec;
    const a = easeInOutQuad(clamp01(e / Math.max(0.2, R - 0.14)));
    gx = lerp(startX, plantX, a);
    gy = lerp(startG, plantG, a);
    scaleK = lerp(1.05, 1.0, a);

    if (e < R - 0.18) {
      const phi = e * ((Math.PI * 2 * 2.4) / Math.max(0.3, R));
      gy -= Math.abs(Math.cos(phi)) * 0.04 * U0;
      runTilt = Math.sin(phi) * 0.045;
      breatheY = 0.985;
    } else {
      const enter = clamp01((e - (R - 0.18)) / 0.11);
      const exit = clamp01((e - (R + 0.78)) / 0.45);
      kickMix = shooterKick ? enter * (1 - exit) : 0;
      runTilt = lerp(0, -0.02, kickMix);
      breatheY = 1;
    }
  }

  const U = U0 * scaleK;
  const sh = 1.84 * U;
  drawFigureShadows(ctx, gx, gy, U, 1 + kickMix * 0.25, 0);

  if (kickMix < 0.99 && shooterReady) {
    const rw = sh * (shooterReady.width / shooterReady.height);
    const dh = sh * breatheY;
    ctx.save();
    ctx.globalAlpha = 1 - kickMix;
    ctx.translate(gx, gy);
    ctx.rotate(runTilt);
    ctx.drawImage(shooterReady, -rw / 2, -dh, rw, dh);
    ctx.restore();
  }

  if (kickMix > 0.01 && shooterKick) {
    const kw = sh * (shooterKick.width / shooterKick.height);
    ctx.save();
    ctx.globalAlpha = kickMix;
    // Destek ayağı shooter_kick görselinin yatay 0.509 oranında
    ctx.drawImage(shooterKick, gx - kw * 0.509, gy - sh, kw, sh);
    ctx.restore();
  }

  drawShooterTag(ctx, shooterName, shooterColor, gx - 0.34 * U, gy - 1.48 * U, U);
}

/* ============================== BİLEŞEN ============================== */
export default function StadiumCanvas({ gameState, transparent = false, onShotKick, onShotImpact }) {
  const canvasRef = useRef(null);
  const stateRef = useRef(gameState);
  const callbacksRef = useRef({ onShotKick, onShotImpact });
  const assetsRef = useRef({
    stands: null,
    keeperReady: null,
    keeperDive: null,
    shooterReady: null,
    shooterKick: null,
    ball: null,
  });
  const bgDirtyRef = useRef(true);

  stateRef.current = gameState;
  callbacksRef.current = { onShotKick, onShotImpact };

  useEffect(() => {
    let active = true;
    loadOptionalAssets().then((loaded) => {
      if (!active) return;
      assetsRef.current = loaded;
      bgDirtyRef.current = true;
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    const bgCanvas = document.createElement('canvas');
    const netNodes = createNetNodes();
    const particles = [];
    let bgKey = '';

    const anim = {
      time: 0,
      lastShotStartedAt: 0,
      shot: null,
      shake: 0,
      zoom: 1.015,
      flashes: [],
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      bgDirtyRef.current = true;
    };
    resize();
    window.addEventListener('resize', resize);
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    // Fontlar yüklendiğinde pano yazılarını yeniden çiz
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        bgDirtyRef.current = true;
      });
    }

    const spawnParticles = (x, y, count, kind) => {
      for (let i = 0; i < count; i++) {
        const angle = -Math.PI * 0.9 + Math.random() * Math.PI * 0.8;
        const speed = 70 + Math.random() * 190;
        particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 40,
          life: 0,
          maxLife: 0.4 + Math.random() * 0.4,
          size: kind === 'turf' ? 1.8 + Math.random() * 2.6 : 1.2 + Math.random() * 1.8,
          color:
            kind === 'turf'
              ? Math.random() > 0.4
                ? 'rgba(52, 160, 90, 0.9)'
                : 'rgba(15, 72, 40, 0.9)'
              : 'rgba(224, 242, 254, 0.88)',
        });
      }
    };

    const impulseNet = (nx, ny, strength) => {
      const tc = Math.round(clamp01(nx) * NET_COLS);
      const tr = Math.round(clamp01(ny) * NET_ROWS);
      for (let r = 0; r <= NET_ROWS; r++) {
        for (let c = 0; c <= NET_COLS; c++) {
          const node = netNodes[r][c];
          if (node.pinned) continue;
          const dist = Math.hypot(c - tc, (r - tr) * 1.4);
          if (dist < 7) {
            const f = Math.cos((dist / 7) * (Math.PI / 2));
            node.vx += (c - tc) * 2.2 * f + (NET_COLS / 2 - c) * 0.35 * f;
            node.vy += -strength * 0.6 * f;
            node.oy -= strength * 0.3 * f;
          }
        }
      }
    };

    const updateNet = (dt) => {
      const kS = 42;
      const kN = 20;
      const damp = Math.exp(-5.2 * dt);
      for (let r = 1; r < NET_ROWS; r++) {
        for (let c = 1; c < NET_COLS; c++) {
          const n = netNodes[r][c];
          const fx =
            -kS * n.ox +
            kN * (netNodes[r][c - 1].ox + netNodes[r][c + 1].ox + netNodes[r - 1][c].ox + netNodes[r + 1][c].ox - 4 * n.ox);
          const fy =
            -kS * n.oy +
            kN * (netNodes[r][c - 1].oy + netNodes[r][c + 1].oy + netNodes[r - 1][c].oy + netNodes[r + 1][c].oy - 4 * n.oy);
          n.vx = (n.vx + fx * dt) * damp;
          n.vy = (n.vy + fy * dt) * damp;
        }
      }
      for (let r = 1; r < NET_ROWS; r++) {
        for (let c = 1; c < NET_COLS; c++) {
          netNodes[r][c].ox += netNodes[r][c].vx * dt;
          netNodes[r][c].oy += netNodes[r][c].vy * dt;
        }
      }
    };

    let rafId = 0;
    let prevTs = performance.now();

    const renderFrame = (now) => {
      const dt = Math.min(0.05, (now - prevTs) / 1000);
      prevTs = now;

      const state = stateRef.current;
      const phase = state?.phase || 'IDLE';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      const L = getLayout(w, h);

      const key = `${canvas.width}x${canvas.height}-${transparent ? 1 : 0}`;
      if (bgDirtyRef.current || key !== bgKey) {
        buildBackground(bgCanvas, w, h, dpr, L, assetsRef.current, transparent);
        bgKey = key;
        bgDirtyRef.current = false;
      }

      // Yeni şut başladı mı?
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
      } else if (phase !== 'RUNUP' && phase !== 'RESOLVING') {
        anim.shot = null;
      }

      // Temas anında kısa ağır çekim
      let timeScale = 1;
      if (anim.shot) {
        const impactAt = anim.shot.runupSec + anim.shot.flightSec;
        const d = anim.shot.elapsedSec - impactAt;
        if (d > -0.05 && d < 0.3) timeScale = 0.45;
        anim.shot.elapsedSec += dt * timeScale;
      }
      anim.time += dt;

      const targetZoom = anim.shot && anim.shot.kicked ? 1.045 : 1.015;
      anim.zoom = lerp(anim.zoom, targetZoom, Math.min(1, dt * 3.5));
      anim.shake *= Math.exp(-9 * dt);
      if (anim.shake < 0.15) anim.shake = 0;

      updateNet(dt * timeScale);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const sx = anim.shake ? (Math.random() - 0.5) * 2 * anim.shake : 0;
      const sy = anim.shake ? (Math.random() - 0.5) * 2 * anim.shake : 0;
      ctx.translate(w * 0.5 + sx, h * 0.47 + sy);
      ctx.scale(anim.zoom, anim.zoom);
      ctx.translate(-w * 0.5, -h * 0.47);

      ctx.drawImage(bgCanvas, 0, 0, w, h);

      // Tribünde fotoğraf flaşları
      if (!transparent) {
        if (Math.random() < dt * 2.2) {
          anim.flashes.push({
            x: Math.random() * w,
            y: L.horizonY * (0.2 + Math.random() * 0.7),
            life: 0,
          });
        }
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        for (let i = anim.flashes.length - 1; i >= 0; i--) {
          const f = anim.flashes[i];
          f.life += dt;
          if (f.life > 0.18) {
            anim.flashes.splice(i, 1);
            continue;
          }
          const a = 1 - f.life / 0.18;
          const fr = 9 * (h / 720);
          const fg = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, fr);
          fg.addColorStop(0, `rgba(255,255,255,${0.9 * a})`);
          fg.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = fg;
          ctx.fillRect(f.x - fr, f.y - fr, fr * 2, fr * 2);
        }
        ctx.restore();
      }

      // ---- Top hesabı ----
      const ballRestR = 0.12 * L.U2;
      const ballGoalR = 0.12 * L.U;
      let ballX = L.ballX;
      let ballY = L.spotY - ballRestR;
      let ballGround = L.spotY;
      let ballR = ballRestR;
      let ballSpin = 0;
      let ballBehindFrame = false;

      if (anim.shot) {
        const { runupSec, flightSec, data } = anim.shot;
        const { nx, ny, col, row } = getZoneNormalized(data.shotZone);
        const g = L.goal;
        const tX = lerp(g.left, g.right, nx);
        const tY = lerp(g.topY, g.bottomY, ny);

        if (anim.shot.elapsedSec >= runupSec) {
          if (!anim.shot.kicked) {
            anim.shot.kicked = true;
            callbacksRef.current.onShotKick?.(data);
          }
          const fe = anim.shot.elapsedSec - runupSec;
          const tr = fe / flightSec;
          if (tr <= 1) {
            const t = clamp01(tr);
            const et = 1 - Math.pow(1 - t, 1.3);
            const curveDir = col === 0 ? -1 : col === 2 ? 1 : 0.2;
            const curveAmp = row === 0 ? g.width * 0.07 : g.width * 0.028;
            ballX = lerp(L.ballX, tX, et) + Math.sin(t * Math.PI) * curveAmp * curveDir;
            ballGround = lerp(L.spotY, g.bottomY, et);
            ballY =
              row === 0
                ? lerp(L.spotY - ballRestR, tY, et) - Math.sin(t * Math.PI) * g.height * 0.28
                : lerp(L.spotY - ballRestR, tY, et) - Math.abs(Math.sin(t * Math.PI * 2)) * (1 - t) * 14;
            ballR = lerp(ballRestR, ballGoalR, et);
            ballSpin = t * (curveDir >= 0 ? 12 : -12);
          } else {
            const after = fe - flightSec;
            const outcome =
              state?.lastResult?.outcome ||
              (Number(data.keeperZone) === Number(data.shotZone) ? 'SAVE' : 'GOAL');

            if (!anim.shot.impacted) {
              anim.shot.impacted = true;
              anim.shake = outcome === 'GOAL' ? 5.5 : 7;
              if (outcome === 'GOAL') {
                impulseNet(nx, ny, L.U * 0.45);
                spawnParticles(tX, tY, 10, 'droplet');
              } else {
                spawnParticles(tX, tY, 16, 'droplet');
                spawnParticles(tX, g.bottomY, 8, 'turf');
              }
              callbacksRef.current.onShotImpact?.({ outcome });
            }

            if (outcome === 'GOAL') {
              ballBehindFrame = true;
              const backX = lerp(g.backLeft, g.backRight, nx);
              const backY = lerp(g.backTopY, g.backBottomY, ny);
              const into = easeOutCubic(after / 0.22);
              const fall = easeInOutQuad(clamp01((after - 0.2) / 0.6));
              const bounce = Math.abs(Math.sin(after * 8)) * Math.exp(-after * 4) * 8;
              ballX = lerp(tX, backX, into);
              ballGround = g.backBottomY;
              ballY = lerp(lerp(tY, backY, into), g.backBottomY - ballGoalR * 0.9, fall) - bounce * fall;
              ballR = ballGoalR * lerp(1, 0.88, into);
              ballSpin = 12 + after * 3;
            } else {
              const dir = col === 0 ? -1 : col === 2 ? 1 : 1;
              ballX = tX + dir * 2.6 * L.U * after;
              ballGround = lerp(g.bottomY, L.spotY * 0.92, clamp01(after * 0.8));
              let ry = tY - 1.6 * L.U * after + 0.5 * 6.4 * L.U * after * after;
              if (ry > ballGround - ballR) ry = ballGround - ballR;
              ballY = ry;
              ballR = lerp(ballGoalR, ballGoalR * 1.35, clamp01(after));
              ballSpin = dir * (12 + after * 14);
            }
          }
        }
      }

      // ---- Kale (arka) ----
      drawGoalBack(ctx, L, netNodes);
      drawZoneTelemetry(ctx, L, state);
      if (ballBehindFrame) {
        drawMatchBall(ctx, ballX, ballY, ballR, ballSpin, ballGround, assetsRef.current.ball);
      }
      drawGoalFrame(ctx, L);

      // ---- Kaleci ----
      const { keeperReady, keeperDive, shooterReady, shooterKick } = assetsRef.current;
      if (keeperReady) {
        drawPhotorealKeeper(ctx, L, anim.time, phase, anim.shot, keeperReady, keeperDive);
      } else {
        const kp = computeKeeperPose(L, anim.time, phase, anim.shot);
        drawFigureShadows(ctx, kp.shadowX, kp.groundY, L.U, kp.spread, kp.airborne);
        drawFigure(ctx, solveFigure(kp.pose), KEEPER_KIT, 'front');
      }

      // ---- Top (ön) ----
      if (!ballBehindFrame) {
        drawMatchBall(ctx, ballX, ballY, ballR, ballSpin, ballGround, assetsRef.current.ball);
      }

      // ---- Atıcı (arkadan) ----
      const showShooter =
        phase === 'KEEPER_PICK' || phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING';
      const shooterName = anim.shot?.data?.shooter || state?.currentShooter || state?.lastResult?.shooter;
      if (showShooter && shooterName) {
        const color =
          anim.shot?.data?.shooterColor || state?.currentShooterColor || state?.lastResult?.shooterColor || '#38bdf8';
        if (shooterReady) {
          drawPhotorealShooter(ctx, L, anim.time, anim.shot, shooterName, color, shooterReady, shooterKick);
        } else {
          const sp = computeShooterPose(L, anim.time, anim.shot);
          drawFigureShadows(ctx, sp.pose.x, sp.groundY, sp.U, 1, 0);
          const SJ = solveFigure(sp.pose);
          drawFigure(ctx, SJ, shooterKitFor(shooterName, color), 'back');
          drawShooterTag(ctx, shooterName, color, SJ.shL.x - 0.22 * sp.U, SJ.shL.y, sp.U);
        }
      }

      // ---- Parçacıklar ----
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
