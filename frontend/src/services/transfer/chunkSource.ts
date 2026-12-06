import type { FileMeta } from './protocol';

/**
 * Source of file chunks for the sender. Implemented by a worker pool when
 * Web Workers are available and by direct main-thread slicing otherwise —
 * the transfer engine is agnostic to which one is in use.
 */
export interface ChunkSource {
  /** Reads up to `length` bytes at `offset`; returns an empty buffer at EOF. */
  read(file: FileMeta & { file: File }, offset: number, length: number): Promise<ArrayBuffer>;
  dispose(): void;
}

interface PendingRequest {
  resolve: (buffer: ArrayBuffer) => void;
  reject: (err: Error) => void;
  entry: FileMeta & { file: File };
  offset: number;
  length: number;
}

/**
 * Worker-backed chunk reader. A small pool spreads reads of different files
 * across threads; requests are keyed by their id rather than by the worker
 * that will answer them.
 *
 * That distinction matters. A worker handles one read at a time, but the
 * engine will happily have several in flight at once - with the default pool
 * of two and three concurrent streams per peer, two reads can land on the
 * same worker. Keying the pending map by worker silently drops the first
 * promise, and the transfer stalls with no error and no way out.
 */
export class WorkerChunkSource implements ChunkSource {
  private readonly workers: Worker[] = [];
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private nextWorker = 0;
  private disposed = false;
  private failed = false;
  private readonly inlineSource = new InlineChunkSource();

  constructor(workerCount: number) {
    const size = Math.max(1, Math.floor(workerCount));
    for (let i = 0; i < size; i += 1) {
      const worker = new Worker(new URL('./transferWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent) => {
        const response = event.data as { requestId?: number; kind: string; buffer?: ArrayBuffer; message?: string };
        const requestId = response.requestId;
        if (typeof requestId !== 'number') return;
        const pending = this.pending.get(requestId);
        if (!pending) return;
        this.pending.delete(requestId);
        if (response.kind === 'error') {
          pending.reject(new Error(response.message ?? 'Worker read failed.'));
          return;
        }
        pending.resolve(response.buffer ?? new ArrayBuffer(0));
      };
      worker.onerror = () => this.recoverFromWorkerFailure();
      worker.onmessageerror = () => this.recoverFromWorkerFailure();
      this.workers.push(worker);
    }
  }

  async read(entry: FileMeta & { file: File }, offset: number, length: number): Promise<ArrayBuffer> {
    if (this.failed && !this.disposed) return this.inlineSource.read(entry, offset, length);
    if (this.disposed || this.workers.length === 0) {
      throw new Error('The chunk reader has been closed.');
    }
    const requestId = this.nextId++;
    const worker = this.workers[this.nextWorker % this.workers.length]!;
    this.nextWorker += 1;
    return new Promise<ArrayBuffer>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject, entry, offset, length });
      try {
        worker.postMessage({ kind: 'read', requestId, file: entry.file, offset, length });
      } catch (error) {
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error('Could not send a read request to the worker.'));
      }
    });
  }

  private recoverFromWorkerFailure(): void {
    if (this.failed || this.disposed) return;
    this.failed = true;
    for (const worker of this.workers) worker.terminate();
    this.workers.length = 0;

    for (const [requestId, pending] of this.pending) {
      this.pending.delete(requestId);
      void this.inlineSource
        .read(pending.entry, pending.offset, pending.length)
        .then(pending.resolve, pending.reject);
    }
  }

  /** Nothing can complete once the pool is gone, so reject rather than hang. */
  private failAll(error: Error): void {
    for (const [, pending] of this.pending) pending.reject(error);
    this.pending.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.failAll(new Error('The chunk reader has been closed.'));
    for (const worker of this.workers) worker.terminate();
    this.workers.length = 0;
  }
}

/** Main-thread fallback with the same interface. */
export class InlineChunkSource implements ChunkSource {
  async read(entry: FileMeta & { file: File }, offset: number, length: number): Promise<ArrayBuffer> {
    const end = Math.min(offset + length, entry.file.size);
    if (offset >= end) return new ArrayBuffer(0);
    return entry.file.slice(offset, end).arrayBuffer();
  }

  dispose(): void {
    /* nothing to release */
  }
}

function workersAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

export function createChunkSource(poolSize = 2): ChunkSource {
  if (workersAvailable()) {
    try {
      return new WorkerChunkSource(poolSize);
    } catch {
      // Older engines can construct a Worker but reject module workers.
      return new InlineChunkSource();
    }
  }
  return new InlineChunkSource();
}
