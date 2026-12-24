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
function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
function clamp01(t) {
  return Math.max(0, Math.min(1, t));
}
function easeInQuad(t) {
  const x = clamp01(t);
  return x * x;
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

function strokeBraidedMesh(ctx, P, nu, nv, lw, lightColor, shadowAlpha = 0.36) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // 1. Geçiş: File ipinin kendi gölge hacmi
  ctx.save();
  ctx.translate(0.65, 0.85);
  ctx.strokeStyle = `rgba(3, 8, 16, ${shadowAlpha})`;
  ctx.lineWidth = lw * 1.48;
  strokeDiamondMesh(ctx, P, nu, nv);
  ctx.restore();

  // 2. Geçiş: Projektör ışığı alan örgülü naylon ip
  ctx.strokeStyle = lightColor;
  ctx.lineWidth = lw;
  strokeDiamondMesh(ctx, P, nu, nv);
  ctx.restore();
}

function drawGoalBack(ctx, L, netNodes) {
  const g = L.goal;
  const lw = Math.max(0.75, L.U * 0.012);

  // Kale içi derinlik gölgesi (düzgün dışbükey çokgen + yan gölge geçişi)
  const inner = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
  inner.addColorStop(0, 'rgba(2, 6, 14, 0.5)');
  inner.addColorStop(0.55, 'rgba(2, 10, 14, 0.34)');
  inner.addColorStop(1, 'rgba(2, 16, 10, 0.16)');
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

  // Dış arka gergi direkleri (modern Avrupa stadyum kalesi) ve çelik gergi halatları
  const stanLx = g.backLeft - L.U * 0.18;
  const stanRx = g.backRight + L.U * 0.18;
  const stanTopY = g.backTopY - L.U * 0.24;
  const stanBotY = g.backBottomY - L.U * 0.03;

  const drawStanchion = (sx, gx, gy, tx, ty) => {
    // Çelik gergi halatı
    ctx.strokeStyle = 'rgba(20, 32, 48, 0.72)';
    ctx.lineWidth = Math.max(1.1, L.U * 0.018);
    ctx.beginPath();
    ctx.moveTo(sx, stanTopY + 3);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(180, 200, 224, 0.45)';
    ctx.lineWidth = Math.max(0.8, L.U * 0.012);
    ctx.beginPath();
    ctx.moveTo(sx, stanTopY + 3);
    ctx.lineTo(gx, gy);
    ctx.stroke();

    // Zemin teması + destek dikmesi
    softEllipse(ctx, sx, stanBotY + 2, L.U * 0.06, L.U * 0.018, 0, 0.42);
    const poleW = Math.max(2.2, L.U * 0.044);
    const pg = ctx.createLinearGradient(sx - poleW * 0.5, 0, sx + poleW * 0.5, 0);
    pg.addColorStop(0, '#1e293b');
    pg.addColorStop(0.4, '#64748b');
    pg.addColorStop(1, '#0f172a');
    ctx.fillStyle = pg;
    ctx.fillRect(sx - poleW * 0.5, stanTopY, poleW, stanBotY - stanTopY);
  };
  drawStanchion(stanLx, g.backLeft, g.backTopY, stanLx - L.U * 0.14, stanBotY + 2);
  drawStanchion(stanRx, g.backRight, g.backTopY, stanRx + L.U * 0.14, stanBotY + 2);

  // Arka zemin eteği ve alt boru temas gölgesi
  const baseShadow = ctx.createLinearGradient(0, g.backBottomY - 5, 0, g.backBottomY + 7);
  baseShadow.addColorStop(0, 'rgba(0,0,0,0)');
  baseShadow.addColorStop(0.42, 'rgba(0,0,0,0.42)');
  baseShadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = baseShadow;
  ctx.fillRect(g.backLeft - 4, g.backBottomY - 5, g.backRight - g.backLeft + 8, 12);

  // Arka file (yay-kütle, çift katmanlı elmas örgü)
  const backP = (c, r) => {
    const n = netNodes[r][c];
    const u = c / NET_COLS;
    const v = r / NET_ROWS;
    const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * L.U * 0.045;
    const topDroop = (1 - v) * Math.sin(u * Math.PI) * L.U * 0.016;
    return {
      x: lerp(g.backLeft, g.backRight, u) + n.ox,
      y: lerp(g.backTopY, g.backBottomY, v) + n.oy + sag + topDroop,
    };
  };
  strokeBraidedMesh(ctx, backP, NET_COLS, NET_ROWS, lw, 'rgba(234, 240, 247, 0.44)', 0.42);

  // Yan fileler
  const sideRows = NET_ROWS;
  const sideCols = 3;
  const leftP = (i, j) => {
    const u = i / sideCols;
    const v = j / sideRows;
    const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * L.U * 0.016;
    return {
      x: lerp(g.left, g.backLeft, u),
      y: lerp(lerp(g.topY, g.bottomY, v), lerp(g.backTopY, g.backBottomY, v), u) + sag,
    };
  };
  const rightP = (i, j) => {
    const u = i / sideCols;
    const v = j / sideRows;
    const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * L.U * 0.016;
    return {
      x: lerp(g.right, g.backRight, u),
      y: lerp(lerp(g.topY, g.bottomY, v), lerp(g.backTopY, g.backBottomY, v), u) + sag,
    };
  };
  strokeBraidedMesh(ctx, leftP, sideCols, sideRows, lw * 0.94, 'rgba(228, 236, 245, 0.34)', 0.34);
  strokeBraidedMesh(ctx, rightP, sideCols, sideRows, lw * 0.94, 'rgba(228, 236, 245, 0.34)', 0.34);

  // Tavan filesi
  const roofP = (i, j) => {
    const u = i / NET_COLS;
    const v = j / 2;
    const sag = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * L.U * 0.022;
    return {
      x: lerp(lerp(g.left, g.right, u), lerp(g.backLeft, g.backRight, u), v),
      y: lerp(g.topY, g.backTopY, v) + sag,
    };
  };
  strokeBraidedMesh(ctx, roofP, NET_COLS, 2, lw * 0.95, 'rgba(232, 238, 246, 0.38)', 0.3);

  // Kalın alt ağ eteği halatı ve yan zemin demirleri
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(210, 220, 232, 0.56)';
  ctx.lineWidth = Math.max(1.6, L.U * 0.036);
  ctx.beginPath();
  ctx.moveTo(g.left, g.bottomY);
  ctx.lineTo(g.backLeft, g.backBottomY);
  ctx.lineTo(g.backRight, g.backBottomY);
  ctx.lineTo(g.right, g.bottomY);
  ctx.stroke();

  // Arka üst gergi ipi
  ctx.strokeStyle = 'rgba(236, 242, 248, 0.5)';
  ctx.lineWidth = Math.max(1.2, L.U * 0.024);
  ctx.beginPath();
  ctx.moveTo(g.backLeft, g.backTopY);
  ctx.quadraticCurveTo((g.backLeft + g.backRight) * 0.5, g.backTopY + L.U * 0.016, g.backRight, g.backTopY);
  ctx.stroke();

  // Arka köşe yan destek boruları
  ctx.strokeStyle = 'rgba(176, 188, 206, 0.58)';
  ctx.lineWidth = Math.max(1.4, L.U * 0.038);
  ctx.beginPath();
  ctx.moveTo(g.left, g.topY);
  ctx.lineTo(g.backLeft, g.backTopY);
  ctx.lineTo(g.backLeft, g.backBottomY);
  ctx.moveTo(g.right, g.topY);
  ctx.lineTo(g.backRight, g.backTopY);
  ctx.lineTo(g.backRight, g.backBottomY);
  ctx.stroke();
  ctx.restore();
}

function drawGoalFrame(ctx, L) {
  const g = L.goal;
  const r = Math.max(3.5, L.U * 0.068);

  // Direk tabanlarında yumuşak zemin temas gölgeleri ve soket halkaları
  for (const px of [g.left, g.right]) {
    softEllipse(ctx, px, g.bottomY + 1.5, r * 2.1, r * 0.65, 0, 0.48);
  }

  // Tek parça U-profil kırpma (dirsek birleşimlerinde dikiş çizgisi oluşmaz)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(g.left - r, g.bottomY);
  ctx.lineTo(g.left - r, g.topY - r * 0.15);
  ctx.arcTo(g.left - r, g.topY - r, g.left, g.topY - r, r * 0.85);
  ctx.lineTo(g.right, g.topY - r);
  ctx.arcTo(g.right + r, g.topY - r, g.right + r, g.topY - r * 0.15, r * 0.85);
  ctx.lineTo(g.right + r, g.bottomY);
  ctx.lineTo(g.right - r, g.bottomY);
  ctx.lineTo(g.right - r, g.topY + r);
  ctx.lineTo(g.left + r, g.topY + r);
  ctx.lineTo(g.left + r, g.bottomY);
  ctx.closePath();
  ctx.clip();

  // Sol ve sağ dikey alüminyum direkler (üstten gelen projektör silindirik parlaklığı)
  const drawPostShading = (x) => {
    const grad = ctx.createLinearGradient(x - r, 0, x + r, 0);
    grad.addColorStop(0, '#788496');
    grad.addColorStop(0.28, '#f8fbff');
    grad.addColorStop(0.55, '#e8eef5');
    grad.addColorStop(0.84, '#9eaab9');
    grad.addColorStop(1, '#5d6878');
    ctx.fillStyle = grad;
    ctx.fillRect(x - r - 1, g.topY - r - 1, r * 2 + 2, g.height + r + 2);

    // Alt kısımda çimden seken ince yeşil ışık yansıması
    const greenBounce = ctx.createLinearGradient(0, g.bottomY - g.height * 0.28, 0, g.bottomY);
    greenBounce.addColorStop(0, 'rgba(28, 128, 62, 0)');
    greenBounce.addColorStop(1, 'rgba(24, 118, 56, 0.24)');
    ctx.fillStyle = greenBounce;
    ctx.fillRect(x - r - 1, g.bottomY - g.height * 0.28, r * 2 + 2, g.height * 0.28 + 2);
  };
  drawPostShading(g.left);
  drawPostShading(g.right);

  // Üst direk (kavisli dirseklere kesintisiz geçiş)
  const hg = ctx.createLinearGradient(0, g.topY - r, 0, g.topY + r);
  hg.addColorStop(0, '#f9fcff');
  hg.addColorStop(0.32, '#ffffff');
  hg.addColorStop(0.62, '#e2e9f2');
  hg.addColorStop(1, '#5f6a79');
  ctx.fillStyle = hg;
  ctx.fillRect(g.left + r * 0.75, g.topY - r - 1, g.width - r * 1.5, r * 2 + 2);

  // Dirsek geçiş yumuşatma (köşe yuvarlaklığı + ön kenar parlama şeridi)
  for (const [cx, sign] of [
    [g.left, 1],
    [g.right, -1],
  ]) {
    const cg = ctx.createRadialGradient(cx, g.topY, 0, cx, g.topY, r * 1.55);
    cg.addColorStop(0, '#f6f9fd');
    cg.addColorStop(0.6, '#d9e2ec');
    cg.addColorStop(1, 'rgba(130, 142, 158, 0)');
    ctx.fillStyle = cg;
    ctx.fillRect(cx - r * 1.2, g.topY - r * 1.2, r * 2.4, r * 2.4);

    // İnce file bağlama klipsi çizgisi dirsek altında
    ctx.fillStyle = 'rgba(20, 28, 38, 0.22)';
    ctx.fillRect(cx - sign * r * 0.2, g.topY + r * 0.9, r * 0.4, 2);
  }

  // Taban zemin soket gölgesi
  const footSh = ctx.createLinearGradient(0, g.bottomY - 6, 0, g.bottomY + 1);
  footSh.addColorStop(0, 'rgba(0,0,0,0)');
  footSh.addColorStop(1, 'rgba(4,12,8,0.45)');
  ctx.fillStyle = footSh;
  ctx.fillRect(g.left - r, g.bottomY - 6, r * 2, 7);
  ctx.fillRect(g.right - r, g.bottomY - 6, r * 2, 7);

  ctx.restore();

  // Üst/yan file tutturma klipsleri (ince koyu noktalar)
  ctx.save();
  ctx.fillStyle = 'rgba(22, 30, 42, 0.55)';
  const clipStep = Math.max(12, L.U * 0.13);
  for (let x = g.left + r * 2; x < g.right - r * 2; x += clipStep) {
    ctx.fillRect(x, g.topY + r * 0.72, 2.2, 2.2);
  }
  ctx.restore();

  // Gerçekçi hafif optik projektör parlaması (bloom)
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
  ctx.lineWidth = r * 2.4;
  ctx.lineJoin = 'round';
  ctx.filter = 'blur(3.5px)';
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
  const crowdW = Math.max(0, Math.ceil(w));
  const crowdH = Math.max(0, Math.ceil(horizonY - boardH));
  if (crowdW <= 0 || crowdH <= 0) return;
  const standBottom = crowdH;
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
  crowd.width = crowdW;
  crowd.height = crowdH;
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
  if (crowd.width > 0 && crowd.height > 0) {
    ctx.save();
    ctx.filter = `blur(${Math.max(0.6, 1.1 * k)}px)`;
    ctx.drawImage(crowd, 0, 0);
    ctx.restore();
  }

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

  // Pano gövdesi (alüminyum üst şapka + koyu LED kabini)
  const g = ctx.createLinearGradient(0, y, 0, horizonY);
  g.addColorStop(0, '#0a172c');
  g.addColorStop(0.5, '#071225');
  g.addColorStop(1, '#030812');
  ctx.fillStyle = g;
  ctx.fillRect(0, y, w, boardH);

  // LED paneller arası hafif renkli vurgu şeritleri
  const items = ['GECE DERBİSİ', 'CANLI PENALTI ARENA', 'KICK LIVE', 'GECE DERBİSİ', 'CANLI PENALTI ARENA'];
  const panelW = w / items.length;
  for (let i = 0; i < items.length; i++) {
    const px = i * panelW;
    const isKick = items[i] === 'KICK LIVE';
    const acc = isKick ? 'rgba(83, 252, 24, 0.16)' : i % 2 === 0 ? 'rgba(56, 189, 248, 0.1)' : 'rgba(251, 191, 36, 0.1)';
    const panelG = ctx.createRadialGradient(px + panelW * 0.5, y + boardH * 0.5, 4, px + panelW * 0.5, y + boardH * 0.5, panelW * 0.65);
    panelG.addColorStop(0, acc);
    panelG.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = panelG;
    ctx.fillRect(px, y, panelW, boardH);

    // Kabin birleşim çizgisi
    if (i > 0) {
      ctx.fillStyle = 'rgba(2, 6, 12, 0.85)';
      ctx.fillRect(px - 1, y, 2, boardH);
    }
  }

  // Üst ince LED ışık & metal şapka kenarı
  const strip = ctx.createLinearGradient(0, 0, w, 0);
  strip.addColorStop(0, 'rgba(16, 185, 129, 0.55)');
  strip.addColorStop(0.5, 'rgba(251, 191, 36, 0.7)');
  strip.addColorStop(1, 'rgba(56, 189, 248, 0.55)');
  ctx.fillStyle = strip;
  ctx.fillRect(0, y, w, 1.5);

  ctx.save();
  ctx.shadowColor = 'rgba(120, 200, 255, 0.45)';
  ctx.shadowBlur = 7;
  ctx.fillStyle = 'rgba(232, 240, 250, 0.84)';
  ctx.font = `700 ${Math.round(boardH * 0.5)}px "Barlow Condensed", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < items.length; i++) {
    ctx.fillText(items[i], panelW * (i + 0.5), y + boardH * 0.55);
  }
  ctx.restore();

  // Gerçekçi LED piksel yatay tarama dokusu
  ctx.fillStyle = 'rgba(2, 6, 14, 0.24)';
  for (let sy = y + 2; sy < horizonY; sy += 3) {
    ctx.fillRect(0, sy, w, 1);
  }

  // Çim üst kenarına yansıyan LED ışığı + pano zemin gölgesi
  const sh = ctx.createLinearGradient(0, horizonY, 0, horizonY + boardH * 0.95);
  sh.addColorStop(0, 'rgba(0,0,0,0.52)');
  sh.addColorStop(0.45, 'rgba(0,0,0,0.14)');
  sh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sh;
  ctx.fillRect(0, horizonY, w, boardH * 0.95);

  const glowSpill = ctx.createLinearGradient(0, horizonY, 0, horizonY + boardH * 1.15);
  glowSpill.addColorStop(0, 'rgba(90, 210, 150, 0.08)');
  glowSpill.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glowSpill;
  ctx.fillRect(0, horizonY, w, boardH * 1.15);
}

function drawPitch(ctx, L, seed) {
  const { w, h, horizonY } = L;
  const rand = mulberry32(seed + 77);
  const ph = h - horizonY;

  const pg = ctx.createLinearGradient(0, horizonY, 0, h);
  pg.addColorStop(0, '#09311d');
  pg.addColorStop(0.35, '#0f4c2a');
  pg.addColorStop(0.75, '#12532e');
  pg.addColorStop(1, '#09321b');
  ctx.fillStyle = pg;
  ctx.fillRect(0, horizonY, w, ph);

  // Doğal çok tonlu organik çim dalgalanmaları (plastik düzlüğü kırar)
  for (let i = 0; i < 110; i++) {
    const t = Math.pow(rand(), 0.78);
    const x = rand() * w;
    const y = lerp(horizonY, h, t);
    const rx = lerp(18, 120, t) * (0.7 + rand() * 0.9);
    const ry = rx * lerp(0.18, 0.34, t);
    const rg = ctx.createRadialGradient(x, y, 0, x, y, rx);
    const warm = rand() > 0.48;
    const a = 0.035 + rand() * 0.045;
    rg.addColorStop(0, warm ? `rgba(52, 148, 72, ${a})` : `rgba(4, 24, 12, ${a * 1.25})`);
    rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Biçim şeritleri (yumuşatılmış perspektif sınırlar)
  const stripes = 11;
  for (let i = 0; i < stripes; i++) {
    const y0 = lerp(horizonY, h, Math.pow(i / stripes, 1.48));
    const y1 = lerp(horizonY, h, Math.pow((i + 1) / stripes, 1.48));
    const bandH = y1 - y0;
    const sg = ctx.createLinearGradient(0, y0, 0, y1);
    if (i % 2 === 0) {
      sg.addColorStop(0, 'rgba(155, 245, 182, 0.015)');
      sg.addColorStop(0.12, 'rgba(160, 248, 188, 0.052)');
      sg.addColorStop(0.88, 'rgba(160, 248, 188, 0.052)');
      sg.addColorStop(1, 'rgba(155, 245, 182, 0.015)');
    } else {
      sg.addColorStop(0, 'rgba(0, 12, 6, 0.02)');
      sg.addColorStop(0.12, 'rgba(0, 12, 6, 0.095)');
      sg.addColorStop(0.88, 'rgba(0, 12, 6, 0.095)');
      sg.addColorStop(1, 'rgba(0, 12, 6, 0.02)');
    }
    ctx.fillStyle = sg;
    ctx.fillRect(0, y0, w, bandH);
  }

  // Altıpas ve penaltı noktası çevresinde gerçekçi krampon/yıpranma izleri
  const drawWornPatch = (wx, wy, rx, ry, count) => {
    const wg = ctx.createRadialGradient(wx, wy, 0, wx, wy, rx);
    wg.addColorStop(0, 'rgba(34, 48, 22, 0.24)');
    wg.addColorStop(0.65, 'rgba(18, 42, 18, 0.12)');
    wg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.save();
    ctx.translate(wx, wy);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    for (let j = 0; j < count; j++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand());
      const sx = wx + Math.cos(ang) * rx * dist * 0.78;
      const sy = wy + Math.sin(ang) * ry * dist * 0.78;
      ctx.fillStyle = rand() > 0.35 ? 'rgba(26, 28, 16, 0.22)' : 'rgba(62, 118, 52, 0.14)';
      ctx.fillRect(sx, sy, 2 + rand() * 3.5, 1 + rand() * 1.4);
    }
  };
  drawWornPatch(w * 0.5, L.goal.bottomY + 3, L.goal.width * 0.22, L.U * 0.11, 26);
  drawWornPatch(L.ballX - 0.18 * L.U2, L.spotY + 4, L.U2 * 0.36, L.U2 * 0.11, 24);

  // Yüksek yoğunluklu perspektif çim lifleri (koyu kök + ıslak üst parlama)
  const blades = Math.floor((w * ph) / 38);
  for (let i = 0; i < blades; i++) {
    const t = Math.pow(rand(), 0.76);
    const y = lerp(horizonY + 2, h, t);
    const x = rand() * w;
    const len = lerp(0.8, 4.4, t);
    const spec = rand();
    ctx.strokeStyle =
      spec < 0.34
        ? `rgba(176, 246, 194, ${0.035 + rand() * 0.055})`
        : spec < 0.65
          ? `rgba(74, 168, 92, ${0.04 + rand() * 0.05})`
          : `rgba(2, 18, 8, ${0.07 + rand() * 0.08})`;
    ctx.lineWidth = lerp(0.45, 1.35, t);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * len * 0.7, y - len);
    ctx.stroke();
  }

  // Projektör ışık havuzları + stadyum kenar karanlığı (vignette)
  const pools = [
    { x: w * 0.5, y: L.goal.bottomY + (h - L.goal.bottomY) * 0.18, r: w * 0.44, a: 0.13 },
    { x: w * 0.5, y: L.spotY, r: w * 0.32, a: 0.09 },
  ];
  for (const p of pools) {
    const rg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
    rg.addColorStop(0, `rgba(205, 255, 224, ${p.a})`);
    rg.addColorStop(1, 'rgba(205, 255, 224, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, horizonY, w, ph);
  }

  // Hafif kenar vinyeti (dikkati kaleye ve penaltı noktasına toplar)
  const vig = ctx.createRadialGradient(w * 0.5, lerp(horizonY, h, 0.45), w * 0.25, w * 0.5, h * 0.6, w * 0.74);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(2, 8, 12, 0.34)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, horizonY, w, ph);
}

function drawPitchLines(ctx, L, transparent) {
  const { w, h, goal, spotY } = L;
  const k = h / 720;
  const chalkRand = mulberry32(991);
  const col = transparent ? 'rgba(246, 250, 254, 0.72)' : 'rgba(235, 242, 246, 0.78)';
  ctx.save();
  ctx.fillStyle = col;
  ctx.strokeStyle = col;
  ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(0, 14, 6, 0.25)';
  ctx.shadowBlur = 1.6 * k;

  // Kale çizgisi
  const gx0 = transparent ? goal.left - goal.width * 0.25 : 0;
  const gx1 = transparent ? goal.right + goal.width * 0.25 : w;
  ctx.lineWidth = 2.4 * k;
  ctx.beginPath();
  ctx.moveTo(gx0, goal.bottomY);
  ctx.lineTo(gx1, goal.bottomY);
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
  trap(w * 0.5 - sixTop, goal.bottomY, w * 0.5 - sixBot, sixY, 1.15 * k, 1.65 * k);
  trap(w * 0.5 + sixTop, goal.bottomY, w * 0.5 + sixBot, sixY, 1.15 * k, 1.65 * k);
  ctx.lineWidth = 2.9 * k;
  ctx.beginPath();
  ctx.moveTo(w * 0.5 - sixBot, sixY);
  ctx.lineTo(w * 0.5 + sixBot, sixY);
  ctx.stroke();

  if (!transparent) {
    // Ceza sahası yan çizgileri
    const boxTop = goal.width * 1.12;
    const boxBot = w * 0.66;
    trap(w * 0.5 - boxTop, goal.bottomY, w * 0.5 - boxBot, h * 1.02, 1.15 * k, 2.85 * k);
    trap(w * 0.5 + boxTop, goal.bottomY, w * 0.5 + boxBot, h * 1.02, 1.15 * k, 2.85 * k);
  }

  // Penaltı noktası (kireç boyalı çim)
  ctx.beginPath();
  ctx.ellipse(w * 0.5, spotY + 2 * k, 8.2 * k, 3.1 * k, 0, 0, Math.PI * 2);
  ctx.fill();

  // Çizgilerin arasından çıkan organik çim dokusu (plastik çizgi görüntüsünü kaldırır)
  ctx.shadowBlur = 0;
  ctx.fillStyle = transparent ? 'rgba(18, 65, 36, 0.28)' : 'rgba(13, 62, 32, 0.34)';
  for (let i = 0; i < 160; i++) {
    const px = lerp(w * 0.5 - sixBot, w * 0.5 + sixBot, chalkRand());
    ctx.fillRect(px, sixY + (chalkRand() - 0.5) * 2.5 * k, 1.4, 1.4);
  }
  for (let i = 0; i < 14; i++) {
    const ang = chalkRand() * Math.PI * 2;
    const dist = chalkRand() * 0.88;
    ctx.fillRect(
      w * 0.5 + Math.cos(ang) * 7.2 * k * dist,
      spotY + 2 * k + Math.sin(ang) * 2.4 * k * dist,
      1.3,
      1.3,
    );
  }
  ctx.restore();
}

function drawGoalShadows(ctx, L) {
  const g = L.goal;
  const r = Math.max(3.5, L.U * 0.068);
  const len = g.height * 0.54;
  ctx.save();
  ctx.filter = `blur(${Math.max(2.5, L.U * 0.042)}px)`;
  for (const dir of [-0.36, 0.36]) {
    const tips = [];
    for (const px of [g.left, g.right]) {
      const tx = px + dir * len;
      const ty = g.bottomY + len * 0.48;
      tips.push({ x: tx, y: ty });
      const postGrad = ctx.createLinearGradient(px, g.bottomY, tx, ty);
      postGrad.addColorStop(0, 'rgba(0, 6, 4, 0.22)');
      postGrad.addColorStop(0.65, 'rgba(0, 6, 4, 0.1)');
      postGrad.addColorStop(1, 'rgba(0, 6, 4, 0)');
      ctx.fillStyle = postGrad;
      ctx.beginPath();
      ctx.moveTo(px - r, g.bottomY);
      ctx.lineTo(px + r, g.bottomY);
      ctx.lineTo(tx + r * 2.1, ty);
      ctx.lineTo(tx - r * 2.1, ty);
      ctx.closePath();
      ctx.fill();
    }
    // Yumuşak üst direk zemin gölgesi
    const barGrad = ctx.createLinearGradient(0, g.bottomY, 0, tips[0].y + r * 2);
    barGrad.addColorStop(0, 'rgba(0, 6, 4, 0)');
    barGrad.addColorStop(1, 'rgba(0, 6, 4, 0.11)');
    ctx.strokeStyle = barGrad;
    ctx.lineWidth = r * 3.1;
    ctx.lineCap = 'round';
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
  const nearGround = 1 - clamp01(hAbove / (radius * 4.5));

  // Kontakt gölge + projektör zemin gölgesi
  if (nearGround > 0.02) {
    softEllipse(ctx, x, groundY + 1.2, radius * 1.12, radius * 0.34, 0, 0.56 * nearGround);
  }
  const castAlpha = Math.max(0.1, 0.44 - hAbove / 280);
  softEllipse(
    ctx,
    x + radius * 0.18 + hAbove * 0.12,
    groundY + 1.8 + hAbove * 0.03,
    radius * (1.28 + hAbove / 170),
    radius * 0.42 * (1 + hAbove / 280),
    0,
    castAlpha,
  );

  if (customBall) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.clip();

    // Dönen maç topu dokusu (kenar pürüzünü önlemek için %3 taşmalı)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(spinAngle);
    ctx.drawImage(customBall, -radius * 1.03, -radius * 1.03, radius * 2.06, radius * 2.06);
    ctx.restore();

    // Stadyum projektörlerine sabitlenmiş 3B küresel ışık & çim yansıması
    const specG = ctx.createRadialGradient(
      x - radius * 0.34,
      y - radius * 0.36,
      radius * 0.04,
      x - radius * 0.12,
      y - radius * 0.12,
      radius * 1.15,
    );
    specG.addColorStop(0, 'rgba(255, 255, 255, 0.28)');
    specG.addColorStop(0.32, 'rgba(255, 255, 255, 0.05)');
    specG.addColorStop(0.72, 'rgba(5, 11, 22, 0.22)');
    specG.addColorStop(1, 'rgba(2, 6, 14, 0.56)');
    ctx.fillStyle = specG;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);

    if (nearGround > 0.02) {
      const bounceG = ctx.createLinearGradient(0, y + radius * 0.18, 0, y + radius);
      bounceG.addColorStop(0, 'rgba(22, 92, 46, 0)');
      bounceG.addColorStop(1, `rgba(26, 108, 52, ${0.3 * nearGround})`);
      ctx.fillStyle = bounceG;
      ctx.fillRect(x - radius, y, radius * 2, radius);
    }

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

function drawKeeperTag(ctx, name, color, centerX, y, U) {
  const k = U / 100;
  ctx.save();
  ctx.font = `700 ${Math.round(14 * k)}px "Barlow Condensed", sans-serif`;
  const label = `KALECİ • ${String(name).toUpperCase()}`;
  const tw = ctx.measureText(label).width;
  const pw = tw + 22 * k;
  const ph = 24 * k;
  const px = centerX - pw / 2;
  const py = y - ph / 2;
  ctx.fillStyle = 'rgba(7, 15, 30, 0.88)';
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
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
  ctx.fillText(label, px + 11 * k, py + ph / 2 + 0.5);
  ctx.restore();
}

function drawPhotorealKeeper(ctx, L, time, phase, shot, keeperReady, keeperPrep, keeperDive) {
  const { goal, U } = L;
  const groundY = goal.bottomY + 0.05 * U;
  const baseX = (goal.left + goal.right) / 2;
  const active =
    phase === 'KEEPER_PICK' || phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING';

  const kh = 1.72 * U;
  const prepImg = keeperPrep || keeperReady;

  const drawPoseAt = (img, cx, footY, scaleX = 1, scaleY = 1, alpha = 1, tilt = 0) => {
    if (!img || alpha <= 0.01) return;
    const baseW = kh * (img.width / img.height);
    const dw = baseW * Math.abs(scaleX);
    const dh = kh * scaleY;
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.translate(cx, footY);
    if (tilt !== 0) {
      ctx.translate(0, -dh * 0.35);
      ctx.rotate(tilt);
      ctx.translate(0, dh * 0.35);
    }
    if (scaleX < 0) ctx.scale(-1, 1);
    ctx.drawImage(img, -dw / 2, -dh, dw, dh);
    ctx.restore();
  };

  // Bekleme / rakip bekleme: gerçekçi kaleci yan adımı + split-step eldiven sıçraması
  const patrolX = active ? Math.sin(time * 1.35) * 0.13 * U : 0;
  const stepCycle = active ? Math.pow(Math.max(0, Math.sin(time * 3.4)), 2) : 0;
  const idleHop = stepCycle * 0.026 * U;
  const prepMix = active && keeperPrep ? stepCycle * 0.78 : 0;

  if (!shot || !shot.data) {
    drawFigureShadows(ctx, baseX + patrolX, groundY, U, 1 - stepCycle * 0.08, idleHop);
    drawPoseAt(keeperReady, baseX + patrolX, groundY - idleHop, 1, 1 - (1 - stepCycle) * 0.015, 1 - prepMix);
    drawPoseAt(prepImg, baseX + patrolX, groundY - idleHop, 1, 1, prepMix);
    return;
  }

  const trigger = shot.runupSec - 0.06;
  const reachDur = shot.flightSec * 0.9 + 0.06;
  const e = shot.elapsedSec;
  const startX = baseX + patrolX * 0.35;

  // Vuruş öncesi klasik kaleci "split-step" ön sıçrama ve çömelme
  if (e < trigger) {
    const windowSec = 0.38;
    const pre = clamp01((e - (trigger - windowSec)) / windowSec);
    const cx = lerp(baseX + patrolX, startX, pre);
    if (pre <= 0.01) {
      drawFigureShadows(ctx, cx, groundY, U, 1, idleHop);
      drawPoseAt(keeperReady, cx, groundY - idleHop, 1, 1, 1 - prepMix);
      drawPoseAt(prepImg, cx, groundY - idleHop, 1, 1, prepMix);
      return;
    }
    // 0 -> 0.52: hafif dikey split-step sıçraması (keeper_prep); 0.52 -> 1: sert yaylanma çöküşü
    if (pre < 0.52) {
      const sp = pre / 0.52;
      const hop = Math.sin(sp * Math.PI) * 0.048 * U;
      const pm = clamp01(sp * 1.6);
      drawFigureShadows(ctx, cx, groundY, U, 1, hop);
      drawPoseAt(keeperReady, cx, groundY - hop, 1, 1, 1 - pm);
      drawPoseAt(prepImg, cx, groundY - hop, 1, 1, pm);
    } else {
      const cp = easeOutQuad((pre - 0.52) / 0.48);
      drawFigureShadows(ctx, cx, groundY, U, 1 + cp * 0.14, 0);
      drawPoseAt(prepImg, cx, groundY, 1, 1, 1 - cp);
      drawPoseAt(keeperReady, cx, groundY, 1 + cp * 0.08, 1 - cp * 0.11, cp);
    }
    return;
  }

  const afterTrigger = e - trigger;
  const t = afterTrigger / reachDur;
  const p = easeOutCubic(t);
  const afterLand = Math.max(0, afterTrigger - reachDur);
  const landT = clamp01(afterLand / 0.42);
  const recoverT = clamp01((afterLand - 0.62) / 0.85);

  const zone = shot.data.keeperZone || 5;
  const { nx, ny, col, row } = getZoneNormalized(zone);
  const shotZ = getZoneNormalized(shot.data.shotZone || zone);
  // Aynı şeritte %20 çelme kurtarışında kaleci parmak ucunu topun yüksekliğine doğru esnetir
  const stretchNy = shot.data.isParry ? lerp(ny, shotZ.ny, 0.38) : ny;
  const target = {
    x: lerp(goal.left, goal.right, nx),
    y: lerp(goal.topY, goal.bottomY, stretchNy),
  };

  if (col !== 1 && keeperDive) {
    const dir = col === 0 ? -1 : 1;
    const dw = 2.42 * U;
    const dh = dw * (keeperDive.height / keeperDive.width);
    const targetTilt = row === 0 ? -0.37 : 0.08;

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
      Math.sin(clamp01(t) * Math.PI) * (row === 0 ? 0.25 : 0.1) * U;
    let curTilt = lerp(0.24, targetTilt, p);
    let stretch = 1 + Math.sin(clamp01(t) * Math.PI) * 0.04;

    // İniş, çimde kayma ve ayağa kalkış toparlanması
    if (afterLand > 0) {
      const k = easeOutQuad(landT);
      const impactBounce = Math.abs(Math.sin(afterLand * 9.5)) * Math.exp(-afterLand * 7) * 0.06 * U;
      cx = peakCx + dir * 0.19 * U * k;
      cy = lerp(peakCy, groundY - 0.32 * dh, k) - impactBounce;
      curTilt = lerp(targetTilt, 0.04, k);
      stretch = lerp(1, 0.96, k * (1 - recoverT));
    }

    const airborne = Math.max(0, groundY - 0.48 * dh - cy);
    const diveAlpha = clamp01((t - 0.06) / 0.11) * (1 - easeInOutQuad(recoverT));
    drawFigureShadows(
      ctx,
      lerp(cx + dir * 0.22 * U * p, cx, recoverT),
      groundY,
      U,
      lerp(1 + p * 1.45, 1.05, recoverT),
      airborne * (1 - recoverT),
    );

    // 1) İlk patlayıcı çıkış adımı (0.00 -> 0.17)
    if (t < 0.18) {
      const launch = clamp01(t / 0.14);
      const pushX = lerp(startCx, startCx + dir * 0.28 * U, launch);
      drawPoseAt(prepImg, pushX, groundY - launch * 0.08 * U, 1.04, 0.95, 1 - clamp01((t - 0.06) / 0.11), dir * 0.38 * launch);
    }

    // 2) Havada uzanma ve çime iniş
    if (diveAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = diveAlpha;
      ctx.translate(cx, cy);
      ctx.scale(dir * stretch, 1);
      ctx.rotate(curTilt);
      ctx.drawImage(keeperDive, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }

    // 3) Kurtarış/atlayış sonrası dizlerinden doğrulma
    if (recoverT > 0.01) {
      const recK = easeOutCubic(recoverT);
      const recX = lerp(cx - dir * 0.12 * U, clamp(cx, goal.left + 0.5 * U, goal.right - 0.5 * U), recK);
      drawPoseAt(prepImg, recX, groundY, 1 + (1 - recK) * 0.08, 0.78 + recK * 0.22, recK, dir * (1 - recK) * 0.12);
    }
    return;
  }

  if (row === 0 && keeperDive) {
    // Üst orta: dikey sıçrayarak tek/çift elle üst direk altından çıkarma
    const jumpArc = t < 1 ? easeOutCubic(t) : lerp(1, 0, easeInOutQuad(landT));
    const jumpY = jumpArc * 0.62 * U;
    const upMix = clamp01(t / 0.16) * (1 - clamp01((landT - 0.45) / 0.5));
    const dw = 2.24 * U;
    const dh = dw * (keeperDive.height / keeperDive.width);

    drawFigureShadows(ctx, startX, groundY, U, 1, jumpY);

    if (upMix < 0.99) {
      drawPoseAt(prepImg, startX, groundY - jumpY * 0.45, 1, 1 + jumpArc * 0.05, 1 - upMix);
    }
    if (upMix > 0.01) {
      ctx.save();
      ctx.globalAlpha = upMix;
      ctx.translate(startX, groundY - 0.66 * kh - jumpY);
      ctx.rotate(-1.12);
      ctx.drawImage(keeperDive, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
    return;
  }

  if (row === 0) {
    const jump = t < 1 ? easeOutCubic(t) * 0.56 : lerp(0.56, 0, easeInOutQuad(landT));
    drawFigureShadows(ctx, startX, groundY, U, 1, jump * U);
    drawPoseAt(prepImg, startX, groundY - jump * U, 1, 1 + clamp01(t) * 0.07, 1);
    return;
  }

  // Alt orta: hızlı refleks diz çöküşü ve ardından ayağa kalkış
  const dropK = t < 1 ? p : lerp(1, 0, easeInOutQuad(landT * 0.6 + recoverT * 0.4));
  drawFigureShadows(ctx, startX, groundY, U, 1 + dropK * 0.55, 0);
  drawPoseAt(keeperReady, startX, groundY, lerp(1, 1.18, dropK), lerp(1, 0.74, dropK), 1 - recoverT * 0.6);
  if (recoverT > 0.01) {
    drawPoseAt(prepImg, startX, groundY, 1, 0.9 + recoverT * 0.1, recoverT * 0.9);
  }
}

function drawPhotorealShooter(
  ctx,
  L,
  time,
  shot,
  shooterName,
  shooterColor,
  shooterReady,
  shooterRun,
  shooterWindup,
  shooterKick,
) {
  const U0 = L.U2;
  const startX = L.ballX - 0.94 * U0;
  const startG = L.spotY + 0.35 * U0;
  const plantX = L.ballX - 0.23 * U0;
  const plantG = L.spotY + 0.05 * U0;

  let gx = startX;
  let gy = startG;
  let scaleK = 1.05;
  let bodyTilt = Math.sin(time * 1.15) * 0.012;
  let breatheY = 1 + Math.sin(time * 2.1) * 0.01;
  let airborne = 0;

  let readyW = 1;
  let runW = 0;
  let runFlipX = 1;
  let windupW = 0;
  let kickW = 0;

  if (shot && shot.data) {
    const e = shot.elapsedSec;
    const R = Math.max(0.45, shot.runupSec);
    const col = ((Number(shot.data.shotZone) || 5) - 1) % 3;
    const aimBias = col === 0 ? -0.042 : col === 2 ? 0.036 : -0.008;

    // İvme kazanan sağ ayak yaklaşma yayı (sola doğru açılıp topun soluna destek ayağı basar)
    const rawP = clamp01(e / (R * 0.86));
    const approach = rawP < 0.35 ? easeInQuad(rawP / 0.35) * 0.28 : 0.28 + easeOutQuad((rawP - 0.35) / 0.65) * 0.72;
    gx = lerp(startX, plantX, approach) - Math.sin(approach * Math.PI) * 0.095 * U0;
    gy = lerp(startG, plantG, approach);
    scaleK = lerp(1.05, 1.0, approach);

    if (e <= R) {
      const p = e / R;
      if (p < 0.08) {
        // İlk 8%: hafif yaylanma çıkışı
        const k = p / 0.08;
        readyW = 1 - k * 0.6;
        runW = shooterRun ? k * 0.6 : 0;
        breatheY = 1 - Math.sin(k * Math.PI) * 0.035;
        bodyTilt = lerp(0, 0.02, k);
      } else if (p < 0.6) {
        // 0.08 -> 0.60: Gerçekçi sol-sağ dönüşümlü koşu adımları (shooter_run aynalanarak adım değiştirir)
        const sp = (p - 0.08) / 0.52;
        const stepPos = sp * 2.4;
        const stepIdx = Math.floor(stepPos);
        const stepFrac = stepPos - stepIdx;
        runFlipX = stepIdx % 2 === 0 ? 1 : -1;
        readyW = 0;
        runW = shooterRun ? 1 : 0;
        if (!shooterRun) readyW = 1;

        const bob = Math.abs(Math.sin(stepPos * Math.PI));
        gy -= bob * 0.048 * U0;
        airborne = bob * 0.5;
        bodyTilt = Math.sin(stepPos * Math.PI) * 0.042;
        breatheY = 0.982 + (stepFrac < 0.15 ? -0.012 : bob * 0.022);
      } else if (p < 0.85) {
        // 0.60 -> 0.85: Keskin ve hayalet görüntü bırakmayan windup (sağ ayak geriye açılır, sol ayak basar)
        const t = easeOutQuad((p - 0.6) / 0.09);
        const hold = clamp01((p - 0.6) / 0.25);
        if (shooterWindup) {
          runW = shooterRun ? 1 - t : 0;
          windupW = t;
          readyW = shooterRun ? 0 : 1 - t;
        } else {
          runW = shooterRun ? 1 - t * 0.5 : 0;
          readyW = 1 - runW;
        }
        gy -= (1 - hold) * 0.018 * U0;
        airborne = (1 - hold) * 0.14;
        bodyTilt = lerp(0.02, -0.045, hold);
        breatheY = 1;
      } else {
        // 0.85 -> 1.00: Patlayıcı sağ ayak vuruşu (aynalanmış shooter_kick = sol ayak sabit, sağ ayak savrulur)
        const t = easeOutCubic((p - 0.85) / 0.085);
        if (shooterKick) {
          windupW = shooterWindup ? 1 - t : 0;
          readyW = shooterWindup ? 0 : 1 - t;
          kickW = t;
        } else {
          windupW = shooterWindup ? 1 : 0;
          readyW = shooterWindup ? 0 : 1;
        }
        bodyTilt = lerp(-0.045, aimBias, t);
        breatheY = 1;
      }
    } else {
      // Vuruş sonrası follow-through adımı ve doğal toparlanma
      const after = e - R;
      const settle = clamp01((after - 0.62) / 0.48);
      const followSlide = easeOutCubic(after / 0.28);
      gx += followSlide * 0.055 * U0;
      gy -= followSlide * 0.025 * U0;
      readyW = settle;
      kickW = shooterKick ? 1 - settle : 0;
      if (!shooterKick) readyW = 1;
      bodyTilt = lerp(aimBias, 0, settle);
      breatheY = 1;
    }
  } else {
    // Beklerken hafif sağ-sol ağırlık aktarımı
    gx += Math.sin(time * 0.85) * 0.014 * U0;
  }

  const U = U0 * scaleK;
  const sh = 1.84 * U;
  const spread = 1 + kickW * 0.28 + windupW * 0.24;
  drawFigureShadows(ctx, gx, gy + airborne * 0.035 * U, U, spread, airborne);

  const drawPose = (img, alpha, footRatio, scaleY = 1, flipX = 1) => {
    if (!img || alpha <= 0.01) return;
    const w = sh * (img.width / img.height);
    const h = sh * scaleY;
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.translate(gx, gy);
    ctx.rotate(bodyTilt);
    if (flipX < 0) ctx.scale(-1, 1);
    const offsetRatio = footRatio;
    ctx.drawImage(img, -w * offsetRatio, -h, w, h);
    ctx.restore();
  };

  drawPose(shooterReady, readyW, 0.5, breatheY, 1);
  drawPose(shooterRun, runW, 0.45, breatheY, runFlipX);
  drawPose(shooterWindup, windupW, 0.518, 1, 1);
  // Sağ ayak şut açılımıyla (windup) uyuşması için shooter_kick yatay aynalanır (sol destek ayağı sabit kalır)
  drawPose(shooterKick, kickW, 0.495, 1, -1);

  const headShiftX = kickW * -0.14 * U + windupW * 0.02 * U;
  drawShooterTag(ctx, shooterName, shooterColor, gx + headShiftX - 0.34 * U, gy - 1.48 * U, U);
}

/* ============================== BİLEŞEN ============================== */
export default function StadiumCanvas({ gameState, transparent = false, onShotKick, onShotImpact }) {
  const canvasRef = useRef(null);
  const stateRef = useRef(gameState);
  const callbacksRef = useRef({ onShotKick, onShotImpact });
  const assetsRef = useRef({
    stands: null,
    keeperReady: null,
    keeperPrep: null,
    keeperDive: null,
    shooterReady: null,
    shooterRun: null,
    shooterWindup: null,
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
      const ballRestR = 0.145 * L.U2;
      const ballGoalR = 0.138 * L.U;
      let ballX = L.ballX;
      let ballY = L.spotY - ballRestR;
      let ballGround = L.spotY;
      let ballR = ballRestR;
      let ballSpin = 0;
      let ballBehindFrame = false;

      if (anim.shot) {
        const { runupSec, flightSec, data } = anim.shot;
        const { nx, ny, col, row } = getZoneNormalized(data.shotZone);
        const kZone = getZoneNormalized(data.keeperZone || 5);
        const g = L.goal;
        const tX = lerp(g.left, g.right, nx);
        const tY = lerp(g.topY, g.bottomY, ny);

        // Kaleci sıçrama kalkışında çim tozu
        if (kZone.col !== 1 && anim.shot.elapsedSec >= runupSec - 0.05 && !anim.shot.keeperLaunched) {
          anim.shot.keeperLaunched = true;
          spawnParticles((g.left + g.right) * 0.5, g.bottomY + 0.04 * L.U, 6, 'turf');
        }

        // Kaleci çime indiğinde kayma çim parçaları
        if (
          kZone.col !== 1 &&
          anim.shot.elapsedSec >= runupSec + flightSec * 0.9 + 0.14 &&
          !anim.shot.keeperLanded
        ) {
          anim.shot.keeperLanded = true;
          spawnParticles(lerp(g.left, g.right, kZone.nx), g.bottomY + 0.05 * L.U, 8, 'turf');
        }

        if (anim.shot.elapsedSec >= runupSec) {
          if (!anim.shot.kicked) {
            anim.shot.kicked = true;
            anim.shake = Math.max(anim.shake, 2.2);
            // Vuruş anında çim parçaları, toprak ve beyaz penaltı kireci tozu
            for (let k = 0; k < 14; k++) {
              const isChalk = k < 6;
              const isPlant = k >= 10;
              const px = isPlant ? L.ballX - 0.24 * L.U2 : L.ballX;
              const py = isPlant ? L.spotY + 0.04 * L.U2 : L.spotY - 1;
              particles.push({
                x: px + (Math.random() - 0.5) * 14,
                y: py + (Math.random() - 0.5) * 4,
                vx: (Math.random() - 0.5) * 150 + (col === 2 ? -30 : col === 0 ? 30 : 0),
                vy: -(75 + Math.random() * 145),
                life: 0,
                maxLife: 0.32 + Math.random() * 0.28,
                color: isChalk
                  ? 'rgba(240, 245, 250, 0.72)'
                  : k % 2 === 0
                    ? '#1e5b2e'
                    : '#133b1d',
                size: isChalk ? 2.2 + Math.random() * 2.5 : 1.8 + Math.random() * 2.1,
              });
            }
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
              data.outcome ||
              (Number(data.keeperZone) === Number(data.shotZone) ? 'SAVE' : 'GOAL');
            const isParry = Boolean(state?.lastResult?.isParry ?? data.isParry);

            if (!anim.shot.impacted) {
              anim.shot.impacted = true;
              anim.shake = outcome === 'GOAL' ? 5.5 : 7;
              if (outcome === 'GOAL') {
                impulseNet(nx, ny, L.U * 0.45);
                spawnParticles(tX, tY, 10, 'droplet');
              } else {
                spawnParticles(tX, tY, isParry ? 20 : 16, 'droplet');
                spawnParticles(tX, g.bottomY, 8, 'turf');
              }
              callbacksRef.current.onShotImpact?.({ outcome, isParry });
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
              const parryMult = isParry ? 1.25 : 1.0;
              ballX = tX + dir * 2.6 * parryMult * L.U * after;
              ballGround = lerp(g.bottomY, L.spotY * 0.92, clamp01(after * 0.8));
              let ry = tY - (isParry ? 2.4 : 1.6) * L.U * after + 0.5 * 6.4 * L.U * after * after;
              if (ry > ballGround - ballR) ry = ballGround - ballR;
              ballY = ry;
              ballR = lerp(ballGoalR, ballGoalR * (isParry ? 1.42 : 1.35), clamp01(after));
              ballSpin = dir * (12 + after * (isParry ? 20 : 14));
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
      const { keeperReady, keeperPrep, keeperDive, shooterReady, shooterRun, shooterWindup, shooterKick } =
        assetsRef.current;
      if (keeperReady) {
        drawPhotorealKeeper(ctx, L, anim.time, phase, anim.shot, keeperReady, keeperPrep, keeperDive);
      } else {
        const kp = computeKeeperPose(L, anim.time, phase, anim.shot);
        drawFigureShadows(ctx, kp.shadowX, kp.groundY, L.U, kp.spread, kp.airborne);
        drawFigure(ctx, solveFigure(kp.pose), KEEPER_KIT, 'front');
      }

      // ---- Top (ön) ----
      if (!ballBehindFrame) {
        drawMatchBall(ctx, ballX, ballY, ballR, ballSpin, ballGround, assetsRef.current.ball);
      }

      // ---- Atıcı & Ters Mod Kaleci Etiketi ----
      const showShooter =
        phase === 'KEEPER_PICK' || phase === 'SHOOTER_TURN' || phase === 'RUNUP' || phase === 'RESOLVING';
      const isReverse = (anim.shot?.data?.mode || state?.gameMode || state?.lastResult?.mode) === 'reverse';
      const keeperName = anim.shot?.data?.keeper || state?.currentKeeper || state?.lastResult?.keeper;
      const keeperColor =
        anim.shot?.data?.keeperColor || state?.currentKeeperColor || state?.lastResult?.keeperColor || '#38bdf8';
      if (isReverse && showShooter && keeperName && keeperName !== 'YAYINCI') {
        drawKeeperTag(ctx, keeperName, keeperColor, (L.goal.left + L.goal.right) * 0.5, L.goal.topY - 0.22 * L.U, L.U);
      }

      const shooterName = anim.shot?.data?.shooter || state?.currentShooter || state?.lastResult?.shooter;
      if (showShooter && shooterName) {
        const color =
          anim.shot?.data?.shooterColor || state?.currentShooterColor || state?.lastResult?.shooterColor || '#38bdf8';
        if (shooterReady) {
          drawPhotorealShooter(
            ctx,
            L,
            anim.time,
            anim.shot,
            shooterName,
            color,
            shooterReady,
            shooterRun,
            shooterWindup,
            shooterKick,
          );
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
