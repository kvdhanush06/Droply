import type { IceServerConfig, ServerPublicConfig } from '../types';

/**
 * Runtime configuration. ICE servers are fetched from the backend so STUN/TURN
 * can be configured with environment variables without rebuilding the bundle.
 */
export const FALLBACK_STUN_URL = 'stun:stun.l.google.com:19302';

const FALLBACK_ICE_SERVERS: IceServerConfig[] = [{ urls: [FALLBACK_STUN_URL] }];

const FALLBACK_CONFIG: ServerPublicConfig = {
  iceServers: FALLBACK_ICE_SERVERS,
  maxRoomPeers: 4,
  roomTtlSeconds: 1800,
  turnEphemeral: false,
};

let cached: Promise<ServerPublicConfig> | null = null;

const isIceUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^(stun|turn|turns):/i.test(value.trim());

/**
 * Turns whatever the server sent into a list we are willing to hand
 * RTCPeerConnection. Every entry is copied into a fresh object, because the
 * ephemeral-credential path below rewrites the array in place - returning the
 * shared fallback here would corrupt it for the rest of the session.
 */
function sanitizeIceServers(raw: unknown): IceServerConfig[] {
  if (!Array.isArray(raw)) return [{ urls: [FALLBACK_STUN_URL] }];
  const servers: IceServerConfig[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const { urls } = record;
    const valid = typeof urls === 'string' ? isIceUrl(urls) : Array.isArray(urls) && urls.every(isIceUrl);
    if (!valid) continue;
    const server: IceServerConfig = { urls: urls as string | string[] };
    if (typeof record.username === 'string' && typeof record.credential === 'string') {
      server.username = record.username;
      server.credential = record.credential;
    }
    servers.push(server);
  }
  return servers.length > 0 ? servers : [{ urls: [FALLBACK_STUN_URL] }];
}

const isStunOnly = (server: IceServerConfig): boolean =>
  typeof server.urls === 'string'
    ? server.urls.startsWith('stun:')
    : server.urls.every((url) => url.startsWith('stun:'));

/**
 * Exchanges the long-lived turnEphemeral flag for short-lived TURN
 * credentials (coturn REST scheme). Credentials are fetched once per page
 * load; a refresh on the same URL would need a reload after their TTL, which
 * comfortably exceeds a normal room session.
 */
async function loadEphemeralTurnServers(): Promise<IceServerConfig[]> {
  const res = await fetch('/api/turn-credentials', { headers: { Accept: 'application/json' } });
  if (!res.ok) return [];
  const data = (await res.json()) as Record<string, unknown>;
  return sanitizeIceServers(data.iceServers);
}

export async function loadServerConfig(): Promise<ServerPublicConfig> {
  cached ??= fetch('/api/config', { headers: { Accept: 'application/json' } })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`config ${res.status}`))))
    .then(async (data: unknown) => {
      const record = (data ?? {}) as Record<string, unknown>;
      const iceServers = sanitizeIceServers(record.iceServers);
      const turnEphemeral = record.turnEphemeral === true;
      if (turnEphemeral) {
        // Ephemeral credentials supersede any static TURN entry; STUN stays.
        const ephemeral = await loadEphemeralTurnServers().catch(() => []);
        if (ephemeral.length > 0) {
          const stunOnly = iceServers.filter(isStunOnly);
          iceServers.length = 0;
          iceServers.push(...stunOnly, ...ephemeral);
        }
      }
      return {
        iceServers,
        maxRoomPeers: typeof record.maxRoomPeers === 'number' ? record.maxRoomPeers : FALLBACK_CONFIG.maxRoomPeers,
        roomTtlSeconds:
          typeof record.roomTtlSeconds === 'number' ? record.roomTtlSeconds : FALLBACK_CONFIG.roomTtlSeconds,
        turnEphemeral,
      } satisfies ServerPublicConfig;
    })
    .catch(() => ({ ...FALLBACK_CONFIG, iceServers: [{ urls: [FALLBACK_STUN_URL] }] }));
  return cached;
}

/** WebSocket URL for the signaling endpoint, derived from the current page. */
export function signalingUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export function isWebRtcSupported(): boolean {
  return (
    typeof RTCPeerConnection !== 'undefined' &&
    typeof RTCPeerConnection.prototype.createDataChannel === 'function'
  );
}