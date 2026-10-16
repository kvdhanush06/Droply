/**
 * Streaming an incoming file straight to a location the user picks keeps the
 * whole payload out of RAM, which is the difference between a comfortable
 * receive and a browser tab dying at a few hundred megabytes. It needs the
 * File System Access API, so every touch point goes through here rather than
 * poking at `window` in a component.
 */

/** The slice of `FileSystemWritableFileStream` the transfer engine needs. */
export interface DiskWriter {
  write(data: ArrayBuffer | Uint8Array | Blob): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

interface SaveFileHandle {
  createWritable(): Promise<DiskWriter>;
}

type PickerWindow = Window & {
  showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<SaveFileHandle>;
};

/** True when the browser can write a received file straight to disk. */
export function canStreamToDisk(): boolean {
  return typeof window !== 'undefined' && typeof (window as PickerWindow).showSaveFilePicker === 'function';
}

/**
 * Asks the user where to save and opens the file for writing. Must be called
 * from inside the click that granted consent — browsers require user
 * activation and will throw otherwise.
 *
 * Returns null when the picker is unavailable or the user cancelled, which
 * the caller treats as "receive into memory instead".
 */
export async function pickDiskWriter(suggestedName: string): Promise<DiskWriter | null> {
  const picker = (window as PickerWindow).showSaveFilePicker;
  if (typeof picker !== 'function') return null;
  try {
    const handle = await picker({ suggestedName });
    return await handle.createWritable();
  } catch {
    return null;
  }
}