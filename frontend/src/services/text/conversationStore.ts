import type { ConversationEntry } from '../../types';

/**
 * Cross-device clipboard conversation, persisted in this browser's
 * localStorage so it survives refreshes. Text content stays on the device —
 * the server never sees it.
 */

const STORAGE_KEY = 'droply-conversation';
export const MAX_CONVERSATION_ENTRIES = 100;
const MAX_TEXT_LENGTH = 100_000;
const MAX_ID_LENGTH = 24;

function isValidEntry(raw: unknown): raw is ConversationEntry {
  if (typeof raw !== 'object' || raw === null) return false;
  const e = raw as Record<string, unknown>;
  return (
    (e.id === '' || (typeof e.id === 'string' && e.id.length <= MAX_ID_LENGTH)) &&
    (e.direction === 'incoming' || e.direction === 'outgoing') &&
    typeof e.text === 'string' &&
    e.text.length > 0 &&
    e.text.length <= MAX_TEXT_LENGTH &&
    typeof e.receivedAt === 'number' &&
    Number.isFinite(e.receivedAt)
  );
}

export function loadConversation(): ConversationEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidEntry).slice(0, MAX_CONVERSATION_ENTRIES);
  } catch {
    return [];
  }
}

export function saveConversation(entries: ConversationEntry[]): void {
  try {
    // Keep the newest tail: callers append at the end and pre-trim, this
    // slice is only a defensive bound against oversized writes.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_CONVERSATION_ENTRIES)));
  } catch {
    /* storage full or unavailable — conversation stays in memory only */
  }
}

export function clearStoredConversation(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
