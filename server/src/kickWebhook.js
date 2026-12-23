import crypto from 'node:crypto';

const DEFAULT_PUBLIC_KEY_URL = 'https://api.kick.com/public/v1/public-key';
const KEY_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 saat
const MAX_TIMESTAMP_DRIFT_MS = 5 * 60 * 1000; // 5 dakika replay koruması
const DEDUP_LIMIT = 200;

export class KickWebhookVerifier {
  constructor({
    publicKeyUrl = DEFAULT_PUBLIC_KEY_URL,
    staticPublicKey = '',
    allowUnverified = false,
    expectedChannel = '',
  } = {}) {
    this.publicKeyUrl = publicKeyUrl || DEFAULT_PUBLIC_KEY_URL;
    this.staticPublicKey = (staticPublicKey || '').replace(/\\n/g, '\n').trim();
    this.allowUnverified = Boolean(allowUnverified);
    this.expectedChannel = (expectedChannel || '').trim().toLowerCase();

    this.cachedPublicKey = null;
    this.cachedAt = 0;

    // Son 200 mesaj ID'si için idempotency (dedup) kuyruğu
    this.seenMessageIds = new Set();
    this.seenMessageQueue = [];
  }

  /**
   * Kick resmi /public/v1/public-key ucundan aktif RSA public key'i çeker.
   */
  async getPublicKey(forceRefresh = false) {
    if (this.staticPublicKey) {
      return this.staticPublicKey;
    }

    const now = Date.now();
    if (!forceRefresh && this.cachedPublicKey && now - this.cachedAt < KEY_CACHE_TTL_MS) {
      return this.cachedPublicKey;
    }

    const response = await fetch(this.publicKeyUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Kick public key alınamadı (HTTP ${response.status})`);
    }

    const contentType = response.headers.get('content-type') || '';
    let pem = '';

    if (contentType.includes('application/json')) {
      const json = await response.json();
      pem = json?.data?.public_key || json?.public_key || '';
    } else {
      pem = await response.text();
    }

    pem = String(pem).trim();
    if (!pem.includes('BEGIN PUBLIC KEY') && !pem.includes('BEGIN RSA PUBLIC KEY')) {
      throw new Error('Kick public key yanıtı geçerli PEM formatında değil.');
    }

    this.cachedPublicKey = pem;
    this.cachedAt = now;
    return pem;
  }

  /**
   * Tekrarlanan webhook teslimatlarını engeller (son 200 ID).
   */
  isDuplicate(messageId) {
    if (!messageId) return false;
    if (this.seenMessageIds.has(messageId)) {
      return true;
    }
    this.seenMessageIds.add(messageId);
    this.seenMessageQueue.push(messageId);

    while (this.seenMessageQueue.length > DEDUP_LIMIT) {
      const oldest = this.seenMessageQueue.shift();
      this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  /**
   * Kick resmi webhook-security dokümanına göre RSA-SHA256 imza doğrulaması:
   * Signed Payload = `${Kick-Event-Message-Id}.${Kick-Event-Message-Timestamp}.${rawBody}`
   */
  verifySignatureWithKey(publicKeyPem, messageId, timestamp, rawBody, signatureBase64) {
    const signedContent = `${messageId}.${timestamp}.${rawBody}`;
    const signatureBuf = Buffer.from(signatureBase64, 'base64');
    const dataBuf = Buffer.from(signedContent, 'utf8');

    return crypto.verify('RSA-SHA256', dataBuf, publicKeyPem, signatureBuf);
  }

  /**
   * Gelen Express isteğini Kick webhook başlıklarına göre doğrular.
   */
  async verifyRequest(req) {
    const messageId = req.get('Kick-Event-Message-Id') || '';
    const timestamp = req.get('Kick-Event-Message-Timestamp') || '';
    const signature = req.get('Kick-Event-Signature') || '';
    const eventType = req.get('Kick-Event-Type') || '';
    const rawBody = typeof req.rawBody === 'string' ? req.rawBody : '';

    if (this.allowUnverified) {
      return {
        ok: true,
        unverifiedBypass: true,
        messageId,
        timestamp,
        eventType,
      };
    }

    if (!messageId || !timestamp || !signature) {
      return {
        ok: false,
        status: 401,
        reason: 'Eksik Kick webhook güvenlik başlıkları (Message-Id, Timestamp veya Signature).',
      };
    }

    // Zaman damgası replay kontrolü (ISO-8601 veya Unix saniye/milisaniye)
    const parsedTime = Number.isNaN(Number(timestamp))
      ? Date.parse(timestamp)
      : Number(timestamp) > 1e12
        ? Number(timestamp)
        : Number(timestamp) * 1000;

    if (!Number.isFinite(parsedTime)) {
      return {
        ok: false,
        status: 401,
        reason: 'Geçersiz Kick-Event-Message-Timestamp biçimi.',
      };
    }

    if (Math.abs(Date.now() - parsedTime) > MAX_TIMESTAMP_DRIFT_MS) {
      return {
        ok: false,
        status: 403,
        reason: 'Webhook zaman damgası izin verilen süreyi aştı (replay koruması).',
      };
    }

    try {
      let publicKey = await this.getPublicKey(false);
      let valid = this.verifySignatureWithKey(publicKey, messageId, timestamp, rawBody, signature);

      // Anahtar rotasyonu ihtimaline karşı doğrulama başarısızsa 1 kez taze anahtar çekip tekrar dene
      if (!valid && !this.staticPublicKey) {
        publicKey = await this.getPublicKey(true);
        valid = this.verifySignatureWithKey(publicKey, messageId, timestamp, rawBody, signature);
      }

      if (!valid) {
        return {
          ok: false,
          status: 403,
          reason: 'Kick webhook RSA-SHA256 imzası doğrulanamadı.',
        };
      }

      return {
        ok: true,
        unverifiedBypass: false,
        messageId,
        timestamp,
        eventType,
      };
    } catch (err) {
      return {
        ok: false,
        status: 403,
        reason: `İmza doğrulama hatası: ${err.message}`,
      };
    }
  }

  /**
   * Kick `chat.message.sent` payload'ından kullanıcı adı, içerik, kanal ve mesaj ID'sini çıkarır.
   */
  parseChatMessageEvent(req, body) {
    const headerEventType = (req.get('Kick-Event-Type') || '').trim();
    const eventType = headerEventType || body?.event || body?.type || '';

    if (eventType && eventType !== 'chat.message.sent') {
      return { ignored: true, reason: `Desteklenmeyen olay tipi: ${eventType}` };
    }

    // Resmi Kick API düz üst seviye payload gönderir; sarmalanmış (data/event) formatları da güvenle destekle
    const payload =
      body && typeof body === 'object'
        ? body.sender && typeof body.content === 'string'
          ? body
          : body.data && typeof body.data === 'object'
            ? body.data
            : body.event && typeof body.event === 'object'
              ? body.event
              : body
        : null;

    if (!payload || typeof payload !== 'object') {
      return { ignored: true, reason: 'Geçersiz JSON gövdesi.' };
    }

    const broadcasterSlug = String(
      payload?.broadcaster?.channel_slug ||
        payload?.broadcaster?.slug ||
        payload?.broadcaster?.username ||
        ''
    )
      .trim()
      .toLowerCase();

    if (this.expectedChannel && broadcasterSlug && broadcasterSlug !== this.expectedChannel) {
      return {
        ignored: true,
        reason: `Farklı kanal (${broadcasterSlug}), beklenen: ${this.expectedChannel}`,
      };
    }

    const username = String(
      payload?.sender?.username ||
        payload?.sender?.channel_slug ||
        payload?.sender?.slug ||
        ''
    ).trim();

    const content = typeof payload?.content === 'string' ? payload.content.trim() : '';
    const messageId = String(
      payload?.message_id || req.get('Kick-Event-Message-Id') || ''
    ).trim();

    if (!username || !content) {
      return { ignored: true, reason: 'Gönderen kullanıcı adı veya mesaj içeriği eksik.' };
    }

    return {
      ignored: false,
      eventType: 'chat.message.sent',
      messageId,
      username,
      content,
      broadcasterSlug,
    };
  }
}
