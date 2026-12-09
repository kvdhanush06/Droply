/**
 * File System Access handle store: persists FileSystemFileHandle objects in
 * IndexedDB so a "Send again" action can re-open the very same file with a
 * permission prompt instead of asking the user to re-pick it.
 *
 * Handles are only available on Chromium (and only for files chosen through
 * showOpenFilePicker), so every function degrades gracefully: on unsupported
 * browsers the store is a no-op and the UI falls back to the file picker.
 */

const DB_NAME = 'droply-handles';
const STORE = 'handles';
const MAX_HANDLES = 100;

function dbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed.'));
  });
}

/** Stores a handle under `id` (a history entry id). Never throws. */
export async function putHandle(id: string, handle: FileSystemFileHandle): Promise<void> {
  if (!dbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      // Bound the store: drop the oldest entry when over budget.
      const countRequest = store.count();
      countRequest.onsuccess = () => {
        if (countRequest.result >= MAX_HANDLES) {
          const cursorRequest = store.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (cursor) cursor.delete();
          };
        }
      };
      store.put(handle, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB put aborted.'));
    });
    db.close();
  } catch {
    /* best-effort: repeat transfer just falls back to the picker */
  }
}

/** Returns the stored handle, or null when absent/unsupported. Never throws. */
export async function getHandle(id: string): Promise<FileSystemFileHandle | null> {
  if (!dbAvailable()) return null;
  try {
    const db = await openDb();
    const handle = await new Promise<FileSystemFileHandle | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(id);
      request.onsuccess = () => resolve((request.result as FileSystemFileHandle | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB get failed.'));
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

export async function deleteHandle(id: string): Promise<void> {
  if (!dbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    /* ignore */
  }
}

/** Removes every saved file handle when the user clears or disables history. */
export async function clearHandles(): Promise<boolean> {
  if (!dbAvailable()) return true;
  try {
    const db = await openDb();
    const succeeded = await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
    db.close();
    return succeeded;
  } catch {
    return false;
  }
}

/** True when this browser can offer one-click repeat transfers. */
export function canRepeatFromHandle(): boolean {
  return typeof window !== 'undefined' && 'showOpenFilePicker' in window && dbAvailable();
}
