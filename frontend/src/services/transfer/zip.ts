import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

/** Files are fed to the compressor in slices of this size. */
const ZIP_SLICE_BYTES = 8 * 1024 * 1024;
/** Bound the compressed archive retained in memory before it is sent. */
export const MAX_ZIP_OUTPUT_BYTES = 256 * 1024 * 1024;

/** Yields to the event loop so the page stays responsive between slices. */
const yieldToEvent = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Entry names arrive already sanitized by the transfer engine, which drops
 * dot segments and separators from every path segment. The checks here are a
 * second line of defence: an archive written from a traversing name would
 * unpack outside the directory the user chose.
 */
function assertZipInput(files: File[], names: string[]): void {
  if (files.length !== names.length) {
    throw new Error('Zip input mismatch between files and names.');
  }
  if (files.length === 0) {
    throw new Error('Nothing to zip.');
  }
  for (const name of names) {
    if (name !== '' && name !== '.' && name !== '..' && !name.split('/').includes('..')) continue;
    throw new Error(`Refusing to write an unsafe zip entry name: ${JSON.stringify(name)}`);
  }
}

/**
 * Picks a name that is not already taken. Two files called report.pdf in one
 * batch is normal; silently losing one of them is not.
 */
function uniqueName(used: Set<string>, name: string): string {
  let candidate = name;
  for (let n = 2; used.has(candidate); n += 1) candidate = `${name} (${n})`;
  used.add(candidate);
  return candidate;
}

/**
 * Zips files into a single archive without holding every raw input in memory:
 * each file is streamed through the compressor slice by slice and released
 * before the next is read. Reports per-file progress so the UI can show a
 * live indicator instead of a frozen page.
 *
 * fflate's Zip stream is synchronous for sync sub-streams, so this is safe to
 * call inside a Web Worker - which is where the transfer engine runs it. On
 * the main-thread fallback the yields between slices keep the page alive.
 *
 * The compressed output is accumulated before it is handed back, since a Blob
 * has to be complete to be sent. A hard output cap bounds this retained memory.
 */
export async function zipFilesWithProgress(
  files: File[],
  names: string[],
  level: 0 | 6,
  onProgress?: (done: number, total: number) => void,
): Promise<Blob> {
  assertZipInput(files, names);

  const outputChunks: Uint8Array[] = [];
  let outputBytes = 0;
  let compressionError: Error | null = null;
  let resolveZipFinished!: () => void;
  const zipFinished = new Promise<void>((resolve) => {
    resolveZipFinished = resolve;
  });
  const zipArchive = new Zip((error, data, isFinalChunk) => {
    if (error) {
      compressionError = new Error(error.message || 'Zip compression failed.');
      resolveZipFinished();
      return;
    }
    if (!compressionError && data.length > 0) {
      if (outputBytes + data.byteLength > MAX_ZIP_OUTPUT_BYTES) {
        compressionError = new Error('The compressed folder exceeds Droply’s 256 MiB in-memory ZIP limit. Send fewer or smaller files, or turn off Zip before sending.');
      } else {
        outputChunks.push(data);
        outputBytes += data.byteLength;
      }
    }
    if (isFinalChunk) resolveZipFinished();
  });

  const usedEntryNames = new Set<string>();
  for (const [index, file] of files.entries()) {
    if (compressionError) throw compressionError;
    const name = uniqueName(usedEntryNames, names[index]!);
    const zipEntryStream = level === 0 ? new ZipPassThrough(name) : new ZipDeflate(name, { level });
    zipArchive.add(zipEntryStream);

    for (let offset = 0; offset < file.size; offset += ZIP_SLICE_BYTES) {
      const bytes = new Uint8Array(await file.slice(offset, Math.min(offset + ZIP_SLICE_BYTES, file.size)).arrayBuffer());
      zipEntryStream.push(bytes, false);
      // Release the slice and let timers/IO interleave between pushes.
      await yieldToEvent();
      if (compressionError) throw compressionError;
    }
    zipEntryStream.push(new Uint8Array(0), true);
    onProgress?.(index + 1, files.length);
  }
  if (compressionError) throw compressionError;
  zipArchive.end();
  await zipFinished;
  if (compressionError) throw compressionError;

  return new Blob(outputChunks as unknown as BlobPart[], { type: 'application/zip' });
}
