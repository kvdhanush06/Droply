import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { createHmac, randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { AppConfig } from './config.js';
import type { Logger } from './logger.js';
import { clientIp } from './clientIp.js';
import { KeyedRateLimiter } from './rateLimit.js';

const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);
const gzipSync = zlib.gzipSync;
const brotliSync = zlib.brotliCompressSync;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

/**
 * Types worth compressing. PNG and the icon formats are already deflated;
 * running them through gzip costs CPU and saves nothing.
 */
const COMPRESSIBLE = /^(text\/|application\/(json|xml|javascript|manifest\+json)|image\/svg)/;

/** Below this size the dictionary costs more than the compression saves. */
const MIN_COMPRESS_BYTES = 1024;

/**
 * Above this size the file is left alone. The bundle is a few hundred KB and
 * the icons are a handful, so everything worth compressing lands well under
 * the cap; anything larger would be a media file that gzip would not shrink.
 */
const COMPRESSION_BUFFER_LIMIT = 4 * 1024 * 1024;

/** Cache-busted Vite assets live under /assets and may be cached forever. */
const IMMUTABLE_PREFIX = '/assets/';

type Encoding = 'br' | 'gzip' | 'identity';

async function statOrNull(filePath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(filePath);
  } catch {
    return null;
  }
}

function negotiatedEncoding(header: string | undefined, type: string, size: number): Encoding {
  if (!header || !COMPRESSIBLE.test(type) || size < MIN_COMPRESS_BYTES) return 'identity';
  const qualities = new Map<string, number>();
  for (const item of header.toLowerCase().split(',')) {
    const [namePart, ...parameters] = item.trim().split(';');
    const name = (namePart ?? '').trim();
    if (!name) continue;
    let quality = 1;
    for (const parameter of parameters) {
      const [key, value] = parameter.trim().split('=', 2);
      if (key === 'q') {
        quality = value && /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(value) ? Number(value) : 0;
        break;
      }
    }
    if (!qualities.has(name)) qualities.set(name, quality);
  }

  const wildcardQuality = qualities.get('*');
  const qualityFor = (encoding: Encoding): number => {
    const explicitQuality = qualities.get(encoding);
    if (explicitQuality !== undefined) return explicitQuality;
    if (encoding === 'identity') return wildcardQuality === 0 ? 0 : 1;
    return wildcardQuality ?? 0;
  };

  return (['br', 'gzip', 'identity'] as const)
    .map((encoding, preference) => ({ encoding, quality: qualityFor(encoding), preference }))
    .filter(({ quality }) => quality > 0)
    .sort((left, right) => right.quality - left.quality || left.preference - right.preference)[0]?.encoding ?? 'identity';
}

async function compress(body: Buffer, encoding: Exclude<Encoding, 'identity'>): Promise<Buffer> {
  if (encoding === 'br') {
    return brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
  }
  return gzip(body, { level: 6 });
}

function setSecurityHeaders(res: http.ServerResponse, hstsEnabled: boolean): void {
  if (hstsEnabled) {
    // TLS is expected to terminate at the operator's reverse proxy; this
    // header only makes sense when every request reaches the browser over it.
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "worker-src 'self' blob:",
      "connect-src 'self' ws: wss:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  acceptEncoding?: string,
  headOnly = false,
): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const encoding = headOnly ? 'identity' : negotiatedEncoding(acceptEncoding, 'application/json', payload.byteLength);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
  };
  if (encoding === 'identity') {
    res.writeHead(status, { ...headers, 'Content-Length': payload.byteLength });
    res.end(headOnly ? undefined : payload);
    return;
  }
  // sendJson is synchronous by signature, so the encoding runs inline. These
  // bodies are a few hundred bytes, which is below every threshold that would
  // make this worth making async.
  const compressed = encoding === 'br'
    ? brotliSync(payload, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
    : gzipSync(payload, { level: 6 });
  res.writeHead(status, {
    ...headers,
    'Content-Length': compressed.byteLength,
    'Content-Encoding': encoding,
  });
  res.end(headOnly ? undefined : compressed);
}

export function createHttpServer(
  config: AppConfig,
  logger: Logger,
): http.Server {
  const root = path.resolve(config.staticDir);
  /** Per-IP limiter for the ephemeral TURN credential endpoint. */
  const turnLimiter = new KeyedRateLimiter(30);

  /**
   * Issues short-lived TURN credentials using the coturn REST scheme:
   * username = "<expiry>:<nonce>", password = base64(HMAC-SHA1(secret, username)).
   * Static TURN credentials from /api/config stay available as the simpler
   * alternative; configure TURN_SECRET to switch to this mode.
   */
  function buildEphemeralTurnResponse(): { username: string; credential: string; ttlSeconds: number; iceServers: unknown[] } {
    const expiry = Math.floor(Date.now() / 1000) + config.turnCredentialTtlSeconds;
    const username = `${expiry}:${randomBytes(6).toString('hex')}`;
    const credential = createHmac('sha1', config.turnSecret ?? '').update(username).digest('base64');
    return {
      username,
      credential,
      ttlSeconds: config.turnCredentialTtlSeconds,
      iceServers: [{ urls: config.turnUrls, username, credential }],
    };
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      logger.error('http_error', { message: err instanceof Error ? err.message : 'unknown' });
      if (!res.headersSent) {
        setSecurityHeaders(res, config.hstsEnabled);
        sendJson(res, 500, { error: 'Internal server error' });
      } else {
        res.destroy();
      }
    });
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    setSecurityHeaders(res, config.hstsEnabled);
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    const headOnly = method === 'HEAD';
    const acceptEncoding = req.headers['accept-encoding'];

    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }

    if (pathname === '/health') {
      // Deliberately minimal: an uptime probe only needs to know the process
      // is answering. Room and connection counts are traffic shape, and an
      // operator debugging a slow day can read those off the logs instead.
      sendJson(res, 200, { status: 'ok' }, acceptEncoding, headOnly);
      return;
    }

    if (pathname === '/api/config') {
      sendJson(
        res,
        200,
        {
          iceServers: config.iceServers,
          maxRoomPeers: config.maxRoomPeers,
          roomTtlSeconds: Math.round(config.roomTtlMs / 1000),
          turnEphemeral: config.turnUrls.length > 0 && config.turnSecret !== null,
        },
        acceptEncoding,
        headOnly,
      );
      return;
    }

    if (pathname === '/api/turn-credentials') {
      if (config.turnUrls.length === 0) {
        sendJson(res, 404, { error: 'TURN is not configured on this server.' });
        return;
      }
      if (config.turnSecret === null) {
        sendJson(res, 404, { error: 'Ephemeral TURN credentials are not enabled; use static credentials from /api/config.' });
        return;
      }
      if (!turnLimiter.allow(clientIp(req, config.trustProxy))) {
        sendJson(res, 429, { error: 'Too many credential requests. Slow down.' });
        return;
      }
      sendJson(res, 200, buildEphemeralTurnResponse(), acceptEncoding, headOnly);
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not found' }, acceptEncoding, headOnly);
      return;
    }

    await serveStatic(pathname, headOnly, res, acceptEncoding);
  }

  async function serveStatic(
    pathname: string,
    headOnly: boolean,
    res: http.ServerResponse,
    acceptEncoding: string | undefined,
  ): Promise<void> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      sendJson(res, 400, { error: 'Bad request' });
      return;
    }

    // Normalize and confine to the static root (path traversal protection).
    const resolved = path.resolve(root, `.${decoded}`);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }

    let filePath = resolved;
    let stat = await statOrNull(filePath);

    if (stat?.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = await statOrNull(filePath);
    }

    if (!stat || !stat.isFile()) {
      // SPA fallback: client-side routes serve index.html.
      const hasExtension = path.extname(decoded) !== '';
      if (!hasExtension) {
        const indexPath = path.join(root, 'index.html');
        try {
          const indexStat = await fs.promises.stat(indexPath);
          await streamFile(indexPath, indexStat, headOnly, res, 'no-cache', acceptEncoding);
          return;
        } catch {
          sendJson(res, 404, { error: 'Not found' });
          return;
        }
      }
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    const cacheControl = decoded.startsWith(IMMUTABLE_PREFIX)
      ? 'public, max-age=31536000, immutable'
      : path.basename(filePath) === 'index.html'
        ? 'no-cache'
        : 'public, max-age=3600';
    await streamFile(filePath, stat, headOnly, res, cacheControl, acceptEncoding);
  }

  return server;
}

async function streamFile(
  filePath: string,
  stat: fs.Stats,
  headOnly: boolean,
  res: http.ServerResponse,
  cacheControl: string,
  acceptEncoding: string | undefined,
): Promise<void> {
  const type = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  const encoding = headOnly ? 'identity' : negotiatedEncoding(acceptEncoding, type, stat.size);

  // Compressed responses need a Content-Length up front, so small-to-medium
  // files are buffered and measured. Anything large streams untouched: the
  // asset is already cacheable forever, so the bytes cost a CDN and a CPU
  // pass per cold miss, and a streaming encoder here would add complexity for
  // no measurable win.
  if (encoding !== 'identity' && stat.size <= COMPRESSION_BUFFER_LIMIT) {
    const original = await fs.promises.readFile(filePath);
    const body = await compress(original, encoding);
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.byteLength,
      'Cache-Control': cacheControl,
      'Content-Encoding': encoding,
      Vary: 'Accept-Encoding',
    });
    res.end(headOnly ? undefined : body);
    return;
  }

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    Vary: 'Accept-Encoding',
  });
  if (headOnly) {
    res.end();
    return;
  }
  await pipeline(fs.createReadStream(filePath), res);
}
