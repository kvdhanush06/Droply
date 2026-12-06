import type { DeviceKind } from '../services/transfer/protocol';

/**
 * Best-effort device-kind guess from the user agent, used purely for UI
 * iconography (laptop/phone/tablet in the device list). Self-declared by
 * each peer over the data channel; nothing enforces accuracy.
 */
export function detectDeviceKind(userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''): DeviceKind {
  // iPadOS 13+ masquerades as macOS but keeps reporting real touch points.
  const iPadLike =
    /iPad/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  if (/iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|Opera Mini/i.test(userAgent)) return 'phone';
  if (iPadLike || /Android(?!.*Mobile)|Tablet|PlayBook|Silk/i.test(userAgent)) return 'tablet';
  if (/Mobi|Android/i.test(userAgent)) return 'phone';
  return 'desktop';
}
