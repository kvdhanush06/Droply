/**
 * Local device identity. The device name is chosen by the user, stored only
 * in this tab's sessionStorage and shared with room peers over the
 * encrypted data channel (never with the signaling server).
 */
import { stripInvisible } from './safeText';

const STORAGE_KEY = 'droply-device-name';
const LEGACY_STORAGE_KEY = 'droply-device-name';
export const MAX_DEVICE_NAME_LENGTH = 40;

/**
 * Trims, strips invisible characters and caps the length. Returns null when
 * nothing usable remains. Applied to local input AND to names received from
 * peers (untrusted data — always rendered as text nodes by React).
 */
export function sanitizeDeviceName(raw: string): string | null {
  const trimmed = stripInvisible(raw).trim().slice(0, MAX_DEVICE_NAME_LENGTH).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function loadDeviceName(): string | null {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    return stored ? sanitizeDeviceName(stored) : null;
  } catch {
    return null; // storage unavailable (private mode, hardened browser)
  }
}

export function saveDeviceName(name: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, name);
  } catch {
    /* storage unavailable — the name still lives in memory */
  }
}
