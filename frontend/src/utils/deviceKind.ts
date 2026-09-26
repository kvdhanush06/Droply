import type { DeviceKind } from '../services/transfer/protocol';

/**
 * Best-effort device-kind guess from the user agent, used purely for UI
 * iconography (laptop/phone/tablet in the device list). Self-declared by
 * each peer over the data channel; nothing enforces accuracy.
 */
export function detectDeviceKind(userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''): DeviceKind {
  const ua = userAgent;
  // iPadOS 13+ masquerades as macOS but keeps reporting real touch points.
  const iPadLike =
    /iPad/.test(ua) ||
    (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  if (/iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|Opera Mini/i.test(ua)) return 'phone';
  if (iPadLike || /Android(?!.*Mobile)|Tablet|PlayBook|Silk/i.test(ua)) return 'tablet';
  if (/Mobi|Android/i.test(ua)) return 'phone';
  return 'desktop';
}
