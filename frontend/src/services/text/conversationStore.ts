import type { ConversationEntry } from '../../types';

/**
 * Cross-device clipboard conversation, persisted in this browser's
 * localStorage so it survives refreshes. Text content stays on the device —
 * the server never sees it.
 */

const STORAGE_KEY = 'droply-conversation';
export const MAX_CONVERSATION_ENTRIES = 100;
const MAX_TEXT_LENGTH = 100_000;
export const MAX_CONVERSATION_TEXT_CHARACTERS = 250_000;
const MAX_SERIALIZED_CONVERSATION_LENGTH = 1_000_000;
const MAX_ID_LENGTH = 24;

function isValidEntry(raw: unknown): raw is ConversationEntry {
  if (typeof raw !== 'object' || raw === null) return false;
  const entryData = raw as Record<string, unknown>;
  return (
    (entryData.id === '' || (typeof entryData.id === 'string' && entryData.id.length <= MAX_ID_LENGTH)) &&
    (entryData.direction === 'incoming' || entryData.direction === 'outgoing') &&
    typeof entryData.text === 'string' &&
    entryData.text.length > 0 &&
    entryData.text.length <= MAX_TEXT_LENGTH &&
    typeof entryData.receivedAt === 'number' &&
    Number.isFinite(entryData.receivedAt)
  );
}

function fitConversation(entries: unknown[]): ConversationEntry[] {
  const valid = entries.filter(isValidEntry).slice(-MAX_CONVERSATION_ENTRIES);
  const retained: ConversationEntry[] = [];
  let textCharacters = 0;

  for (let i = valid.length - 1; i >= 0; i -= 1) {
    const entry = valid[i]!;
    if (textCharacters + entry.text.length > MAX_CONVERSATION_TEXT_CHARACTERS) break;
    retained.unshift(entry);
    textCharacters += entry.text.length;
  }

  while (retained.length > 1 && JSON.stringify(retained).length > MAX_SERIALIZED_CONVERSATION_LENGTH) {
    textCharacters -= retained.shift()!.text.length;
  }
  return retained;
}

export function loadConversation(): ConversationEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > MAX_SERIALIZED_CONVERSATION_LENGTH) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return fitConversation(parsed);
  } catch {
    return [];
  }
}

export function saveConversation(entries: ConversationEntry[]): void {
  try {
    // Keep the newest complete messages within both a text and serialized
    // size budget. This stays comfortably below common localStorage quotas.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fitConversation(entries)));
  } catch {
    /* storage full or unavailable — conversation stays in memory only */
  }
}

export function clearStoredConversation(): boolean {
  try {
    localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
