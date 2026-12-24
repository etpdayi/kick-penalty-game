export const ROOM_STORAGE_KEY = 'kick_penalty_room_id';
export const CHANNEL_STORAGE_PREFIX = 'kick_penalty_channel_';

const ROOM_ID_RE = /^[a-z0-9_-]{4,32}$/i;

export function sanitizeRoomId(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!ROOM_ID_RE.test(trimmed)) return '';
  return trimmed.toLowerCase();
}

export function generateRoomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8).toLowerCase();
  }
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0').toLowerCase();
}

function safeGetStorage(key) {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function safeSetStorage(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    // localStorage kullanılamıyorsa sessizce geç
  }
}

export function getOrCreateRoomId(searchParams) {
  const fromUrl = sanitizeRoomId(searchParams?.get?.('room'));
  if (fromUrl) {
    safeSetStorage(ROOM_STORAGE_KEY, fromUrl);
    return fromUrl;
  }

  const fromStorage = sanitizeRoomId(safeGetStorage(ROOM_STORAGE_KEY));
  if (fromStorage) {
    return fromStorage;
  }

  const fresh = generateRoomId();
  safeSetStorage(ROOM_STORAGE_KEY, fresh);
  return fresh;
}

export function createFreshRoomId() {
  const fresh = generateRoomId();
  safeSetStorage(ROOM_STORAGE_KEY, fresh);
  return fresh;
}

export function getSavedChannel(roomId) {
  const clean = sanitizeRoomId(roomId);
  if (!clean) return '';
  return safeGetStorage(`${CHANNEL_STORAGE_PREFIX}${clean}`);
}

export function saveChannel(roomId, url) {
  const clean = sanitizeRoomId(roomId);
  if (!clean || typeof url !== 'string') return;
  safeSetStorage(`${CHANNEL_STORAGE_PREFIX}${clean}`, url.trim());
}

export function buildRoomUrl(pathname, roomId, extraParams = {}) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
  const url = new URL(pathname, origin);
  const clean = sanitizeRoomId(roomId);
  if (clean) {
    url.searchParams.set('room', clean);
  }
  for (const [key, value] of Object.entries(extraParams || {})) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}
