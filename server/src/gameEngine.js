export const PHASES = {
  IDLE: 'IDLE',
  JOIN_QUEUE: 'JOIN_QUEUE',
  SHOOTER_TURN: 'SHOOTER_TURN',
  RUNUP: 'RUNUP',
  RESOLVING: 'RESOLVING',
  MATCH_OVER: 'MATCH_OVER',
};

export const ZONE_LABELS = {
  1: 'Üst Sol',
  2: 'Üst Orta',
  3: 'Üst Sağ',
  4: 'Alt Sol',
  5: 'Alt Orta',
  6: 'Alt Sağ',
};

const PLAYER_COLORS = [
  '#38bdf8', // sky
  '#c084fc', // lavender
  '#fb7185', // pink
  '#4ade80', // green
  '#fb923c', // orange
  '#facc15', // gold
  '#2dd4bf', // teal
  '#818cf8', // indigo
];

const BOT_NAMES = [
  'Striker9',
  'pixelpanda',
  'ElTigre',
  'NoScopeNick',
  'ayse_tr',
  'bigtoe',
  'Kanka42',
  'GolMakinesi',
  'Mert_10',
  'VolkanFC',
  'TopcuEge',
  'ZeynepGS',
];

const CHAT_LOG_LIMIT = 25;

function clampNum(val, min, max, fallback, decimals = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  if (decimals > 0) {
    const f = Math.pow(10, decimals);
    return Math.round(clamped * f) / f;
  }
  return Math.round(clamped);
}

function sanitizeText(str, maxLen = 140) {
  return String(str ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export class PenaltyGameEngine {
  constructor({ onStateChange }) {
    this.onStateChange = onStateChange;

    this.settings = {
      joinCommand: 'join',
      joinDurationSec: 20, // 5 - 60
      maxPlayers: 10, // 2 - 30
      shotSpeed: 1.0, // 0.5 - 2.0
      shotDurationSec: 10, // 4 - 30
      botMode: false,
    };

    this.phase = PHASES.IDLE;
    this.matchNumber = 1;

    // Sıra (Queue): [{ username, key, color, status: 'waiting'|'shooting'|'GOAL'|'SAVE'|'MISS', shotZone, keeperZone }]
    this.queue = [];
    this.currentIndex = -1;

    this.deadline = null; // Unix ms timestamp (JOIN_QUEUE veya SHOOTER_TURN)

    // Aktif şut & canlı kaleci dalışı
    this.activeShot = null; // { shooter, shooterColor, shotZone, startedAt, runupMs, flightMs, timedOut }
    this.keeperDiveZone = 5; // Varsayılan ortada bekler; RUNUP/FLIGHT sırasında yayıncı ←↑→ / A W D ile günceller
    this.keeperDiveLockedAt = null;

    this.lastResult = null; // { shooter, shooterColor, shotZone, keeperZone, outcome: 'GOAL'|'SAVE'|'MISS', timedOut, resolvedAt, index }

    this.score = {
      chatGoals: 0,
      keeperSaves: 0,
      misses: 0,
    };

    // Tüm maçlar boyunca liderlik tablosu
    this.shooters = new Map();
    this.chatLog = [];
    this.tickerMessage = 'Başlamak için Kick kanalını bağla veya Test modunu aç!';
    this.lastWebhookAt = null;

    this.timers = {
      joinQueue: null,
      shotTurn: null,
      runupImpact: null,
      nextShooter: null,
      botJoin: null,
      botShot: null,
    };
  }

  clearTimers() {
    for (const key of Object.keys(this.timers)) {
      if (this.timers[key]) {
        clearTimeout(this.timers[key]);
        this.timers[key] = null;
      }
    }
  }

  emitUpdate(eventTag = 'state') {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(eventTag);
    }
  }

  recordWebhookActivity() {
    this.lastWebhookAt = new Date().toISOString();
  }

  appendChatLog({ username, content, source = 'kick', status = 'info', note = '' }) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      username: sanitizeText(username, 40),
      content: sanitizeText(content, 160),
      source,
      status,
      note: sanitizeText(note, 80),
    };
    this.chatLog.push(entry);
    if (this.chatLog.length > CHAT_LOG_LIMIT) {
      this.chatLog.splice(0, this.chatLog.length - CHAT_LOG_LIMIT);
    }
  }

  getTopShooters(limit = 5) {
    return Array.from(this.shooters.values())
      .filter((s) => s.attempts > 0)
      .sort((a, b) => {
        if (b.goals !== a.goals) return b.goals - a.goals;
        return b.goals / b.attempts - a.goals / a.attempts;
      })
      .slice(0, limit)
      .map((s) => ({
        username: s.username,
        goals: s.goals,
        attempts: s.attempts,
      }));
  }

  getCurrentShooterObj() {
    if (this.currentIndex >= 0 && this.currentIndex < this.queue.length) {
      return this.queue[this.currentIndex];
    }
    return null;
  }

  getPublicState() {
    const currentObj = this.getCurrentShooterObj();
    return {
      phase: this.phase,
      matchNumber: this.matchNumber,
      queue: this.queue.map((p) => ({ ...p })),
      currentIndex: this.currentIndex,
      currentShooter: currentObj ? currentObj.username : null,
      currentShooterColor: currentObj ? currentObj.color : '#38bdf8',
      shotNumber: this.currentIndex >= 0 ? this.currentIndex + 1 : 0,
      totalShots: this.queue.length,
      deadline: this.deadline,
      serverNow: Date.now(),
      activeShot: this.activeShot ? { ...this.activeShot } : null,
      keeperDiveZone: this.keeperDiveZone,
      lastResult: this.lastResult ? { ...this.lastResult } : null,
      score: { ...this.score },
      leaderboard: this.getTopShooters(5),
      settings: { ...this.settings },
      tickerMessage: this.tickerMessage,
      chatLog: [...this.chatLog],
      lastWebhookAt: this.lastWebhookAt,
    };
  }

  /**
   * Yeni bir penaltı maçı başlatır (JOIN_QUEUE aşamasına geçer).
   */
  startMatch() {
    this.clearTimers();
    this.phase = PHASES.JOIN_QUEUE;
    this.queue = [];
    this.currentIndex = -1;
    this.activeShot = null;
    this.lastResult = null;
    this.keeperDiveZone = 5;
    this.keeperDiveLockedAt = null;
    this.score = { chatGoals: 0, keeperSaves: 0, misses: 0 };

    const joinMs = this.settings.joinDurationSec * 1000;
    this.deadline = Date.now() + joinMs;
    this.tickerMessage = `Oynamak için chate "${this.settings.joinCommand}" yaz!`;

    this.timers.joinQueue = setTimeout(() => {
      this.beginShootout();
    }, joinMs);

    if (this.settings.botMode) {
      this.scheduleBotJoins();
    }

    this.emitUpdate('match_started');
    return { ok: true };
  }

  scheduleBotJoins() {
    const targetBots = Math.min(
      this.settings.maxPlayers,
      Math.max(4, Math.min(7, this.settings.maxPlayers))
    );
    const shuffled = [...BOT_NAMES].sort(() => Math.random() - 0.5).slice(0, targetBots);
    let idx = 0;

    const addNextBot = () => {
      if (this.phase !== PHASES.JOIN_QUEUE || !this.settings.botMode) return;
      if (idx >= shuffled.length || this.queue.length >= this.settings.maxPlayers) return;

      const botName = shuffled[idx++];
      this.handleChatMessage({
        username: botName,
        content: this.settings.joinCommand,
        source: 'bot',
      });

      if (idx < shuffled.length && this.phase === PHASES.JOIN_QUEUE) {
        this.timers.botJoin = setTimeout(addNextBot, 750 + Math.random() * 1100);
      }
    };

    this.timers.botJoin = setTimeout(addNextBot, 600);
  }

  /**
   * Katılım süresini erken bitirip penaltı atışlarını hemen başlatır (Boşluk tuşu).
   */
  skipJoinWait() {
    if (this.phase !== PHASES.JOIN_QUEUE) {
      return { ok: false, error: 'Şu an katılım bekleme aşamasında değil.' };
    }
    if (this.queue.length === 0) {
      if (this.settings.botMode) {
        // Test modundaysa hızlıca 5 bot ekle ve başla
        const bots = [...BOT_NAMES].sort(() => Math.random() - 0.5).slice(0, Math.min(5, this.settings.maxPlayers));
        for (const name of bots) {
          this.addPlayerToQueue(name);
        }
      } else {
        return { ok: false, error: 'Sırada henüz kimse yok! Önce chatten birinin join yazmasını bekleyin.' };
      }
    }
    this.beginShootout();
    return { ok: true };
  }

  addPlayerToQueue(username) {
    const clean = sanitizeText(username, 32);
    const key = clean.toLowerCase();
    if (!clean) return false;
    if (this.queue.length >= this.settings.maxPlayers) return false;
    if (this.queue.some((p) => p.key === key)) return false;

    const color = PLAYER_COLORS[this.queue.length % PLAYER_COLORS.length];
    this.queue.push({
      username: clean,
      key,
      color,
      status: 'waiting',
      shotZone: null,
      keeperZone: null,
    });
    return true;
  }

  beginShootout() {
    this.clearTimers();
    if (this.queue.length === 0) {
      this.phase = PHASES.IDLE;
      this.deadline = null;
      this.tickerMessage = 'Kimse katılmadı. Tekrar başlatmak için Başlat butonuna basın.';
      this.emitUpdate('queue_empty');
      return;
    }

    this.currentIndex = 0;
    this.startCurrentShooterTurn();
  }

  startCurrentShooterTurn() {
    this.clearTimers();

    if (this.currentIndex >= this.queue.length) {
      this.finishMatch();
      return;
    }

    const shooterObj = this.queue[this.currentIndex];
    shooterObj.status = 'shooting';

    this.phase = PHASES.SHOOTER_TURN;
    this.activeShot = null;
    this.lastResult = null;
    this.keeperDiveZone = 5;
    this.keeperDiveLockedAt = null;

    const shotMs = this.settings.shotDurationSec * 1000;
    this.deadline = Date.now() + shotMs;
    this.tickerMessage = `Topun başında: ${shooterObj.username} — Chate 1–6 yaz!`;

    this.timers.shotTurn = setTimeout(() => {
      // Süre dolarsa şutör otomatik 5 (veya rastgele değil, adil olarak kaçan/ortaya şut: Fun on Stream gibi süre bitince rastgele veya 5)
      this.launchShot(5, true);
    }, shotMs);

    if (this.settings.botMode && BOT_NAMES.includes(shooterObj.username)) {
      const botDelay = 1300 + Math.random() * 1900;
      this.timers.botShot = setTimeout(() => {
        if (this.phase === PHASES.SHOOTER_TURN) {
          const randomZone = Math.floor(Math.random() * 6) + 1;
          this.handleChatMessage({
            username: shooterObj.username,
            content: String(randomZone),
            source: 'bot',
          });
        }
      }, botDelay);
    }

    this.emitUpdate('shooter_turn');
  }

  /**
   * Şutör köşesini seçtiğinde koşu (Koşu…) ve top uçuşunu başlatır.
   * Yayıncı bu sırada canlı olarak ← ↑ → / A W D tuşlarıyla dalış yapar!
   */
  launchShot(shotZone, timedOut = false) {
    if (this.phase !== PHASES.SHOOTER_TURN) return;
    this.clearTimers();

    const shooterObj = this.getCurrentShooterObj();
    if (!shooterObj) return;

    const speed = clampNum(this.settings.shotSpeed, 0.5, 2.0, 1.0, 1);
    // Hız çarpanına göre gerçekçi koşu + uçuş süresi (1.0x => 780ms koşu + 580ms uçuş)
    const runupMs = Math.round(760 / Math.pow(speed, 0.55));
    const flightMs = Math.round(580 / speed);

    this.phase = PHASES.RUNUP;
    this.deadline = null;
    this.keeperDiveZone = 5; // Şut başlarken kaleci ortada; yayıncı şimdi uçacak!
    this.keeperDiveLockedAt = null;

    this.activeShot = {
      shooter: shooterObj.username,
      shooterColor: shooterObj.color,
      shotZone,
      startedAt: Date.now(),
      runupMs,
      flightMs,
      timedOut,
    };

    this.tickerMessage = `${shooterObj.username} koşuyor! Yayıncı ← ↑ → veya A W D ile uç!`;
    this.emitUpdate('runup_started');

    // Top kaleye ulaştığı anda yayıncının yaptığı dalışa göre sonucu belirle
    this.timers.runupImpact = setTimeout(() => {
      this.resolveActiveShot();
    }, runupMs + flightMs);
  }

  /**
   * Yayıncının canlı kaleci dalış yönünü günceller (← ↑ → / A W D veya 1–6).
   */
  setLiveKeeperDive(zoneInput) {
    const zone = Number(zoneInput);
    if (!Number.isInteger(zone) || zone < 1 || zone > 6) {
      return { ok: false, error: 'Geçersiz kaleci bölgesi (1–6).' };
    }

    if (this.phase !== PHASES.RUNUP && this.phase !== PHASES.SHOOTER_TURN) {
      return { ok: false, error: 'Dalış yalnızca şut aşamasında yapılabilir.' };
    }

    this.keeperDiveZone = zone;
    this.keeperDiveLockedAt = Date.now();
    this.emitUpdate('keeper_dive');
    return { ok: true, zone };
  }

  resolveActiveShot() {
    if (this.phase !== PHASES.RUNUP || !this.activeShot) return;
    this.clearTimers();

    const shooterObj = this.getCurrentShooterObj();
    const shotZone = this.activeShot.shotZone;
    const keeperZone = this.keeperDiveZone || 5;
    const timedOut = this.activeShot.timedOut;

    const isSave = shotZone === keeperZone;
    const outcome = isSave ? 'SAVE' : 'GOAL';

    if (isSave) {
      this.score.keeperSaves += 1;
    } else {
      this.score.chatGoals += 1;
    }

    if (shooterObj) {
      shooterObj.status = outcome;
      shooterObj.shotZone = shotZone;
      shooterObj.keeperZone = keeperZone;

      const prev = this.shooters.get(shooterObj.key) || {
        username: shooterObj.username,
        goals: 0,
        attempts: 0,
      };
      prev.username = shooterObj.username;
      prev.attempts += 1;
      if (!isSave) prev.goals += 1;
      this.shooters.set(shooterObj.key, prev);
    }

    this.phase = PHASES.RESOLVING;
    this.lastResult = {
      index: this.currentIndex,
      shooter: this.activeShot.shooter,
      shooterColor: this.activeShot.shooterColor,
      shotZone,
      keeperZone,
      outcome,
      timedOut,
      resolvedAt: Date.now(),
    };

    const zoneText = `${shotZone} (${ZONE_LABELS[shotZone]})`;
    this.tickerMessage = isSave
      ? `KURTARIŞ! Kaleci ${this.activeShot.shooter}'ın şutunu (${zoneText}) çıkardı!`
      : `GOL! ${this.activeShot.shooter} topu ${zoneText} köşesinden ağlara gönderdi!`;

    this.emitUpdate('resolved');

    // 2.6 saniye sonra sıradaki şutöre geç (akıcı Fun on Stream temposu)
    this.timers.nextShooter = setTimeout(() => {
      this.currentIndex += 1;
      this.startCurrentShooterTurn();
    }, 2600);
  }

  finishMatch() {
    this.clearTimers();
    this.phase = PHASES.MATCH_OVER;
    this.deadline = null;
    this.activeShot = null;

    if (this.score.chatGoals > this.score.keeperSaves) {
      this.tickerMessage = `Maç bitti — Chat kazandı! (${this.score.chatGoals} : ${this.score.keeperSaves})`;
    } else if (this.score.keeperSaves > this.score.chatGoals) {
      this.tickerMessage = `Maç bitti — Kaleci kazandı! (${this.score.chatGoals} : ${this.score.keeperSaves})`;
    } else {
      this.tickerMessage = `Maç bitti — Berabere! (${this.score.chatGoals} : ${this.score.keeperSaves})`;
    }

    this.matchNumber += 1;
    this.emitUpdate('match_over');
  }

  /**
   * Kick canlı chat, webhook veya bot simülatöründen gelen mesajları işler.
   */
  handleChatMessage({ username, content, source = 'kick' }) {
    const cleanUser = sanitizeText(username, 36);
    const cleanContent = sanitizeText(content, 160);
    if (!cleanUser || !cleanContent) return { handled: false };

    const lowered = cleanContent.toLowerCase();
    const joinCmd = (this.settings.joinCommand || 'join').trim().toLowerCase();

    // 1) JOIN_QUEUE aşamasında katılma komutu
    if (this.phase === PHASES.JOIN_QUEUE) {
      const bare = lowered.replace(/^[!/]+/, '');
      const isJoin = lowered === joinCmd || bare === joinCmd;

      if (!isJoin) {
        this.appendChatLog({ username: cleanUser, content: cleanContent, source, status: 'ignored' });
        this.emitUpdate('chat');
        return { handled: false };
      }

      const added = this.addPlayerToQueue(cleanUser);
      if (!added) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: this.queue.length >= this.settings.maxPlayers ? 'Sıra dolu' : 'Zaten sırada',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      this.appendChatLog({
        username: cleanUser,
        content: cleanContent,
        source,
        status: 'accepted',
        note: `Sıraya girdi (#${this.queue.length})`,
      });

      if (this.queue.length >= this.settings.maxPlayers) {
        this.beginShootout();
      } else {
        this.emitUpdate('player_joined');
      }
      return { handled: true };
    }

    // 2) SHOOTER_TURN aşamasında yalnızca aktif şutörün 1-6 seçimi
    if (this.phase === PHASES.SHOOTER_TURN) {
      const current = this.getCurrentShooterObj();
      if (!current || cleanUser.toLowerCase() !== current.key) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: 'Sıra başka atıcıda',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      const normalized = cleanContent.replace(/^[!\s]+/, '').trim();
      const match = /^([1-6])$/.exec(normalized);
      if (!match) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: '1–6 arası köşe yazmalı',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      const zone = Number(match[1]);
      this.appendChatLog({
        username: cleanUser,
        content: cleanContent,
        source,
        status: 'accepted',
        note: `Şut: ${zone} (${ZONE_LABELS[zone]})`,
      });
      this.launchShot(zone, false);
      return { handled: true };
    }

    this.appendChatLog({ username: cleanUser, content: cleanContent, source, status: 'ignored' });
    this.emitUpdate('chat');
    return { handled: false };
  }

  updateSettings(patch = {}) {
    if (typeof patch.joinCommand === 'string') {
      const cmd = sanitizeText(patch.joinCommand, 20).replace(/\s+/g, '');
      if (cmd) this.settings.joinCommand = cmd.toLowerCase();
    }
    if (patch.joinDurationSec !== undefined) {
      this.settings.joinDurationSec = clampNum(patch.joinDurationSec, 5, 60, 20);
    }
    if (patch.maxPlayers !== undefined) {
      this.settings.maxPlayers = clampNum(patch.maxPlayers, 2, 30, 10);
    }
    if (patch.shotSpeed !== undefined) {
      this.settings.shotSpeed = clampNum(patch.shotSpeed, 0.5, 2.0, 1.0, 1);
    }
    if (patch.shotDurationSec !== undefined) {
      this.settings.shotDurationSec = clampNum(patch.shotDurationSec, 4, 30, 10);
    }
    if (typeof patch.botMode === 'boolean') {
      this.settings.botMode = patch.botMode;
    }

    this.emitUpdate('settings_updated');
    return { ok: true, settings: { ...this.settings } };
  }

  resetMatch() {
    this.clearTimers();
    this.phase = PHASES.IDLE;
    this.queue = [];
    this.currentIndex = -1;
    this.deadline = null;
    this.activeShot = null;
    this.lastResult = null;
    this.keeperDiveZone = 5;
    this.score = { chatGoals: 0, keeperSaves: 0, misses: 0 };
    this.tickerMessage = 'Oyun sıfırlandı. Başlat butonuna basarak yeni maç başlat!';
    this.emitUpdate('reset');
    return { ok: true };
  }

  exportScoresJson() {
    return {
      exportedAt: new Date().toISOString(),
      matchNumber: this.matchNumber,
      score: { ...this.score },
      settings: { ...this.settings },
      queue: this.queue,
      shooters: Array.from(this.shooters.values()),
    };
  }
}
