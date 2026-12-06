import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/**
 * Best-effort client IP for rate limiting.
 *
 * With TRUST_PROXY=true, use the rightmost valid address. The configured
 * Render proxy appends the visitor address to any caller-supplied list, so
 * trusting the leftmost address would let callers choose their rate-limit key.
 * Without a valid forwarded entry (or with TRUST_PROXY=false), use the socket.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const fallback = req.socket.remoteAddress ?? 'unknown';
  if (!trustProxy) return fallback;
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded !== 'string' || forwarded.length === 0) return fallback;
  const entries = forwarded.split(',');
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] ?? '';
    const candidate = entry.trim();
    if (candidate.length > 0 && candidate.length <= 45 && isIP(candidate) !== 0) {
      return candidate;
    }
  }
  return fallback;
}
