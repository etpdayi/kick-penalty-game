import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { PenaltyGameEngine } from './gameEngine.js';
import { KickWebhookVerifier } from './kickWebhook.js';
import { KickLiveChatReader } from './kickChatReader.js';

const PORT = Number(process.env.PORT || 3001);
const PANEL_SECRET = (process.env.PANEL_SECRET || '').trim();
const ALLOW_UNVERIFIED_WEBHOOKS =
  String(process.env.ALLOW_UNVERIFIED_WEBHOOKS || 'false').toLowerCase() === 'true';
const KICK_CHANNEL = (process.env.KICK_CHANNEL || '').trim();

const ALLOWED_ORIGINS = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

function isOriginAllowed(origin) {
  // Sunucu-sunucu (ör. Kick webhook veya sağlık kontrolü) isteklerinde Origin başlığı olmayabilir
  if (!origin) return true;
  const clean = origin.replace(/\/+$/, '');
  return ALLOWED_ORIGINS.includes(clean);
}

function constantTimeSecretMatch(provided, expected) {
  if (!expected || typeof provided !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

if (!PANEL_SECRET) {
  console.warn(
    '[UYARI] PANEL_SECRET tanımlı değil! Güvenlik nedeniyle panel girişi engellenecektir. .env dosyasına PANEL_SECRET ekleyin.'
  );
}

if (ALLOW_UNVERIFIED_WEBHOOKS) {
  console.warn(
    '[UYARI] ALLOW_UNVERIFIED_WEBHOOKS=true aktif! Bu ayar yalnızca yerel geliştirme içindir, canlı ortamda kapatın.'
  );
}

const app = express();
const server = http.createServer(app);

// CORS yalnızca CLIENT_ORIGIN adreslerine izin verir
const corsOptions = {
  origin(origin, callback) {
    if (isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS engellendi: ${origin}`));
    }
  },
  methods: ['GET', 'POST'],
  credentials: true,
};

app.use(cors(corsOptions));

// Socket.IO kurulumu
const io = new SocketIOServer(server, {
  cors: {
    origin(origin, callback) {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`Socket CORS engellendi: ${origin}`));
      }
    },
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

let kickChatReader = null;

function broadcastAllStates(eventTag = 'state') {
  const kickChat = kickChatReader ? kickChatReader.getStatus() : null;
  io.to('display').emit('display:state', {
    eventTag,
    state: {
      ...engine.getDisplayState(),
      kickChat: kickChat
        ? {
            connected: kickChat.connected,
            channelName: kickChat.channelName,
            channelSlug: kickChat.channelSlug,
          }
        : null,
    },
  });
  io.to('panel').emit('panel:state', {
    eventTag,
    state: {
      ...engine.getPanelState(),
      kickChat,
    },
  });
}

const engine = new PenaltyGameEngine({
  onStateChange(eventTag) {
    broadcastAllStates(eventTag);
  },
});

const webhookVerifier = new KickWebhookVerifier({
  publicKeyUrl: process.env.KICK_PUBLIC_KEY_URL,
  staticPublicKey: process.env.KICK_PUBLIC_KEY,
  allowUnverified: ALLOW_UNVERIFIED_WEBHOOKS,
  expectedChannel: KICK_CHANNEL,
});

kickChatReader = new KickLiveChatReader({
  isDuplicate: (id) => webhookVerifier.isDuplicate(id),
  onStatusChange: () => {
    broadcastAllStates('kick_chat_status');
  },
  onMessage: ({ username, content }) => {
    engine.recordWebhookActivity();
    engine.handleChatMessage({
      username,
      content,
      source: 'kick',
    });
  },
});

// Sağlık ve uyanıklık kontrolü (Render health check)
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    phase: engine.phase,
    lastWebhookAt: engine.lastWebhookAt,
    kickChat: kickChatReader.getStatus(),
  });
});

// Resmi Kick Webhook ucu — JSON parse etmeden ÖNCE ham gövde (rawBody) saklanır!
app.post(
  '/webhooks/kick',
  express.json({
    limit: '256kb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  }),
  async (req, res) => {
    const verification = await webhookVerifier.verifyRequest(req);

    if (!verification.ok) {
      console.warn(`[Kick Webhook] Reddedildi (${verification.status}): ${verification.reason}`);
      return res.status(verification.status).json({
        ok: false,
        error: verification.reason,
      });
    }

    // Kick'e yanıtı bloklamadan hızlıca 200 OK döndür
    res.status(200).json({ ok: true });

    // Asenkron olay işleme (dedup + oyun motoru)
    setImmediate(() => {
      try {
        engine.recordWebhookActivity();

        const headerMsgId = req.get('Kick-Event-Message-Id') || '';
        const parsed = webhookVerifier.parseChatMessageEvent(req, req.body);

        if (parsed.ignored) {
          return;
        }

        const dedupId = parsed.messageId || headerMsgId;
        if (dedupId && webhookVerifier.isDuplicate(dedupId)) {
          return;
        }

        engine.handleChatMessage({
          username: parsed.username,
          content: parsed.content,
          source: 'kick',
        });
      } catch (err) {
        console.error('[Kick Webhook] Olay işleme hatası:', err);
      }
    });
  }
);

// Diğer JSON rotaları
app.use(express.json({ limit: '128kb' }));

// Socket.IO bağlantı ve yetkilendirme
io.on('connection', (socket) => {
  const role = socket.handshake.auth?.role === 'panel' ? 'panel' : 'display';
  const providedSecret = socket.handshake.auth?.secret || '';

  if (role === 'panel') {
    if (!PANEL_SECRET) {
      socket.emit('panel:auth_error', {
        message: 'Sunucuda PANEL_SECRET ortam değişkeni ayarlanmamış.',
      });
      socket.disconnect(true);
      return;
    }

    if (!constantTimeSecretMatch(providedSecret, PANEL_SECRET)) {
      socket.emit('panel:auth_error', {
        message: 'Panel şifresi hatalı. Lütfen PANEL_SECRET değerini kontrol edin.',
      });
      socket.disconnect(true);
      return;
    }

    socket.data.isPanel = true;
    socket.join('panel');
    socket.emit('panel:authenticated', { ok: true });
    socket.emit('panel:state', {
      eventTag: 'init',
      state: {
        ...engine.getPanelState(),
        kickChat: kickChatReader.getStatus(),
      },
    });
  } else {
    socket.data.isPanel = false;
    socket.join('display');
    const kc = kickChatReader.getStatus();
    socket.emit('display:state', {
      eventTag: 'init',
      state: {
        ...engine.getDisplayState(),
        kickChat: {
          connected: kc.connected,
          channelName: kc.channelName,
          channelSlug: kc.channelSlug,
        },
      },
    });
  }

  // Yalnızca yetkili panel aksiyonları
  const requirePanel = (ack) => {
    if (!socket.data.isPanel) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: 'Yetkisiz işlem. Panel şifresi gerekli.' });
      }
      return false;
    }
    return true;
  };

  socket.on('panel:pick_corner', ({ zone } = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = engine.setKeeperChoice(zone);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('panel:next_round', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = engine.startNextRound();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('panel:finish_timer', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = engine.forceFinishTimer();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('panel:update_settings', (patch = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = engine.updateSettings(patch);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('panel:reset_scores', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = engine.resetScores();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('panel:export_scores', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    if (typeof ack === 'function') {
      ack({ ok: true, data: engine.exportScoresJson() });
    }
  });

  socket.on('panel:simulate_chat', ({ username, content } = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = engine.handleChatMessage({
      username: username || 'TestIzleyici',
      content: content || '',
      source: 'sim',
    });
    if (typeof ack === 'function') ack({ ok: true, ...result });
  });

  socket.on('panel:connect_kick_channel', async ({ channelUrl } = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = await kickChatReader.connect(channelUrl);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('panel:disconnect_kick_channel', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    kickChatReader.disconnect(false);
    if (typeof ack === 'function') ack({ ok: true });
  });
});

server.listen(PORT, () => {
  console.log(`[Kick Penaltı Sunucu] http://localhost:${PORT} adresinde çalışıyor.`);
  console.log(`[Kick Penaltı Sunucu] İzin verilen origin'ler: ${ALLOWED_ORIGINS.join(', ')}`);
  console.log(
    `[Kick Penaltı Sunucu] Hedef Kick kanalı: ${KICK_CHANNEL || '(tüm kanallar)'}`
  );

  // KICK_CHANNEL ortam değişkeni tanımlıysa başlangıçta otomatik canlı chate bağlan
  if (KICK_CHANNEL) {
    kickChatReader.connect(KICK_CHANNEL).catch((err) => {
      console.warn(`[Kick Chat] Otomatik başlangıç bağlantısı başarısız: ${err.message}`);
    });
  }
});
