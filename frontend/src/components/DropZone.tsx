import { useRef, useState, type DragEvent, type KeyboardEvent, type ChangeEvent } from 'react';
import { FileUp, FolderPlus } from 'lucide-react';

/** File System Access handle, when the browser provides one per picked file. */
type FileHandles = FileSystemFileHandle[] | undefined;

interface DropZoneProps {
  disabled: boolean;
  onFiles: (files: File[], handles?: FileHandles) => void;
  zipEnabled: boolean;
  onToggleZip?: (enabled: boolean) => void;
  passwordEnabled: boolean;
  onTogglePassword?: (enabled: boolean) => void;
}

/**
 * Collects every file under the dropped entries, preserving the folder path
 * in each File's `relativePath` property (used only when the batch is zipped;
 * otherwise RoomPage flattens to plain file names).
 *
 * Two browser quirks make this subtle:
 *  1. `webkitGetAsEntry()` is only valid synchronously, during the drop
 *     event — so entries are captured into an array before any await.
 *  2. `readEntries()` returns at most 100 entries per call and must be
 *     called repeatedly until it returns an empty batch, or large folders
 *     silently truncate.
 */
async function scanDataTransfer(entries: FileSystemEntry[]): Promise<File[]> {
  const files: File[] = [];

  const fileFromEntry = (entry: FileSystemFileEntry, path: string): Promise<File | null> =>
    new Promise((resolve) => {
      entry.file(
        (file) => {
          const rel = path ? `${path}/${file.name}` : file.name;
          Object.defineProperty(file, 'relativePath', { value: rel, configurable: true });
          Object.defineProperty(file, 'webkitRelativePath', { value: rel, configurable: true });
          resolve(file);
        },
        () => resolve(null), // unreadable/permission-denied file: skip it
      );
    });

  const readDir = (entry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> =>
    new Promise((resolve) => {
      const all: FileSystemEntry[] = [];
      const reader = entry.createReader();
      const readBatch = () => {
        reader.readEntries(
          (batch) => {
            if (batch.length === 0) {
              resolve(all);
              return;
            }
            all.push(...batch);
            readBatch(); // keep going until the directory is drained
          },
          () => resolve(all),
        );
      };
      readBatch();
    });

  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (entry.isFile) {
      const file = await fileFromEntry(entry as FileSystemFileEntry, path);
      if (file) files.push(file);
      return;
    }
    if (entry.isDirectory) {
      const nextPath = path ? `${path}/${entry.name}` : entry.name;
      const children = await readDir(entry as FileSystemDirectoryEntry);
      for (const child of children) {
        await walk(child, nextPath);
      }
    }
  };

  for (const entry of entries) {
    await walk(entry, '');
  }
  return files;
}

/**
 * Drag-and-drop target with a keyboard-accessible file picker. Also hosts
 * the zip and password toggles that apply to the next batch.
 */
export function DropZone({
  disabled,
  onFiles,
  zipEnabled,
  onToggleZip,
  passwordEnabled,
  onTogglePassword,
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const folderPickerSupported = typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);

  const openPicker = () => {
    if (disabled) return;
    // Chromium: prefer the File System Access picker so the handles can be
    // persisted for one-click "Send again". Everything else uses the input.
    if ('showOpenFilePicker' in window) {
      void (window as unknown as { showOpenFilePicker: (opts?: { multiple?: boolean }) => Promise<FileSystemFileHandle[]> })
        .showOpenFilePicker({ multiple: true })
        .then(async (handles) => {
          const files = await Promise.all(handles.map((handle) => handle.getFile()));
          if (files.length > 0) onFiles(files, handles);
        })
        .catch(() => undefined); // user cancelled the picker
      return;
    }
    inputRef.current?.click();
  };

  const openFolderPicker = () => {
    if (!disabled) folderInputRef.current?.click();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  };

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled) return;
    dragDepth.current += 1;
    setDragOver(true);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    if (disabled) return;
    const dt = event.dataTransfer;
    const files = Array.from(dt?.files ?? []);
    // Capture entries synchronously — the DataTransfer is invalidated right
    // after this handler returns, so no await may precede this line.
    const entries: FileSystemEntry[] = [];
    if (dt?.items) {
      for (const item of Array.from(dt.items)) {
        const entry = item.webkitGetAsEntry?.();
        if (entry) entries.push(entry);
      }
    }
    if (entries.length > 0) {
      void scanDataTransfer(entries).then((scanned) => {
        if (scanned.length > 0) {
          onFiles(scanned);
        } else if (files.length > 0) {
          onFiles(files);
        }
      });
      return;
    }
    if (files.length > 0) onFiles(files);
  };

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length > 0) onFiles(files);
    event.target.value = '';
  };

  /**
   * Folder picker: the browser stamps each File with its path relative to
   * the chosen root in `webkitRelativePath`; it is mirrored onto the custom
   * `relativePath` property the transfer engine uses for zip entries and
   * folder-structured names.
   */
  const onFolderChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).map((file) => {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      if (rel) {
        Object.defineProperty(file, 'relativePath', { value: rel, configurable: true });
      }
      return file;
    });
    if (files.length > 0) onFiles(files);
    event.target.value = '';
  };

  const classes = ['dropzone'];
  if (dragOver) classes.push('drag-over');
  if (disabled) classes.push('disabled');

  return (
    <div
      className={classes.join(' ')}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={disabled ? 'File drop zone (connect a device first)' : 'Drop files here or press Enter to choose'}
      onClick={openPicker}
      onKeyDown={onKeyDown}
      onDragEnter={onDragEnter}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <FileUp className="dropzone-icon" aria-hidden />
      <p className="dropzone-title">{dragOver ? 'Release to add files' : 'Drop files here'}</p>
      <p className="dropzone-sub">
        {disabled
          ? 'Waiting for another device to connect…'
          : 'or click to choose files, paste from the clipboard, or press Enter — everything travels straight to the connected device'}
      </p>
      <div className="dropzone-actions" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="btn btn-sm btn-outline" disabled={disabled} onClick={openPicker}>
          <FileUp size={14} aria-hidden /> Choose files
        </button>
        <button type="button" className="btn btn-sm btn-outline" disabled={disabled || !folderPickerSupported} onClick={openFolderPicker} title={!folderPickerSupported ? 'Folder picking is not supported by this browser. Choose files or drag a folder into Droply instead.' : undefined}>
          <FolderPlus size={14} aria-hidden /> Choose folder
        </button>
      </div>
      {!folderPickerSupported && <p className="hint" role="note">This browser cannot choose folders here. Choose files individually or drag a folder into the drop area.</p>}
      <div className="dropzone-toggles" onClick={(event) => event.stopPropagation()}>
        <label className="dropzone-toggle">
          <input
            type="checkbox"
            checked={zipEnabled}
            onChange={(event) => onToggleZip?.(event.target.checked)}
            disabled={disabled}
          />
          Zip before sending
        </label>
        {onTogglePassword && (
          <label className="dropzone-toggle">
            <input
              type="checkbox"
              checked={passwordEnabled}
              onChange={(event) => onTogglePassword?.(event.target.checked)}
              disabled={disabled}
            />
            Password-protect
          </label>
        )}
      </div>
      <input ref={inputRef} type="file" multiple className="visually-hidden" tabIndex={-1} onChange={onInputChange} />
      <input
        ref={(el) => {
          folderInputRef.current = el;
          if (el) {
            // Not exposed as React props: set the directory-picker attributes directly.
            el.setAttribute('webkitdirectory', '');
            el.setAttribute('directory', '');
          }
        }}
        type="file"
        multiple
        className="visually-hidden"
        tabIndex={-1}
        onChange={onFolderChange}
        aria-hidden
      />
    </div>
  );
}
