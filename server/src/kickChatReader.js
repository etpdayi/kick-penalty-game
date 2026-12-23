import crypto from 'node:crypto';
import WebSocket from 'ws';

const PING_INTERVAL_MS = 45000;
const RECONNECT_BASE_MS = 3000;
const RECONNECT_MAX_MS = 20000;

/**
 * Kullanıcıdan gelen Kick linkini veya kanal adını temiz slug'a çevirir.
 * Örn: "https://kick.com/pristagna" -> "pristagna"
 *      "kick.com/PrisTagna/chatroom" -> "pristagna"
 *      "@pristagna" -> "pristagna"
 */
export function parseKickChannelSlug(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';

  let cleaned = raw;

  // Tam URL geldiyse pathname'in ilk segmentini al
  try {
    const withProto = /^https?:\/\//i.test(cleaned)
      ? cleaned
      : cleaned.includes('kick.com/')
        ? `https://${cleaned}`
        : null;

    if (withProto) {
      const url = new URL(withProto);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length > 0) {
        cleaned = parts[0];
      }
    }
  } catch {
    // URL değilse düz slug olarak devam et
  }

  cleaned = cleaned.replace(/^@+/, '').split(/[/?#]/)[0].trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,40}$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

export class KickLiveChatReader {
  constructor({ onMessage, onStatusChange, isDuplicate }) {
    this.onMessage = onMessage;
    this.onStatusChange = onStatusChange;
    this.isDuplicate = isDuplicate;

    this.ws = null;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.manualDisconnect = false;

    this.status = {
      connected: false,
      connecting: false,
      channelSlug: '',
      channelName: '',
      channelId: null,
      chatroomId: null,
      error: '',
      lastMessageAt: null,
    };
  }

  getStatus() {
    return { ...this.status };
  }

  emitStatus() {
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(this.getStatus());
    }
  }

  clearTimers() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect(silent = false) {
    this.manualDisconnect = true;
    this.clearTimers();

    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // yoksay
      }
      this.ws = null;
    }

    this.status = {
      connected: false,
      connecting: false,
      channelSlug: '',
      channelName: '',
      channelId: null,
      chatroomId: null,
      error: '',
      lastMessageAt: null,
    };

    if (!silent) {
      this.emitStatus();
    }
  }

  async resolveChannel(slug) {
    const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; KickPenaltyGame/1.0)',
      },
    });

    if (res.status === 404) {
      throw new Error(`"${slug}" adlı Kick kanalı bulunamadı.`);
    }
    if (!res.ok) {
      throw new Error(`Kick kanal bilgisi alınamadı (HTTP ${res.status}).`);
    }

    const data = await res.json();
    const channelId = data?.id;
    const chatroomId = data?.chatroom?.id;
    const channelName = data?.user?.username || data?.slug || slug;

    if (!channelId || !chatroomId) {
      throw new Error(`"${slug}" kanalının chat odası bilgisi alınamadı.`);
    }

    return { channelId, chatroomId, channelName, slug: data?.slug || slug };
  }

  async negotiatePusherCredentials(channelId) {
    const fallback = {
      appKey: (process.env.KICK_PUSHER_KEY || '34bf7a0ff419a2a775b9').trim(),
      cluster: (process.env.KICK_PUSHER_CLUSTER || 'us2').trim(),
    };

    try {
      const res = await fetch(
        `https://web.kick.com/api/v1/realtime/channels/${channelId}/chat/connection`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (compatible; KickPenaltyGame/1.0)',
          },
          body: JSON.stringify({
            client: { id: crypto.randomUUID(), type: 'web' },
            capabilities: {
              accepted_providers: [{ provider: 'pusher' }],
            },
          }),
        }
      );

      if (!res.ok) {
        console.warn(
          `[Kick Chat] Realtime negotiation HTTP ${res.status}, varsayılan Pusher anahtarına düşülüyor.`
        );
        return fallback;
      }

      const json = await res.json();
      const conn = json?.data?.connections?.find((c) => c.provider === 'pusher');
      const appKey = conn?.credentials?.app_key;
      const cluster = conn?.credentials?.cluster || 'us2';

      if (!appKey) return fallback;
      return { appKey, cluster };
    } catch (err) {
      console.warn(`[Kick Chat] Negotiation hatası (${err.message}), varsayılan Pusher anahtarına düşülüyor.`);
      return fallback;
    }
  }

  async connect(channelInput) {
    const slug = parseKickChannelSlug(channelInput);
    if (!slug) {
      return {
        ok: false,
        error: 'Geçerli bir Kick kanal linki veya adı girin (ör. https://kick.com/pristagna).',
      };
    }

    // Önceki bağlantıyı temizle
    this.disconnect(true);
    this.manualDisconnect = false;
    this.reconnectAttempts = 0;

    this.status = {
      connected: false,
      connecting: true,
      channelSlug: slug,
      channelName: slug,
      channelId: null,
      chatroomId: null,
      error: '',
      lastMessageAt: null,
    };
    this.emitStatus();

    try {
      const info = await this.resolveChannel(slug);
      this.status.channelId = info.channelId;
      this.status.chatroomId = info.chatroomId;
      this.status.channelName = info.channelName;
      this.status.channelSlug = info.slug;

      await this.openSocket();
      return {
        ok: true,
        channelSlug: info.slug,
        channelName: info.channelName,
        chatroomId: info.chatroomId,
      };
    } catch (err) {
      console.error(`[Kick Chat] Bağlantı hatası (${slug}):`, err.message);
      this.status.connecting = false;
      this.status.connected = false;
      this.status.error = err.message || 'Kick chat bağlantısı kurulamadı.';
      this.emitStatus();
      return { ok: false, error: this.status.error };
    }
  }

  async openSocket() {
    if (this.manualDisconnect || !this.status.channelId || !this.status.chatroomId) return;

    this.clearTimers();
    const { appKey, cluster } = await this.negotiatePusherCredentials(this.status.channelId);
    const wsUrl = `wss://ws-${cluster}.pusher.com/app/${appKey}?protocol=7&client=js&version=8.4.0-rc2&flash=false`;

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.on('open', () => {
      console.log(`[Kick Chat] WebSocket açıldı: ${this.status.channelName}`);
    });

    ws.on('message', (raw) => {
      try {
        const packet = JSON.parse(String(raw));
        const eventName = packet?.event || '';

        if (eventName === 'pusher:connection_established') {
          ws.send(
            JSON.stringify({
              event: 'pusher:subscribe',
              data: {
                auth: '',
                channel: `chatrooms.${this.status.chatroomId}.v2`,
              },
            })
          );
          return;
        }

        if (eventName === 'pusher_internal:subscription_succeeded') {
          this.reconnectAttempts = 0;
          this.status.connected = true;
          this.status.connecting = false;
          this.status.error = '';
          this.emitStatus();
          console.log(
            `[Kick Chat] Canlı chat dinleniyor: ${this.status.channelName} (chatroom ${this.status.chatroomId})`
          );

          this.pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
            }
          }, PING_INTERVAL_MS);
          return;
        }

        if (eventName === 'pusher:error') {
          const errData =
            typeof packet.data === 'string' ? JSON.parse(packet.data) : packet.data;
          console.warn('[Kick Chat] Pusher hatası:', errData);
          return;
        }

        if (eventName === 'App\\Events\\ChatMessageEvent') {
          const payload =
            typeof packet.data === 'string' ? JSON.parse(packet.data) : packet.data;

          const messageId = String(payload?.id || '').trim();
          const username = String(
            payload?.sender?.username || payload?.sender?.slug || ''
          ).trim();
          const content = typeof payload?.content === 'string' ? payload.content.trim() : '';

          if (!username || !content) return;
          if (messageId && typeof this.isDuplicate === 'function' && this.isDuplicate(messageId)) {
            return;
          }

          this.status.lastMessageAt = new Date().toISOString();

          if (typeof this.onMessage === 'function') {
            this.onMessage({ username, content, messageId });
          }
        }
      } catch (err) {
        console.error('[Kick Chat] Mesaj ayrıştırma hatası:', err.message);
      }
    });

    ws.on('error', (err) => {
      console.error('[Kick Chat] WebSocket hatası:', err.message);
    });

    ws.on('close', () => {
      this.clearTimers();
      if (this.ws === ws) {
        this.ws = null;
      }

      if (this.manualDisconnect) return;

      this.status.connected = false;
      this.status.connecting = true;
      this.emitStatus();

      this.reconnectAttempts += 1;
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * this.reconnectAttempts);
      console.log(`[Kick Chat] Bağlantı koptu, ${Math.round(delay / 1000)} sn sonra yeniden bağlanılacak...`);

      this.reconnectTimer = setTimeout(() => {
        this.openSocket().catch((err) => {
          this.status.connecting = false;
          this.status.error = err.message;
          this.emitStatus();
        });
      }, delay);
    });
  }
}
