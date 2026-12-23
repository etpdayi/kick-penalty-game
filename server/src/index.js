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

let kickChatReader = null;

function broadcastState(eventTag = 'state') {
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
    broadcastState(eventTag);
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
    broadcastState('kick_chat_status');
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

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    phase: engine.phase,
    lastWebhookAt: engine.lastWebhookAt,
    kickChat: kickChatReader.getStatus(),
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
        engine.recordWebhookActivity();
        const headerMsgId = req.get('Kick-Event-Message-Id') || '';
        const parsed = webhookVerifier.parseChatMessageEvent(req, req.body);
        if (parsed.ignored) return;
        const dedupId = parsed.messageId || headerMsgId;
        if (dedupId && webhookVerifier.isDuplicate(dedupId)) return;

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

app.use(express.json({ limit: '128kb' }));

io.on('connection', (socket) => {
  const role = socket.handshake.auth?.role === 'panel' ? 'panel' : 'display';
  const kickChat = kickChatReader ? kickChatReader.getStatus() : null;

  if (role === 'panel') {
    socket.data.isPanel = true;
    socket.join('panel');
    socket.emit('panel:state', {
      eventTag: 'init',
      state: {
        ...engine.getPanelState(),
        kickChat,
      },
    });
  } else {
    socket.data.isPanel = false;
    socket.join('display');
    socket.emit('display:state', {
      eventTag: 'init',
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
  }

  // Ek penceredeki kontrol panelinden (/panel) gelen oyun aksiyonları
  socket.on('game:start', async ({ channelUrl } = {}, ack) => {
    if (channelUrl && channelUrl.trim() && !engine.settings.botMode) {
      const res = await kickChatReader.connect(channelUrl.trim());
      if (!res.ok) {
        if (typeof ack === 'function') ack(res);
        return;
      }
    }
    const result = engine.startMatch();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:skip_join', (_payload, ack) => {
    const result = engine.skipJoinWait();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:pick_keeper', ({ zone } = {}, ack) => {
    const result = engine.selectKeeperCorner(zone);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:update_settings', (patch = {}, ack) => {
    const result = engine.updateSettings(patch);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:reset', (_payload, ack) => {
    const result = engine.resetMatch();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:reset_alltime', (_payload, ack) => {
    const result = engine.resetAllTimeStats();
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:import_alltime', (payload, ack) => {
    const result = engine.importAllTimeStats(payload);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:connect_kick', async ({ channelUrl } = {}, ack) => {
    const result = await kickChatReader.connect(channelUrl);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('game:disconnect_kick', (_payload, ack) => {
    kickChatReader.disconnect(false);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('game:simulate_chat', ({ username, content } = {}, ack) => {
    const result = engine.handleChatMessage({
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

  if (KICK_CHANNEL) {
    kickChatReader.connect(KICK_CHANNEL).catch((err) => {
      console.warn(`[Kick Chat] Otomatik başlangıç bağlantısı başarısız: ${err.message}`);
    });
  }
});
