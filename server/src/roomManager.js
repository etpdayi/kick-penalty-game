import crypto from 'node:crypto';
import { PenaltyGameEngine } from './gameEngine.js';
import { KickLiveChatReader } from './kickChatReader.js';

const MAX_ROOMS = 100;
const IDLE_TTL_MS = 30 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export function sanitizeRoomId(raw) {
  const trimmed = String(raw || '').trim();
  if (!/^[a-z0-9_-]{4,32}$/i.test(trimmed)) return '';
  return trimmed.toLowerCase();
}

export function generateRoomId() {
  return crypto.randomBytes(4).toString('hex');
}

export class RoomManager {
  constructor({ io, isDuplicate, onWebhookActivity } = {}) {
    this.io = io;
    this.isDuplicate = isDuplicate;
    this.onWebhookActivity = onWebhookActivity;
    this.rooms = new Map();

    this.cleanupTimer = setInterval(() => this.cleanupIdleRooms(), CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  getRoomSocketCount(roomId) {
    const adapterRooms = this.io?.sockets?.adapter?.rooms;
    if (!adapterRooms) return 0;
    const displayCount = adapterRooms.get(`room:${roomId}:display`)?.size || 0;
    const panelCount = adapterRooms.get(`room:${roomId}:panel`)?.size || 0;
    return displayCount + panelCount;
  }

  resolveRoomId(raw) {
    return sanitizeRoomId(raw) || generateRoomId();
  }

  broadcastRoomState(room, eventTag = 'state') {
    if (!this.io || !room) return;
    const kickChat = room.kickChatReader.getStatus();

    this.io.to(`room:${room.id}:display`).emit('display:state', {
      eventTag,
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

    this.io.to(`room:${room.id}:panel`).emit('panel:state', {
      eventTag,
      state: {
        ...room.engine.getPanelState(),
        kickChat,
      },
    });
  }

  closeRoom(id, room) {
    if (!room) return;
    try {
      room.kickChatReader.disconnect(true);
    } catch {
      // yoksay
    }
    try {
      room.engine.clearTimers();
    } catch {
      // yoksay
    }
    this.rooms.delete(id);
  }

  getOrCreateRoom(rawRoomId) {
    const id = this.resolveRoomId(rawRoomId);
    const existing = this.rooms.get(id);
    if (existing) {
      existing.lastActivityAt = Date.now();
      return existing;
    }

    if (this.rooms.size >= MAX_ROOMS) {
      this.cleanupIdleRooms(true);
      if (this.rooms.size >= MAX_ROOMS) {
        let oldestId = null;
        let oldestAt = Infinity;
        for (const [rId, r] of this.rooms.entries()) {
          if (r.lastActivityAt < oldestAt) {
            oldestAt = r.lastActivityAt;
            oldestId = rId;
          }
        }
        if (oldestId) {
          this.closeRoom(oldestId, this.rooms.get(oldestId));
        }
      }
    }

    const room = {
      id,
      engine: null,
      kickChatReader: null,
      lastActivityAt: Date.now(),
    };

    room.engine = new PenaltyGameEngine({
      roomId: id,
      onStateChange: (tag) => this.broadcastRoomState(room, tag),
    });

    room.kickChatReader = new KickLiveChatReader({
      isDuplicate: this.isDuplicate,
      onStatusChange: () => this.broadcastRoomState(room, 'kick_chat_status'),
      onMessage: ({ username, content }) => {
        room.lastActivityAt = Date.now();
        room.engine.recordWebhookActivity();
        this.onWebhookActivity?.();
        room.engine.handleChatMessage({ username, content, source: 'kick' });
      },
    });

    this.rooms.set(id, room);
    return room;
  }

  cleanupIdleRooms(forceOneIfFull = false) {
    const now = Date.now();
    const emptyRooms = [];

    for (const [id, room] of this.rooms.entries()) {
      if (this.getRoomSocketCount(id) > 0) continue;
      if (now - room.lastActivityAt >= IDLE_TTL_MS) {
        this.closeRoom(id, room);
      } else {
        emptyRooms.push([id, room]);
      }
    }

    if (forceOneIfFull && this.rooms.size >= MAX_ROOMS && emptyRooms.length > 0) {
      emptyRooms.sort((a, b) => a[1].lastActivityAt - b[1].lastActivityAt);
      const [oldestEmptyId, oldestEmptyRoom] = emptyRooms[0];
      this.closeRoom(oldestEmptyId, oldestEmptyRoom);
    }
  }

  dispatchWebhookMessage({ channelSlug, username, content }) {
    const slug = String(channelSlug || '').trim().toLowerCase();
    const envChannel = String(process.env.KICK_CHANNEL || '').trim().toLowerCase();
    const targetSlug = slug || envChannel;
    if (!targetSlug) return 0;

    let delivered = 0;
    for (const room of this.rooms.values()) {
      const chatSlug = String(room.kickChatReader.getStatus().channelSlug || '')
        .trim()
        .toLowerCase();
      const engineSlug = String(room.engine.channelSlug || '').trim().toLowerCase();

      if (chatSlug === targetSlug || engineSlug === targetSlug) {
        room.lastActivityAt = Date.now();
        room.engine.recordWebhookActivity();
        room.engine.handleChatMessage({ username, content, source: 'kick' });
        delivered += 1;
      }
    }
    return delivered;
  }

  dispose() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const [id, room] of [...this.rooms.entries()]) {
      this.closeRoom(id, room);
    }
  }
}
