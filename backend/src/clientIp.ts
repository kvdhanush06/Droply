import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/**
 * Best-effort client IP for rate limiting.
 *
 * With TRUST_PROXY=true the X-Forwarded-For list is honored: entries are
 * trimmed and the first entry that parses as a real IP address wins, so a
 * malformed or empty injected entry cannot poison the key. Without a valid
 * forwarded entry (or with TRUST_PROXY=false) the socket address is used.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const fallback = req.socket.remoteAddress ?? 'unknown';
  if (!trustProxy) return fallback;
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded !== 'string' || forwarded.length === 0) return fallback;
  for (const entry of forwarded.split(',')) {
    const candidate = entry.trim();
    if (candidate.length > 0 && candidate.length <= 45 && isIP(candidate) !== 0) {
      return candidate;
    }
  }
  return fallback;
}
