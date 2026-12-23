export const PHASES = {
  IDLE: 'IDLE',
  JOIN_QUEUE: 'JOIN_QUEUE',
  KEEPER_PICK: 'KEEPER_PICK',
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
  '#38bdf8',
  '#c084fc',
  '#fb7185',
  '#4ade80',
  '#fb923c',
  '#facc15',
  '#2dd4bf',
  '#818cf8',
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
      joinDurationSec: 20,
      maxPlayers: 10,
      shotSpeed: 1.0,
      shotDurationSec: 10,
      botMode: false,
    };

    this.phase = PHASES.IDLE;
    this.matchNumber = 1;

    this.queue = [];
    this.currentIndex = -1;
    this.deadline = null;

    // GİZLİ: RUNUP / RESOLVING anına kadar display ekranına ASLA gönderilmez!
    this.keeperChoice = null;

    this.activeShot = null;
    this.lastResult = null;

    this.score = {
      chatGoals: 0,
      keeperSaves: 0,
      misses: 0,
    };

    this.shooters = new Map();
    this.chatLog = [];
    this.tickerMessage = 'Başlamak için kontrol panelinden Başlat butonuna basın!';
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

  getCurrentShooterObj() {
    if (this.currentIndex >= 0 && this.currentIndex < this.queue.length) {
      return this.queue[this.currentIndex];
    }
    return null;
  }

  /**
   * Yayın ekranına (/) giden güvenli durum.
   * keeperChoice yalnızca RUNUP ve RESOLVING aşamalarında paylaşılır!
   */
  getDisplayState() {
    const currentObj = this.getCurrentShooterObj();
    const revealKeeper =
      this.phase === PHASES.RUNUP || this.phase === PHASES.RESOLVING;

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
      keeperDiveZone: revealKeeper ? this.keeperChoice : null,
      lastResult: this.lastResult ? { ...this.lastResult } : null,
      score: { ...this.score },
      settings: { ...this.settings },
      tickerMessage: this.tickerMessage,
    };
  }

  /**
   * Yalnızca ek penceredeki kontrol paneline (/panel) giden durum.
   */
  getPanelState() {
    return {
      ...this.getDisplayState(),
      keeperChoice: this.keeperChoice,
      keeperLocked: this.keeperChoice !== null,
      chatLog: [...this.chatLog],
      lastWebhookAt: this.lastWebhookAt,
    };
  }

  startMatch() {
    this.clearTimers();
    this.phase = PHASES.JOIN_QUEUE;
    this.queue = [];
    this.currentIndex = -1;
    this.activeShot = null;
    this.lastResult = null;
    this.keeperChoice = null;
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

  skipJoinWait() {
    if (this.phase !== PHASES.JOIN_QUEUE) {
      return { ok: false, error: 'Şu an katılım bekleme aşamasında değil.' };
    }
    if (this.queue.length === 0) {
      if (this.settings.botMode) {
        const bots = [...BOT_NAMES]
          .sort(() => Math.random() - 0.5)
          .slice(0, Math.min(5, this.settings.maxPlayers));
        for (const name of bots) {
          this.addPlayerToQueue(name);
        }
      } else {
        return {
          ok: false,
          error: 'Sırada henüz kimse yok! Önce chatten birinin join yazmasını bekleyin.',
        };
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
    this.startKeeperPickTurn();
  }

  /**
   * 1. ADIM: Önce yayıncı (kaleci) nereye atlayacağını seçer!
   */
  startKeeperPickTurn() {
    this.clearTimers();

    if (this.currentIndex >= this.queue.length) {
      this.finishMatch();
      return;
    }

    const shooterObj = this.queue[this.currentIndex];
    shooterObj.status = 'shooting';

    this.phase = PHASES.KEEPER_PICK;
    this.keeperChoice = null;
    this.activeShot = null;
    this.lastResult = null;
    this.deadline = null;
    this.tickerMessage = `Yayıncı nereye atlayacağını seçiyor... (Sıradaki atıcı: ${shooterObj.username})`;

    this.emitUpdate('keeper_pick');
  }

  /**
   * Yayıncı /panel üzerinden 1-6 arası atlayacağı köşeyi seçip kilitler.
   * Kilitlendiği anda chatter'ın şut süresi (SHOOTER_TURN) başlar!
   */
  selectKeeperCorner(zoneInput) {
    const zone = Number(zoneInput);
    if (!Number.isInteger(zone) || zone < 1 || zone > 6) {
      return { ok: false, error: 'Geçersiz kaleci bölgesi (1–6).' };
    }

    if (this.phase !== PHASES.KEEPER_PICK) {
      return { ok: false, error: 'Köşe şu an seçilemez. Yayıncı seçim aşamasını bekleyin.' };
    }

    this.keeperChoice = zone;
    this.startShooterTurn();
    return { ok: true, zone };
  }

  /**
   * 2. ADIM: Yayıncı köşesini seçtikten sonra sıradaki chatter nereye vuracağını seçer!
   */
  startShooterTurn() {
    this.clearTimers();

    const shooterObj = this.getCurrentShooterObj();
    if (!shooterObj) {
      this.finishMatch();
      return;
    }

    this.phase = PHASES.SHOOTER_TURN;
    this.activeShot = null;
    this.lastResult = null;

    const shotMs = this.settings.shotDurationSec * 1000;
    this.deadline = Date.now() + shotMs;
    this.tickerMessage = `${shooterObj.username} nereye vuracağını seçiyor... Chate 1–6 yaz!`;

    this.timers.shotTurn = setTimeout(() => {
      this.launchShot(5, true);
    }, shotMs);

    if (this.settings.botMode && BOT_NAMES.includes(shooterObj.username)) {
      const botDelay = 1300 + Math.random() * 1800;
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
   * 3. ADIM: Chatter köşesini yazdığında koşu + şut + kaleci atlayışı başlar!
   */
  launchShot(shotZone, timedOut = false) {
    if (this.phase !== PHASES.SHOOTER_TURN) return;
    this.clearTimers();

    const shooterObj = this.getCurrentShooterObj();
    if (!shooterObj) return;

    const speed = clampNum(this.settings.shotSpeed, 0.5, 2.0, 1.0, 1);
    const runupMs = Math.round(760 / Math.pow(speed, 0.55));
    const flightMs = Math.round(580 / speed);

    this.phase = PHASES.RUNUP;
    this.deadline = null;

    this.activeShot = {
      shooter: shooterObj.username,
      shooterColor: shooterObj.color,
      shotZone,
      keeperZone: this.keeperChoice ?? 5,
      startedAt: Date.now(),
      runupMs,
      flightMs,
      timedOut,
    };

    this.tickerMessage = `${shooterObj.username} topa koşuyor!`;
    this.emitUpdate('runup_started');

    this.timers.runupImpact = setTimeout(() => {
      this.resolveActiveShot();
    }, runupMs + flightMs);
  }

  resolveActiveShot() {
    if (this.phase !== PHASES.RUNUP || !this.activeShot) return;
    this.clearTimers();

    const shooterObj = this.getCurrentShooterObj();
    const shotZone = this.activeShot.shotZone;
    const keeperZone = this.keeperChoice ?? 5;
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

    // 2.8 saniye sonra sıradaki şutör için tekrar Yayıncı Seçimi (KEEPER_PICK) aşamasına geç
    this.timers.nextShooter = setTimeout(() => {
      this.currentIndex += 1;
      this.startKeeperPickTurn();
    }, 2800);
  }

  finishMatch() {
    this.clearTimers();
    this.phase = PHASES.MATCH_OVER;
    this.deadline = null;
    this.activeShot = null;
    this.keeperChoice = null;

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

    // 2) SHOOTER_TURN aşamasında yalnızca sıradaki atıcının 1-6 seçimi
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
    this.keeperChoice = null;
    this.score = { chatGoals: 0, keeperSaves: 0, misses: 0 };
    this.tickerMessage = 'Oyun sıfırlandı. Kontrol panelinden yeni maç başlatın!';
    this.emitUpdate('reset');
    return { ok: true };
  }
}
