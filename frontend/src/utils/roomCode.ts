/** Client-side room code handling; mirrors the backend alphabet and format. */

/**
 * Same 32 symbols as the server's ROOM_ID_ALPHABET: no I, O, 0 or 1, so a
 * code read aloud or retyped from a screenshot is unambiguous.
 */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{4}-[${ROOM_CODE_ALPHABET}]{4}$`);

/** True when a string is already in the canonical "XXXX-XXXX" form. */
export function isRoomCode(value: string): boolean {
  return ROOM_CODE_PATTERN.test(value);
}

/**
 * Normalizes a typed/pasted room code (case, dashes and whitespace
 * insensitive). Returns the canonical "XXXX-XXXX" form or null.
 */
export function normalizeRoomCode(input: string): string | null {
  const cleaned = input.trim().toUpperCase().replace(/[-\s]/g, '');
  if (cleaned.length !== 8) return null;
  const formatted = `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  return ROOM_CODE_PATTERN.test(formatted) ? formatted : null;
}