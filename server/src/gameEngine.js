import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PHASES = {
  IDLE: 'IDLE',
  JOIN_QUEUE: 'JOIN_QUEUE',
  KEEPER_PICK: 'KEEPER_PICK',
  SHOOTER_TURN: 'SHOOTER_TURN',
  RUNUP: 'RUNUP',
  RESOLVING: 'RESOLVING',
  MATCH_OVER: 'MATCH_OVER',
};

export const GAME_MODES = {
  CLASSIC: 'classic', // Yayıncı kaleci, chat sırayla şutör
  REVERSE: 'reverse', // Yayıncı şutör, chat sırayla kaleci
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function safeNonNegInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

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

function normalizeGameMode(val) {
  return val === GAME_MODES.REVERSE ? GAME_MODES.REVERSE : GAME_MODES.CLASSIC;
}

export class PenaltyGameEngine {
  constructor({ onStateChange, statsPath, roomId = 'default', channelSlug = '' } = {}) {
    this.onStateChange = onStateChange;
    this.roomId = roomId;
    this.channelSlug = '';
    this.statsPath = null;
    this.saveQueue = Promise.resolve();

    this.settings = {
      gameMode: GAME_MODES.CLASSIC,
      joinCommand: 'join',
      joinDurationSec: 20,
      maxPlayers: 10,
      shotSpeed: 1.0,
      shotDurationSec: 10,
      botMode: false,
    };

    this.activeMode = GAME_MODES.CLASSIC;
    this.phase = PHASES.IDLE;
    this.matchNumber = 1;

    this.queue = [];
    this.currentIndex = -1;
    this.deadline = null;

    // GİZLİ: RUNUP / RESOLVING anına kadar display ekranına ASLA gönderilmez!
    // Klasikte yayıncının kaleci köşesini, ters modda yayıncının şut köşesini tutar.
    this.keeperChoice = null;

    this.activeShot = null;
    this.lastResult = null;

    this.score = {
      chatGoals: 0,
      keeperSaves: 0,
      streamerGoals: 0,
      chatSaves: 0,
      misses: 0,
    };

    this.shooters = new Map();
    this.allTimePlayers = new Map();
    this.streamerStats = {
      goals: 0,
      shotsTaken: 0,
      saves: 0,
      shotsFaced: 0,
    };

    if (statsPath) {
      this.statsPath = statsPath;
      this.loadAllTimeStatsSync();
    } else if (channelSlug) {
      this.setStatsChannel(channelSlug, true);
    }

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

  setStatsChannel(channelSlug, silent = false) {
    const slug = String(channelSlug || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,40}$/i.test(slug)) {
      return { ok: false };
    }
    if (this.channelSlug === slug && this.statsPath) {
      return { ok: true, unchanged: true };
    }

    this.channelSlug = slug;
    this.statsPath = path.resolve(__dirname, '../data', `alltime-${slug}.json`);
    this.allTimePlayers.clear();
    this.streamerStats = { goals: 0, shotsTaken: 0, saves: 0, shotsFaced: 0 };
    this.loadAllTimeStatsSync();

    if (!silent) {
      this.emitUpdate('alltime_loaded');
    }
    return { ok: true, channelSlug: slug };
  }

  loadAllTimeStatsSync() {
    if (!this.statsPath) return;
    try {
      if (!fs.existsSync(this.statsPath)) return;
      const raw = fs.readFileSync(this.statsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.players)) {
          this.allTimePlayers.clear();
          for (const p of parsed.players) {
            const key = String(p?.key || p?.username || '').trim().toLowerCase();
            if (!key) continue;
            this.allTimePlayers.set(key, {
              key,
              username: sanitizeText(p.username || key, 36),
              color: typeof p.color === 'string' ? p.color : '#38bdf8',
              goals: Math.max(0, Math.round(Number(p.goals) || 0)),
              shotsTaken: Math.max(0, Math.round(Number(p.shotsTaken) || 0)),
              saves: Math.max(0, Math.round(Number(p.saves) || 0)),
              shotsFaced: Math.max(0, Math.round(Number(p.shotsFaced) || 0)),
              lastPlayedAt: p.lastPlayedAt || null,
            });
          }
        }
        if (parsed.streamer && typeof parsed.streamer === 'object') {
          this.streamerStats = {
            goals: Math.max(0, Math.round(Number(parsed.streamer.goals) || 0)),
            shotsTaken: Math.max(0, Math.round(Number(parsed.streamer.shotsTaken) || 0)),
            saves: Math.max(0, Math.round(Number(parsed.streamer.saves) || 0)),
            shotsFaced: Math.max(0, Math.round(Number(parsed.streamer.shotsFaced) || 0)),
          };
        }
      }
    } catch (err) {
      console.warn(`[All-Time] İstatistik yüklenemedi: ${err.message}`);
    }
  }

  persistAllTimeStats() {
    if (!this.statsPath) return this.saveQueue;
    const snapshot = JSON.stringify(
      {
        version: 1,
        updatedAt: new Date().toISOString(),
        streamer: { ...this.streamerStats },
        players: [...this.allTimePlayers.values()],
      },
      null,
      2
    );

    this.saveQueue = this.saveQueue
      .then(async () => {
        const dir = path.dirname(this.statsPath);
        await fs.promises.mkdir(dir, { recursive: true });
        const tmp = `${this.statsPath}.tmp`;
        await fs.promises.writeFile(tmp, snapshot, 'utf8');
        await fs.promises.rename(tmp, this.statsPath);
      })
      .catch((err) => {
        console.warn(`[All-Time] İstatistik kaydedilemedi: ${err.message}`);
      });
    return this.saveQueue;
  }

  getAllTimeStats() {
    const all = [...this.allTimePlayers.values()];

    const topScorers = all
      .filter((p) => p.shotsTaken > 0)
      .sort((a, b) => {
        if (b.goals !== a.goals) return b.goals - a.goals;
        const rateA = a.shotsTaken ? a.goals / a.shotsTaken : 0;
        const rateB = b.shotsTaken ? b.goals / b.shotsTaken : 0;
        if (rateB !== rateA) return rateB - rateA;
        if (b.shotsTaken !== a.shotsTaken) return b.shotsTaken - a.shotsTaken;
        return a.username.localeCompare(b.username, 'tr');
      })
      .slice(0, 20)
      .map((p) => ({
        ...p,
        rate: p.shotsTaken > 0 ? Math.round((p.goals / p.shotsTaken) * 100) : 0,
      }));

    const topKeepers = all
      .filter((p) => p.shotsFaced > 0)
      .sort((a, b) => {
        if (b.saves !== a.saves) return b.saves - a.saves;
        const rateA = a.shotsFaced ? a.saves / a.shotsFaced : 0;
        const rateB = b.shotsFaced ? b.saves / b.shotsFaced : 0;
        if (rateB !== rateA) return rateB - rateA;
        if (b.shotsFaced !== a.shotsFaced) return b.shotsFaced - a.shotsFaced;
        return a.username.localeCompare(b.username, 'tr');
      })
      .slice(0, 20)
      .map((p) => ({
        ...p,
        rate: p.shotsFaced > 0 ? Math.round((p.saves / p.shotsFaced) * 100) : 0,
      }));

    return {
      topScorers,
      topKeepers,
      totalPlayers: all.length,
      streamer: { ...this.streamerStats },
    };
  }

  resetAllTimeStats() {
    this.allTimePlayers.clear();
    this.streamerStats = { goals: 0, shotsTaken: 0, saves: 0, shotsFaced: 0 };
    this.persistAllTimeStats();
    this.emitUpdate('alltime_reset');
    return { ok: true };
  }

  exportAllTimeStats() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      channelSlug: this.channelSlug || '',
      streamer: { ...this.streamerStats },
      players: [...this.allTimePlayers.values()],
    };
  }

  importAllTimeStats(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.players)) {
      return { ok: false, error: 'Geçersiz all-time istatistik JSON dosyası.' };
    }
    if (payload.players.length > 2000) {
      return { ok: false, error: 'İçe aktarım limiti aşıldı (en fazla 2000 oyuncu).' };
    }

    const nextPlayers = new Map();
    for (const p of payload.players) {
      if (!p || typeof p !== 'object') continue;
      const key = String(p?.key || p?.username || '').trim().toLowerCase();
      if (!key) continue;

      const shotsTaken = safeNonNegInt(p.shotsTaken);
      const goals = Math.min(safeNonNegInt(p.goals), shotsTaken);
      const shotsFaced = safeNonNegInt(p.shotsFaced);
      const saves = Math.min(safeNonNegInt(p.saves), shotsFaced);
      const rawColor = String(p.color || '').trim();
      const color = /^#[0-9a-f]{3,6}$/i.test(rawColor) ? rawColor : '#38bdf8';
      const lastPlayedAt =
        typeof p.lastPlayedAt === 'string' && !Number.isNaN(Date.parse(p.lastPlayedAt))
          ? new Date(p.lastPlayedAt).toISOString()
          : null;

      nextPlayers.set(key, {
        key,
        username: sanitizeText(p.username || key, 36),
        color,
        goals,
        shotsTaken,
        saves,
        shotsFaced,
        lastPlayedAt,
      });
    }

    if (nextPlayers.size === 0) {
      return { ok: false, error: 'İçe aktarılacak geçerli oyuncu bulunamadı.' };
    }

    if (payload.streamer && typeof payload.streamer === 'object') {
      const shotsTaken = safeNonNegInt(payload.streamer.shotsTaken);
      const goals = Math.min(safeNonNegInt(payload.streamer.goals), shotsTaken);
      const shotsFaced = safeNonNegInt(payload.streamer.shotsFaced);
      const saves = Math.min(safeNonNegInt(payload.streamer.saves), shotsFaced);
      this.streamerStats = { goals, shotsTaken, saves, shotsFaced };
    }

    this.allTimePlayers = nextPlayers;
    this.persistAllTimeStats();
    this.emitUpdate('alltime_imported');
    return { ok: true, totalPlayers: this.allTimePlayers.size };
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

  getCurrentPlayerObj() {
    if (this.currentIndex >= 0 && this.currentIndex < this.queue.length) {
      return this.queue[this.currentIndex];
    }
    return null;
  }

  getCurrentShooterObj() {
    return this.getCurrentPlayerObj();
  }

  /**
   * Yayın ekranına (/) giden güvenli durum.
   * keeperChoice yalnızca RUNUP ve RESOLVING aşamalarında paylaşılır!
   */
  getDisplayState() {
    const currentObj = this.getCurrentPlayerObj();
    const isReverse = this.activeMode === GAME_MODES.REVERSE;
    const revealSecret =
      this.phase === PHASES.RUNUP || this.phase === PHASES.RESOLVING;

    const currentShooter = isReverse ? 'YAYINCI' : currentObj ? currentObj.username : null;
    const currentShooterColor = isReverse
      ? '#f59e0b'
      : currentObj
        ? currentObj.color
        : '#38bdf8';

    const currentKeeper = isReverse
      ? currentObj
        ? currentObj.username
        : null
      : 'YAYINCI';
    const currentKeeperColor = isReverse
      ? currentObj
        ? currentObj.color
        : '#38bdf8'
      : '#38bdf8';

    return {
      roomId: this.roomId,
      phase: this.phase,
      gameMode: this.activeMode,
      matchNumber: this.matchNumber,
      queue: this.queue.map((p) => ({ ...p })),
      currentIndex: this.currentIndex,
      currentPlayer: currentObj ? currentObj.username : null,
      currentPlayerColor: currentObj ? currentObj.color : '#38bdf8',
      currentShooter,
      currentShooterColor,
      currentKeeper,
      currentKeeperColor,
      shotNumber: this.currentIndex >= 0 ? this.currentIndex + 1 : 0,
      totalShots: this.queue.length,
      deadline: this.deadline,
      serverNow: Date.now(),
      activeShot: this.activeShot ? { ...this.activeShot } : null,
      keeperDiveZone: revealSecret ? (isReverse ? this.activeShot?.keeperZone ?? null : this.keeperChoice) : null,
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
      allTime: this.getAllTimeStats(),
    };
  }

  startMatch() {
    this.clearTimers();
    this.activeMode = normalizeGameMode(this.settings.gameMode);
    this.phase = PHASES.JOIN_QUEUE;
    this.queue = [];
    this.currentIndex = -1;
    this.activeShot = null;
    this.lastResult = null;
    this.keeperChoice = null;
    this.score = { chatGoals: 0, keeperSaves: 0, streamerGoals: 0, chatSaves: 0, misses: 0 };

    const joinMs = this.settings.joinDurationSec * 1000;
    this.deadline = Date.now() + joinMs;
    this.tickerMessage =
      this.activeMode === GAME_MODES.REVERSE
        ? `Ters Mod! Kaleye geçmek için chate "${this.settings.joinCommand}" yaz!`
        : `Oynamak için chate "${this.settings.joinCommand}" yaz!`;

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
          this.addPlayerToQueue(name, true);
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

  addPlayerToQueue(username, isBot = false) {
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
      isBot: Boolean(isBot),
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
   * 1. ADIM:
   * - Klasik mod: Yayıncı (kaleci) gizlice atlayacağı köşeyi seçer.
   * - Ters mod: Yayıncı (şutör) gizlice şut vuracağı köşeyi seçer.
   */
  startKeeperPickTurn() {
    this.clearTimers();

    if (this.currentIndex >= this.queue.length) {
      this.finishMatch();
      return;
    }

    const playerObj = this.queue[this.currentIndex];
    playerObj.status = 'shooting';

    this.phase = PHASES.KEEPER_PICK;
    this.keeperChoice = null;
    this.activeShot = null;
    this.lastResult = null;
    this.deadline = null;
    this.tickerMessage =
      this.activeMode === GAME_MODES.REVERSE
        ? `Yayıncı nereye vuracağını seçiyor... (Sıradaki kaleci: ${playerObj.username})`
        : `Yayıncı nereye atlayacağını seçiyor... (Sıradaki atıcı: ${playerObj.username})`;

    this.emitUpdate('keeper_pick');
  }

  /**
   * Yayıncı /panel üzerinden 1-6 arası gizli köşesini seçip kilitler.
   * Kilitlendiği anda chat oyuncusunun süresi (SHOOTER_TURN) başlar!
   */
  selectKeeperCorner(zoneInput) {
    const zone = Number(zoneInput);
    if (!Number.isInteger(zone) || zone < 1 || zone > 6) {
      return { ok: false, error: 'Geçersiz bölge (1–6).' };
    }

    if (this.phase !== PHASES.KEEPER_PICK) {
      return { ok: false, error: 'Köşe şu an seçilemez. Yayıncı seçim aşamasını bekleyin.' };
    }

    this.keeperChoice = zone;
    this.startShooterTurn();
    return { ok: true, zone };
  }

  /**
   * 2. ADIM:
   * - Klasik mod: Sıradaki chatter chate 1-6 yazıp şut köşesini seçer.
   * - Ters mod: Sıradaki chatter chate 1-6 yazıp kaleci atlama köşesini seçer.
   */
  startShooterTurn() {
    this.clearTimers();

    const playerObj = this.getCurrentPlayerObj();
    if (!playerObj) {
      this.finishMatch();
      return;
    }

    this.phase = PHASES.SHOOTER_TURN;
    this.activeShot = null;
    this.lastResult = null;

    const shotMs = this.settings.shotDurationSec * 1000;
    this.deadline = Date.now() + shotMs;
    this.tickerMessage =
      this.activeMode === GAME_MODES.REVERSE
        ? `${playerObj.username} nereye atlayacağını seçiyor... Chate 1–6 yaz!`
        : `${playerObj.username} nereye vuracağını seçiyor... Chate 1–6 yaz!`;

    this.timers.shotTurn = setTimeout(() => {
      this.launchShot(5, true);
    }, shotMs);

    if (this.settings.botMode && playerObj.isBot) {
      const botDelay = 1300 + Math.random() * 1800;
      this.timers.botShot = setTimeout(() => {
        if (this.phase === PHASES.SHOOTER_TURN) {
          const randomZone = Math.floor(Math.random() * 6) + 1;
          this.handleChatMessage({
            username: playerObj.username,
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
  launchShot(chatZone, timedOut = false) {
    if (this.phase !== PHASES.SHOOTER_TURN) return;
    this.clearTimers();

    const playerObj = this.getCurrentPlayerObj();
    if (!playerObj) return;

    const isReverse = this.activeMode === GAME_MODES.REVERSE;
    const shotZone = isReverse ? this.keeperChoice ?? 5 : chatZone;
    const keeperZone = isReverse ? chatZone : this.keeperChoice ?? 5;

    const sameZone = shotZone === keeperZone;
    const sameLane = !sameZone && (shotZone - 1) % 3 === (keeperZone - 1) % 3;
    const isParrySave = sameLane && Math.random() < 0.2;
    const plannedOutcome = sameZone || isParrySave ? 'SAVE' : 'GOAL';

    const speed = clampNum(this.settings.shotSpeed, 0.5, 2.0, 1.0, 1);
    const runupMs = Math.round(760 / Math.pow(speed, 0.55));
    const flightMs = Math.round(580 / speed);

    this.phase = PHASES.RUNUP;
    this.deadline = null;

    this.activeShot = {
      mode: this.activeMode,
      shooter: isReverse ? 'YAYINCI' : playerObj.username,
      shooterColor: isReverse ? '#f59e0b' : playerObj.color,
      keeper: isReverse ? playerObj.username : 'YAYINCI',
      keeperColor: isReverse ? playerObj.color : '#38bdf8',
      shotZone,
      keeperZone,
      outcome: plannedOutcome,
      isParry: isParrySave,
      startedAt: Date.now(),
      runupMs,
      flightMs,
      timedOut,
    };

    this.tickerMessage = isReverse
      ? `Yayıncı topa koşuyor! (Kalede: ${playerObj.username})`
      : `${playerObj.username} topa koşuyor!`;
    this.emitUpdate('runup_started');

    this.timers.runupImpact = setTimeout(() => {
      this.resolveActiveShot();
    }, runupMs + flightMs);
  }

  resolveActiveShot() {
    if (this.phase !== PHASES.RUNUP || !this.activeShot) return;
    this.clearTimers();

    const playerObj = this.getCurrentPlayerObj();
    const isReverse = this.activeShot.mode === GAME_MODES.REVERSE;
    const shotZone = this.activeShot.shotZone;
    const keeperZone = this.activeShot.keeperZone;
    const timedOut = this.activeShot.timedOut;
    const isParry = Boolean(this.activeShot.isParry);

    const outcome = this.activeShot.outcome || (shotZone === keeperZone ? 'SAVE' : 'GOAL');
    const isSave = outcome === 'SAVE';

    if (isReverse) {
      if (isSave) this.score.chatSaves += 1;
      else this.score.streamerGoals += 1;
    } else {
      if (isSave) this.score.keeperSaves += 1;
      else this.score.chatGoals += 1;
    }

    if (playerObj) {
      playerObj.status = outcome;
      playerObj.shotZone = shotZone;
      playerObj.keeperZone = keeperZone;

      const prev = this.shooters.get(playerObj.key) || {
        username: playerObj.username,
        goals: 0,
        attempts: 0,
      };
      prev.username = playerObj.username;
      prev.attempts += 1;
      if (!isSave && !isReverse) prev.goals += 1;
      this.shooters.set(playerObj.key, prev);

      // Kalıcı All-Time istatistiği (test botları hariç tutulur)
      if (!playerObj.isBot) {
        const rec = this.allTimePlayers.get(playerObj.key) || {
          key: playerObj.key,
          username: playerObj.username,
          color: playerObj.color,
          goals: 0,
          shotsTaken: 0,
          saves: 0,
          shotsFaced: 0,
          lastPlayedAt: null,
        };
        rec.username = playerObj.username;
        rec.color = playerObj.color;
        rec.lastPlayedAt = new Date().toISOString();

        if (isReverse) {
          rec.shotsFaced += 1;
          if (isSave) rec.saves += 1;
          this.streamerStats.shotsTaken += 1;
          if (!isSave) this.streamerStats.goals += 1;
        } else {
          rec.shotsTaken += 1;
          if (!isSave) rec.goals += 1;
          this.streamerStats.shotsFaced += 1;
          if (isSave) this.streamerStats.saves += 1;
        }

        this.allTimePlayers.set(playerObj.key, rec);
        this.persistAllTimeStats();
      }
    }

    this.phase = PHASES.RESOLVING;
    this.lastResult = {
      index: this.currentIndex,
      mode: this.activeMode,
      shooter: this.activeShot.shooter,
      shooterColor: this.activeShot.shooterColor,
      keeper: this.activeShot.keeper,
      keeperColor: this.activeShot.keeperColor,
      shotZone,
      keeperZone,
      outcome,
      isParry,
      timedOut,
      resolvedAt: Date.now(),
    };

    const zoneText = `${shotZone} (${ZONE_LABELS[shotZone]})`;
    if (isReverse) {
      this.tickerMessage = isSave
        ? isParry
          ? `PARMAK UCUYLA! Kaleci ${this.activeShot.keeper} aynı şeritteki şutu (${zoneText}) %20 şansla çeldi!`
          : `KURTARIŞ! Kaleci ${this.activeShot.keeper} yayıncının şutunu (${zoneText}) çıkardı!`
        : `GOL! Yayıncı topu ${zoneText} köşesinden ağlara gönderdi!`;
    } else {
      this.tickerMessage = isSave
        ? isParry
          ? `PARMAK UCUYLA! Kaleci ${this.activeShot.shooter}'ın aynı şeritteki şutunu (${zoneText}) %20 şansla çeldi!`
          : `KURTARIŞ! Kaleci ${this.activeShot.shooter}'ın şutunu (${zoneText}) çıkardı!`
        : `GOL! ${this.activeShot.shooter} topu ${zoneText} köşesinden ağlara gönderdi!`;
    }

    this.emitUpdate('resolved');

    // 2.8 saniye sonra sıradaki oyuncu için tekrar Yayıncı Seçimi aşamasına geç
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

    if (this.activeMode === GAME_MODES.REVERSE) {
      if (this.score.chatSaves > this.score.streamerGoals) {
        this.tickerMessage = `Maç bitti — Chat kalecileri kazandı! (${this.score.streamerGoals} : ${this.score.chatSaves})`;
      } else if (this.score.streamerGoals > this.score.chatSaves) {
        this.tickerMessage = `Maç bitti — Yayıncı kazandı! (${this.score.streamerGoals} : ${this.score.chatSaves})`;
      } else {
        this.tickerMessage = `Maç bitti — Berabere! (${this.score.streamerGoals} : ${this.score.chatSaves})`;
      }
    } else if (this.score.chatGoals > this.score.keeperSaves) {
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

      const added = this.addPlayerToQueue(cleanUser, source === 'bot');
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

    // 2) SHOOTER_TURN aşamasında yalnızca sıradaki oyuncunun 1-6 seçimi
    if (this.phase === PHASES.SHOOTER_TURN) {
      const current = this.getCurrentPlayerObj();
      if (!current || cleanUser.toLowerCase() !== current.key) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: 'Sıra başka oyuncuda',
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
      const actionLabel = this.activeMode === GAME_MODES.REVERSE ? 'Atlayış' : 'Şut';
      this.appendChatLog({
        username: cleanUser,
        content: cleanContent,
        source,
        status: 'accepted',
        note: `${actionLabel}: ${zone} (${ZONE_LABELS[zone]})`,
      });
      this.launchShot(zone, false);
      return { handled: true };
    }

    this.appendChatLog({ username: cleanUser, content: cleanContent, source, status: 'ignored' });
    this.emitUpdate('chat');
    return { handled: false };
  }

  updateSettings(patch = {}) {
    if (typeof patch.gameMode === 'string') {
      this.settings.gameMode = normalizeGameMode(patch.gameMode);
      if (this.phase === PHASES.IDLE || this.phase === PHASES.MATCH_OVER) {
        this.activeMode = this.settings.gameMode;
      }
    }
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
    this.activeMode = normalizeGameMode(this.settings.gameMode);
    this.phase = PHASES.IDLE;
    this.queue = [];
    this.currentIndex = -1;
    this.deadline = null;
    this.activeShot = null;
    this.lastResult = null;
    this.keeperChoice = null;
    this.score = { chatGoals: 0, keeperSaves: 0, streamerGoals: 0, chatSaves: 0, misses: 0 };
    this.tickerMessage = 'Oyun sıfırlandı. Kontrol panelinden yeni maç başlatın!';
    this.emitUpdate('reset');
    return { ok: true };
  }
}
