import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { KickWebhookVerifier } from './kickWebhook.js';
import { RoomManager } from './roomManager.js';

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

const app = express();
const server = http.createServer(app);

app.use(
  cors({
    origin(origin, callback) {
      if (isOriginAllowed(origin)) callback(null, true);
      else callback(new Error(`CORS engellendi: ${origin}`));
    },
    methods: ['GET', 'POST'],
    credentials: true,
  })
);

const io = new SocketIOServer(server, {
  cors: {
    origin(origin, callback) {
      if (isOriginAllowed(origin)) callback(null, true);
      else callback(new Error(`Socket CORS engellendi: ${origin}`));
    },
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

let lastWebhookAt = null;

const webhookVerifier = new KickWebhookVerifier({
  publicKeyUrl: process.env.KICK_PUBLIC_KEY_URL,
  staticPublicKey: process.env.KICK_PUBLIC_KEY,
  allowUnverified: ALLOW_UNVERIFIED_WEBHOOKS,
  expectedChannel: KICK_CHANNEL,
});

const roomManager = new RoomManager({
  io,
  isDuplicate: (id) => webhookVerifier.isDuplicate(id),
  onWebhookActivity: () => {
    lastWebhookAt = new Date().toISOString();
  },
});

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    activeRooms: roomManager.rooms.size,
    lastWebhookAt,
  });
});

// Resmi Kick Webhook ucu (rawBody korunur)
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
      return res.status(verification.status).json({
        ok: false,
        error: verification.reason,
      });
    }

    res.status(200).json({ ok: true });

    setImmediate(() => {
      try {
        lastWebhookAt = new Date().toISOString();
        const headerMsgId = req.get('Kick-Event-Message-Id') || '';
        const parsed = webhookVerifier.parseChatMessageEvent(req, req.body);
        if (parsed.ignored) return;
        const dedupId = parsed.messageId || headerMsgId;
        if (dedupId && webhookVerifier.isDuplicate(dedupId)) return;

        roomManager.dispatchWebhookMessage({
          channelSlug: parsed.broadcasterSlug || parsed.channelSlug || KICK_CHANNEL,
          username: parsed.username,
          content: parsed.content,
        });
      } catch (err) {
        console.error('[Kick Webhook] Olay işleme hatası:', err);
      }
    });
  }
);

app.use(express.json({ limit: '128kb' }));

io.on('connection', (socket) => {
  const room = roomManager.getOrCreateRoom(socket.handshake.auth?.roomId);
  socket.data.roomId = room.id;

  const wantsPanel = socket.handshake.auth?.role === 'panel';
  const kickChat = room.kickChatReader.getStatus();

  const joinDisplay = () => {
    socket.data.isPanel = false;
    socket.join(`room:${room.id}:display`);
    socket.emit('display:state', {
      eventTag: 'init',
      state: {
        ...room.engine.getDisplayState(),
        kickChat: kickChat
          ? {
              connected: kickChat.connected,
              channelName: kickChat.channelName,
              channelSlug: kickChat.channelSlug,
            }
          : null,
      },
    });
  };

  if (wantsPanel) {
    if (PANEL_SECRET && !constantTimeSecretMatch(socket.handshake.auth?.secret, PANEL_SECRET)) {
      socket.emit('panel:auth_error', { error: 'Geçersiz panel şifresi.' });
      joinDisplay();
    } else {
      socket.data.isPanel = true;
      socket.join(`room:${room.id}:panel`);
      socket.emit('panel:state', {
        eventTag: 'init',
        state: {
          ...room.engine.getPanelState(),
          kickChat,
        },
      });
    }
  } else {
    joinDisplay();
  }

  const requirePanel = (ack) => {
    if (!socket.data.isPanel) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Yetkisiz işlem.' });
      return false;
    }
    room.lastActivityAt = Date.now();
    return true;
  };

  // Ek penceredeki kontrol panelinden (/panel) gelen oyun aksiyonları
  socket.on('game:start', async ({ channelUrl } = {}, ack) => {
    if (!requirePanel(ack)) return;

    if (!room.engine.settings.botMode) {
      const trimmedUrl = typeof channelUrl === 'string' ? channelUrl.trim() : '';
      if (trimmedUrl) {
        const res = await room.kickChatReader.connect(trimmedUrl);
        if (!res.ok) {
          if (typeof ack === 'function') ack(res);
          return;
        }
        if (res.channelSlug) {
          room.engine.setStatsChannel(res.channelSlug);
        }
      } else if (!room.kickChatReader.getStatus().connected) {
        if (typeof ack === 'function') {
          ack({
            ok: false,
            error: 'Lütfen bir Kick kanal linki girin veya Test modunu (Botlar) açın.',
          });
        }
        return;
      }
    }

    const result = room.engine.startMatch();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:skip_join', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.skipJoinWait();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:pick_keeper', ({ zone } = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.selectKeeperCorner(zone);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:update_settings', (patch = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.updateSettings(patch);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:reset', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.resetMatch();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:reset_alltime', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.resetAllTimeStats();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:export_alltime', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    if (typeof ack === 'function') {
      ack({ ok: true, data: room.engine.exportAllTimeStats() });
    }
  });

  socket.on('game:import_alltime', (payload, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.importAllTimeStats(payload);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:connect_kick', async ({ channelUrl } = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = await room.kickChatReader.connect(channelUrl);
    if (result.ok && result.channelSlug) {
      room.engine.setStatsChannel(result.channelSlug);
    }
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:disconnect_kick', (_payload, ack) => {
    if (!requirePanel(ack)) return;
    room.kickChatReader.disconnect(false);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('game:simulate_chat', ({ username, content } = {}, ack) => {
    if (!requirePanel(ack)) return;
    const result = room.engine.handleChatMessage({
      username: username || 'TestIzleyici',
      content: content || '',
      source: 'sim',
    });
    if (typeof ack === 'function') ack({ ok: true, ...result });
  });
});

server.listen(PORT, () => {
  console.log(`[Kick Penaltı Sunucu] http://localhost:${PORT} adresinde çalışıyor.`);
  console.log(`[Kick Penaltı Sunucu] İzin verilen origin'ler: ${ALLOWED_ORIGINS.join(', ')}`);
  console.log(
    '[Kick Penaltı Sunucu] Çok odalı mod aktif: her oda kendi yayıncısının girdiği Kick kanalına bağlanır.'
  );
});
