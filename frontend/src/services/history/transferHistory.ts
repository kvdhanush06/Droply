/**
 * Transfer history, persisted in this browser's localStorage so it survives
 * page refreshes. It never leaves the device: the server learns nothing about
 * it and no file contents are stored — only metadata (names, sizes, flags).
 */

export interface HistoryEntry {
  /** transferId + direction, unique per transfer on this device. */
  id: string;
  name: string;
  size: number;
  /** Bytes actually moved: sent for outgoing, received for incoming. */
  bytesTransferred: number;
  direction: 'sent' | 'received';
  status: 'completed' | 'failed' | 'cancelled';
  senderName: string | null;
  receiverName: string | null;
  /** Password-protected end to end. */
  secure: boolean;
  /** Sent as a zipped bundle. */
  zipped: boolean;
  finishedAt: number;
}

const STORAGE_KEY = 'droply-transfer-history';
/** History depth kept locally; names stay capped so a hostile sender can
 *  never bloat the storage (each entry ≤ ~2 KB, so ≤ ~1 MB total). */
export const MAX_HISTORY_ENTRIES = 200;
const MAX_NAME_LENGTH = 1024;

/** Fired on window after the stored history changes, so panels refresh live. */
export const HISTORY_CHANGED_EVENT = 'droply-history-changed';

function isValidEntry(raw: unknown): raw is HistoryEntry {
  if (typeof raw !== 'object' || raw === null) return false;
  const entryData = raw as Record<string, unknown>;
  return (
    typeof entryData.id === 'string' &&
    entryData.id.length <= 64 &&
    typeof entryData.name === 'string' &&
    entryData.name.length <= MAX_NAME_LENGTH &&
    typeof entryData.size === 'number' &&
    Number.isFinite(entryData.size) &&
    entryData.size >= 0 &&
    typeof entryData.bytesTransferred === 'number' &&
    Number.isFinite(entryData.bytesTransferred) &&
    entryData.bytesTransferred >= 0 &&
    (entryData.direction === 'sent' || entryData.direction === 'received') &&
    (entryData.status === 'completed' || entryData.status === 'failed' || entryData.status === 'cancelled') &&
    (entryData.senderName === null || typeof entryData.senderName === 'string') &&
    (entryData.receiverName === null || typeof entryData.receiverName === 'string') &&
    typeof entryData.secure === 'boolean' &&
    typeof entryData.zipped === 'boolean' &&
    typeof entryData.finishedAt === 'number' &&
    Number.isFinite(entryData.finishedAt)
  );
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidEntry).slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

function persist(entries: HistoryEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* storage full or unavailable — history stays in memory only */
  }
  window.dispatchEvent(new Event(HISTORY_CHANGED_EVENT));
}

/** Adds a finished transfer to the top of the history (newest first). */
export function appendHistory(entry: HistoryEntry): void {
  const entries = loadHistory().filter((historyEntry) => historyEntry.id !== entry.id);
  entries.unshift(entry);
  persist(entries.slice(0, MAX_HISTORY_ENTRIES));
}

/** Removes one entry from the history (newest-first order preserved). */
export function deleteHistoryEntry(id: string): void {
  persist(loadHistory().filter((historyEntry) => historyEntry.id !== id));
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(HISTORY_CHANGED_EVENT));
}

/* ------------------------------------------------------------------ */
/* Opt-out                                                             */
/* ------------------------------------------------------------------ */

const SETTINGS_KEY = 'droply-history-enabled';

/**
 * Recording is on by default but it is a record of what you moved and where
 * it went, so it has to be possible to switch off rather than just delete
 * afterwards. Turning it off also erases what is already stored.
 */
export function isHistoryEnabled(): boolean {
  try {
    return localStorage.getItem(SETTINGS_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setHistoryEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SETTINGS_KEY, String(enabled));
  } catch {
    /* storage unavailable — recording stays as it was for this session */
  }
  if (!enabled) clearHistory();
  window.dispatchEvent(new Event(HISTORY_CHANGED_EVENT));
}
