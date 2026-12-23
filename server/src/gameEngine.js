export const PHASES = {
  PICKING: 'PICKING',
  WAITING_JOIN: 'WAITING_JOIN',
  JOIN_POOL: 'JOIN_POOL',
  SHOOTER_TURN: 'SHOOTER_TURN',
  RESOLVING: 'RESOLVING',
};

export const ZONE_LABELS = {
  1: 'Üst Sol',
  2: 'Üst Orta',
  3: 'Üst Sağ',
  4: 'Alt Sol',
  5: 'Alt Orta',
  6: 'Alt Sağ',
};

const JOIN_POOL_DURATION_MS = 5000;
const AUTO_NEXT_DELAY_MS = 4500;
const CHAT_LOG_LIMIT = 25;

function getColumn(zone) {
  // 1-4 => 1 (Sol), 2-5 => 2 (Orta), 3-6 => 3 (Sağ)
  return ((zone - 1) % 3) + 1;
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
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
      joinMode: 'first', // 'first' | 'pool'
      shotDurationSec: 10, // 5 - 30
      cooldownRounds: 1, // 0 - 10
      timeoutZone: 5, // 5 (Alt Orta) | 2 (Üst Orta)
      saveRule: 'exact', // 'exact' | 'column_parry'
      autoNextRound: true,
    };

    this.phase = PHASES.PICKING;
    this.roundNumber = 1;

    // GİZLİ: Sunucu belleğinde kalır, RESOLVING anına kadar display'e ASLA gönderilmez!
    this.keeperChoice = null;

    this.currentShooter = null;
    this.deadline = null; // Unix ms timestamp (JOIN_POOL veya SHOOTER_TURN)
    this.joinPool = []; // [{ username, key }]
    this.lastResult = null; // { shooter, shotZone, keeperZone, outcome: 'GOAL'|'SAVE', saveType: 'EXACT'|'PARRY'|null, timedOut, resolvedAt }

    this.score = {
      keeperSaves: 0,
      chatGoals: 0,
      streak: 0,
      streakHolder: null, // 'KEEPER' | 'CHAT' | null
      bestKeeperStreak: 0,
      bestChatStreak: 0,
    };

    // Map<normalizedUsername, { username, goals, attempts, lastPlayedRound }>
    this.shooters = new Map();

    // Son 25 mesaj
    this.chatLog = [];

    this.tickerMessage = 'Kaleci köşesini seçiyor... Yeni penaltı başlıyor!';
    this.lastWebhookAt = null;

    this.timers = {
      joinPool: null,
      shotTurn: null,
      autoNext: null,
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

  getTopShooters(limit = 5) {
    return Array.from(this.shooters.values())
      .filter((s) => s.attempts > 0)
      .sort((a, b) => {
        if (b.goals !== a.goals) return b.goals - a.goals;
        const rateA = a.goals / a.attempts;
        const rateB = b.goals / b.attempts;
        if (rateB !== rateA) return rateB - rateA;
        return a.attempts - b.attempts;
      })
      .slice(0, limit)
      .map((s) => ({
        username: s.username,
        goals: s.goals,
        attempts: s.attempts,
      }));
  }

  /**
   * Yayın ekranına (display) giden güvenli durum.
   * KRİTİK: keeperChoice yalnızca RESOLVING aşamasında paylaşılır!
   */
  getDisplayState() {
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      currentShooter: this.currentShooter,
      deadline: this.deadline,
      serverNow: Date.now(),
      joinPoolCount: this.joinPool.length,
      joinPoolPreview: this.joinPool.slice(-6).map((p) => p.username),
      // keeperChoice KESİNLİKLE RESOLVING dışında null döner
      keeperChoice: this.phase === PHASES.RESOLVING ? this.keeperChoice : null,
      lastResult: this.lastResult,
      score: { ...this.score },
      leaderboard: this.getTopShooters(5),
      tickerMessage: this.tickerMessage,
      publicSettings: {
        joinMode: this.settings.joinMode,
        shotDurationSec: this.settings.shotDurationSec,
        cooldownRounds: this.settings.cooldownRounds,
        timeoutZone: this.settings.timeoutZone,
        saveRule: this.settings.saveRule,
        autoNextRound: this.settings.autoNextRound,
      },
    };
  }

  /**
   * Yalnızca PANEL_SECRET ile doğrulanmış yayıncı paneline giden durum.
   */
  getPanelState() {
    return {
      ...this.getDisplayState(),
      // Panel kendi seçtiği köşeyi kilitli olarak bilir
      keeperChoice: this.keeperChoice,
      keeperLocked: this.keeperChoice !== null,
      settings: { ...this.settings },
      chatLog: [...this.chatLog],
      lastWebhookAt: this.lastWebhookAt,
    };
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
      source, // 'kick' | 'sim' | 'system'
      status, // 'accepted' | 'ignored' | 'cooldown' | 'info'
      note: sanitizeText(note, 80),
    };

    this.chatLog.push(entry);
    if (this.chatLog.length > CHAT_LOG_LIMIT) {
      this.chatLog.splice(0, this.chatLog.length - CHAT_LOG_LIMIT);
    }
  }

  /**
   * Yayıncı (kaleci) 1-6 arası köşesini seçer ve kilitler.
   */
  setKeeperChoice(zoneInput) {
    const zone = Number(zoneInput);
    if (!Number.isInteger(zone) || zone < 1 || zone > 6) {
      return { ok: false, error: 'Geçersiz kale bölgesi. 1 ile 6 arasında bir sayı seçin.' };
    }

    if (this.phase !== PHASES.PICKING && this.phase !== PHASES.WAITING_JOIN) {
      return {
        ok: false,
        error: 'Köşe yalnızca seçim (PICKING) veya katılım bekleme aşamasında belirlenebilir.',
      };
    }

    this.keeperChoice = zone;

    if (this.phase === PHASES.PICKING) {
      this.phase = PHASES.WAITING_JOIN;
      this.currentShooter = null;
      this.joinPool = [];
      this.deadline = null;
      this.tickerMessage = 'Kaleci hazır! Penaltı atmak için chate "join" yaz!';
    }

    this.emitUpdate('keeper_locked');
    return { ok: true };
  }

  /**
   * Kick webhook veya panel simülatöründen gelen tüm chat mesajlarını işler.
   */
  handleChatMessage({ username, content, source = 'kick' }) {
    const cleanUser = sanitizeText(username, 40);
    const cleanContent = sanitizeText(content, 160);

    if (!cleanUser || !cleanContent) {
      return { handled: false };
    }

    const userKey = cleanUser.toLowerCase();
    const lowered = cleanContent.toLowerCase();

    // 1) PICKING aşamasında join yok sayılır
    if (this.phase === PHASES.PICKING) {
      this.appendChatLog({
        username: cleanUser,
        content: cleanContent,
        source,
        status: 'ignored',
        note: 'Kaleci henüz köşesini seçmedi',
      });
      this.emitUpdate('chat');
      return { handled: false };
    }

    // 2) WAITING_JOIN veya JOIN_POOL aşamasında join komutları
    if (this.phase === PHASES.WAITING_JOIN || this.phase === PHASES.JOIN_POOL) {
      const isJoinCommand =
        lowered === 'join' || lowered === '!join' || lowered === '/join';

      if (!isJoinCommand) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      // Cooldown kontrolü
      const record = this.shooters.get(userKey);
      if (
        record &&
        this.settings.cooldownRounds > 0 &&
        this.roundNumber - record.lastPlayedRound <= this.settings.cooldownRounds
      ) {
        const remaining =
          this.settings.cooldownRounds - (this.roundNumber - record.lastPlayedRound) + 1;
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'cooldown',
          note: `Bekleme süresi (${remaining} tur kaldı)`,
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      if (this.settings.joinMode === 'first') {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'accepted',
          note: 'Şutör seçildi!',
        });
        this.startShooterTurn(cleanUser);
        return { handled: true };
      }

      // 5 sn rastgele havuz modu (JOIN_POOL)
      const alreadyInPool = this.joinPool.some((p) => p.key === userKey);
      if (alreadyInPool) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: 'Zaten havuzda',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      this.joinPool.push({ username: cleanUser, key: userKey });
      this.appendChatLog({
        username: cleanUser,
        content: cleanContent,
        source,
        status: 'accepted',
        note: `Havuza katıldı (#${this.joinPool.length})`,
      });

      if (this.phase === PHASES.WAITING_JOIN) {
        this.phase = PHASES.JOIN_POOL;
        this.deadline = Date.now() + JOIN_POOL_DURATION_MS;
        this.tickerMessage = `Katılım havuzu açıldı! 5 sn içinde chate "join" yaz!`;

        this.clearTimers();
        this.timers.joinPool = setTimeout(() => {
          this.finalizeJoinPool();
        }, JOIN_POOL_DURATION_MS);
      }

      this.emitUpdate('join_pool');
      return { handled: true };
    }

    // 3) SHOOTER_TURN aşamasında yalnızca seçili şutörün 1-6 mesajı
    if (this.phase === PHASES.SHOOTER_TURN) {
      if (!this.currentShooter || userKey !== this.currentShooter.toLowerCase()) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: 'Sıra başka şutörde',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      // Baştaki ! ve boşlukları temizleyip tam 1-6 kontrolü yap
      const normalizedShot = cleanContent.replace(/^[!\s]+/, '').trim();
      const match = /^([1-6])$/.exec(normalizedShot);

      if (!match) {
        this.appendChatLog({
          username: cleanUser,
          content: cleanContent,
          source,
          status: 'ignored',
          note: 'Geçerli köşe (1-6) bekleniyor',
        });
        this.emitUpdate('chat');
        return { handled: false };
      }

      const shotZone = Number(match[1]);
      this.appendChatLog({
        username: cleanUser,
        content: cleanContent,
        source,
        status: 'accepted',
        note: `Şut: ${shotZone} (${ZONE_LABELS[shotZone]})`,
      });

      this.resolveShot(shotZone, false);
      return { handled: true };
    }

    // RESOLVING aşamasında mesajı sadece logla
    this.appendChatLog({
      username: cleanUser,
      content: cleanContent,
      source,
      status: 'ignored',
    });
    this.emitUpdate('chat');
    return { handled: false };
  }

  finalizeJoinPool() {
    this.timers.joinPool = null;
    if (this.phase !== PHASES.JOIN_POOL) return;

    if (this.joinPool.length === 0) {
      this.phase = PHASES.WAITING_JOIN;
      this.deadline = null;
      this.tickerMessage = 'Katılım olmadı. Chate "join" yazarak penaltı kullan!';
      this.emitUpdate('pool_empty');
      return;
    }

    const winner = this.joinPool[Math.floor(Math.random() * this.joinPool.length)];
    this.startShooterTurn(winner.username);
  }

  startShooterTurn(shooterUsername) {
    this.clearTimers();
    this.phase = PHASES.SHOOTER_TURN;
    this.currentShooter = shooterUsername;
    this.joinPool = [];

    const durationMs = this.settings.shotDurationSec * 1000;
    this.deadline = Date.now() + durationMs;
    this.tickerMessage = `${shooterUsername} topun başında! 1–6 arası köşeni yaz!`;

    this.timers.shotTurn = setTimeout(() => {
      this.resolveShot(this.settings.timeoutZone, true);
    }, durationMs);

    this.emitUpdate('shooter_turn');
  }

  /**
   * Süreyi manuel bitirir (SHOOTER_TURN -> varsayılan bölge, JOIN_POOL -> havuzu hemen seç).
   */
  forceFinishTimer() {
    if (this.phase === PHASES.JOIN_POOL) {
      this.clearTimers();
      this.finalizeJoinPool();
      return { ok: true };
    }
    if (this.phase === PHASES.SHOOTER_TURN) {
      this.clearTimers();
      this.resolveShot(this.settings.timeoutZone, true);
      return { ok: true };
    }
    return { ok: false, error: 'Aktif bir geri sayım yok.' };
  }

  /**
   * Şutu sonuçlandırır, kurtarış kurallarını uygular ve RESOLVING aşamasına geçer.
   */
  resolveShot(shotZone, timedOut = false) {
    if (this.phase !== PHASES.SHOOTER_TURN) return;
    this.clearTimers();

    const keeperZone = this.keeperChoice ?? 5;
    const shooter = this.currentShooter || 'İzleyici';
    const userKey = shooter.toLowerCase();

    let isSave = false;
    let saveType = null;

    if (shotZone === keeperZone) {
      isSave = true;
      saveType = 'EXACT';
    } else if (
      this.settings.saveRule === 'column_parry' &&
      getColumn(shotZone) === getColumn(keeperZone)
    ) {
      // Aynı sütunda yüksekliği kaçırsa %50 ihtimalle eldivenden çelme
      if (Math.random() < 0.5) {
        isSave = true;
        saveType = 'PARRY';
      }
    }

    const outcome = isSave ? 'SAVE' : 'GOAL';

    // Skor & seri güncelleme
    if (isSave) {
      this.score.keeperSaves += 1;
      if (this.score.streakHolder === 'KEEPER') {
        this.score.streak += 1;
      } else {
        this.score.streakHolder = 'KEEPER';
        this.score.streak = 1;
      }
      if (this.score.streak > this.score.bestKeeperStreak) {
        this.score.bestKeeperStreak = this.score.streak;
      }
    } else {
      this.score.chatGoals += 1;
      if (this.score.streakHolder === 'CHAT') {
        this.score.streak += 1;
      } else {
        this.score.streakHolder = 'CHAT';
        this.score.streak = 1;
      }
      if (this.score.streak > this.score.bestChatStreak) {
        this.score.bestChatStreak = this.score.streak;
      }
    }

    // Şutör istatistikleri ve cooldown kaydı
    const prev = this.shooters.get(userKey) || {
      username: shooter,
      goals: 0,
      attempts: 0,
      lastPlayedRound: -999,
    };
    prev.username = shooter;
    prev.attempts += 1;
    if (!isSave) {
      prev.goals += 1;
    }
    prev.lastPlayedRound = this.roundNumber;
    this.shooters.set(userKey, prev);

    this.phase = PHASES.RESOLVING;
    this.deadline = null;
    this.lastResult = {
      roundNumber: this.roundNumber,
      shooter,
      shotZone,
      keeperZone,
      outcome,
      saveType,
      timedOut,
      resolvedAt: Date.now(),
    };

    const zoneText = `${shotZone} (${ZONE_LABELS[shotZone]})`;
    const timeoutPrefix = timedOut ? 'Süre doldu! ' : '';
    if (isSave) {
      this.tickerMessage =
        saveType === 'PARRY'
          ? `${timeoutPrefix}İNANILMAZ ÇELME! Kaleci ${shooter}'ın şutunu (${zoneText}) eldiven ucuyla çıkardı!`
          : `${timeoutPrefix}KURTARIŞ! Kaleci ${shooter}'ın köşesini (${zoneText}) okudu!`;
    } else {
      this.tickerMessage = `${timeoutPrefix}GOOOL! ${shooter} topu ${zoneText} köşesinden ağlara gönderdi!`;
    }

    this.emitUpdate('resolved');

    if (this.settings.autoNextRound) {
      this.timers.autoNext = setTimeout(() => {
        this.startNextRound();
      }, AUTO_NEXT_DELAY_MS);
    }
  }

  /**
   * Yeni penaltı turuna geçer (PICKING).
   */
  startNextRound() {
    this.clearTimers();
    this.roundNumber += 1;
    this.phase = PHASES.PICKING;
    this.keeperChoice = null;
    this.currentShooter = null;
    this.deadline = null;
    this.joinPool = [];
    this.tickerMessage = `Tur #${this.roundNumber} — Kaleci köşesini seçiyor...`;
    this.emitUpdate('next_round');
    return { ok: true };
  }

  /**
   * Oyun ayarlarını günceller.
   */
  updateSettings(patch = {}) {
    if (patch.joinMode === 'first' || patch.joinMode === 'pool') {
      this.settings.joinMode = patch.joinMode;
    }
    if (patch.shotDurationSec !== undefined) {
      this.settings.shotDurationSec = clamp(patch.shotDurationSec, 5, 30, 10);
    }
    if (patch.cooldownRounds !== undefined) {
      this.settings.cooldownRounds = clamp(patch.cooldownRounds, 0, 10, 1);
    }
    if (patch.timeoutZone === 2 || patch.timeoutZone === 5) {
      this.settings.timeoutZone = Number(patch.timeoutZone);
    }
    if (patch.saveRule === 'exact' || patch.saveRule === 'column_parry') {
      this.settings.saveRule = patch.saveRule;
    }
    if (typeof patch.autoNextRound === 'boolean') {
      this.settings.autoNextRound = patch.autoNextRound;
    }

    this.emitUpdate('settings_updated');
    return { ok: true, settings: { ...this.settings } };
  }

  /**
   * Skorları ve liderlik tablosunu sıfırlar, yeni tura başlar.
   */
  resetScores() {
    this.clearTimers();
    this.score = {
      keeperSaves: 0,
      chatGoals: 0,
      streak: 0,
      streakHolder: null,
      bestKeeperStreak: 0,
      bestChatStreak: 0,
    };
    this.shooters.clear();
    this.lastResult = null;
    this.roundNumber = 1;
    this.phase = PHASES.PICKING;
    this.keeperChoice = null;
    this.currentShooter = null;
    this.deadline = null;
    this.joinPool = [];
    this.tickerMessage = 'Skorlar sıfırlandı. Kaleci köşesini seçiyor...';
    this.emitUpdate('reset');
    return { ok: true };
  }

  /**
   * Skor ve şutör verilerini JSON dışa aktarım formatında döndürür.
   */
  exportScoresJson() {
    return {
      exportedAt: new Date().toISOString(),
      roundNumber: this.roundNumber,
      score: { ...this.score },
      settings: { ...this.settings },
      shooters: Array.from(this.shooters.values()).map((s) => ({
        username: s.username,
        goals: s.goals,
        attempts: s.attempts,
        accuracy: s.attempts > 0 ? Number(((s.goals / s.attempts) * 100).toFixed(1)) : 0,
      })),
    };
  }
}
