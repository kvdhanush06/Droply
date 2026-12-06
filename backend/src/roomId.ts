import { randomInt } from 'node:crypto';

/**
 * Room codes are 8 characters drawn from a 32-symbol alphabet that excludes
 * visually ambiguous characters (I, O, 0, 1). 32^8 ~= 2^40 possibilities,
 * which makes guessing or enumerating rooms impractical while keeping codes
 * short enough to read aloud or type.
 */
export const ROOM_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_ID_LENGTH = 8;

export function generateRoomId(randomIndex: (max: number) => number = (max) => randomInt(0, max)): string {
  let roomCode = '';
  for (let index = 0; index < ROOM_ID_LENGTH; index += 1) {
    roomCode += ROOM_ID_ALPHABET[randomIndex(ROOM_ID_ALPHABET.length)];
  }
  return formatRoomId(roomCode);
}

export function formatRoomId(raw: string): string {
  return `${raw.slice(0, ROOM_ID_LENGTH / 2)}-${raw.slice(ROOM_ID_LENGTH / 2)}`;
}

export function normalizeRoomId(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const normalizedCode = input.trim().toUpperCase().replace(/[-\s]/g, '');
  if (normalizedCode.length !== ROOM_ID_LENGTH) return null;
  for (const character of normalizedCode) {
    if (!ROOM_ID_ALPHABET.includes(character)) return null;
  }
  return formatRoomId(normalizedCode);
}
