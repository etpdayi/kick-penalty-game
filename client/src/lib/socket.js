import { io } from 'socket.io-client';

export function getSocketUrl() {
  const envUrl = import.meta.env.VITE_SOCKET_URL;
  if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
    return envUrl.trim().replace(/\/+$/, '');
  }
  return 'http://localhost:3001';
}

export function createDisplaySocket(roomId) {
  return io(getSocketUrl(), {
    auth: {
      role: 'display',
      roomId: roomId || '',
    },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });
}

export function createPanelSocket(roomId, secret) {
  return io(getSocketUrl(), {
    auth: {
      role: 'panel',
      roomId: roomId || '',
      secret: secret || '',
    },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1200,
    reconnectionDelayMax: 5000,
  });
}
