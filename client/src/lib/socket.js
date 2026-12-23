import { io } from 'socket.io-client';

export function getSocketUrl() {
  const envUrl = import.meta.env.VITE_SOCKET_URL;
  if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
    return envUrl.trim().replace(/\/+$/, '');
  }
  return 'http://localhost:3001';
}

export function createDisplaySocket() {
  return io(getSocketUrl(), {
    auth: { role: 'display' },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });
}

export function createPanelSocket(secret) {
  return io(getSocketUrl(), {
    auth: {
      role: 'panel',
      secret: secret || '',
    },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1200,
    reconnectionDelayMax: 5000,
  });
}
