import type { WorkerRequest, WorkerResponse } from './transferWorker';

/**
 * Main-thread client for the heavy transfer-worker tasks that are not chunk
 * reads: ZIP creation (with per-file progress) and PBKDF2 password
 * derivation. Keeps multi-second work off the UI thread so the page never
 * freezes while preparing a large or password-protected batch.
 */

/** Omit that distributes over a union - plain Omit would collapse it. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The worker adds a requestId; callers describe the task without one. */
type TaskMessage = DistributiveOmit<WorkerRequest, 'requestId'>;

interface PendingTask {
  resolve: (value: never) => void;
  reject: (err: Error) => void;
  onProgress?: (done: number, total: number) => void;
}

interface Client {
  worker: Worker;
  pending: Map<number, PendingTask>;
}

let clientPromise: Promise<Client | null> | null = null;
let requestId = 1;

function spawnClient(): Promise<Client | null> {
  if (typeof Worker === 'undefined') return Promise.resolve(null);
  try {
    const worker = new Worker(new URL('./transferWorker.ts', import.meta.url), { type: 'module' });
    const pending = new Map<number, PendingTask>();
    const client: Client = { worker, pending };
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      const task = pending.get(response.requestId);
      if (!task) return;
      if (response.kind === 'error') {
        pending.delete(response.requestId);
        task.reject(new Error(response.message));
        return;
      }
      if (response.kind === 'zip-progress') {
        // Progress frames are interleaved with the final one and share the
        // id, so the task has to stay registered until that arrives.
        task.onProgress?.(response.done, response.total);
        return;
      }
      if (response.kind !== 'zip' && response.kind !== 'pbkdf2') return;
      pending.delete(response.requestId);
      task.resolve((response.kind === 'zip' ? response.blob : response.bits) as never);
    };
    const handleWorkerFailure = () => {
      for (const task of pending.values()) task.reject(new Error('Worker task failed.'));
      pending.clear();
      worker.terminate();
      void clientPromise?.then((currentClient) => {
        if (currentClient === client) clientPromise = null;
      });
    };
    worker.onerror = handleWorkerFailure;
    worker.onmessageerror = handleWorkerFailure;
    return Promise.resolve(client);
  } catch {
    // Some engines accept `new Worker` but reject module workers.
    return Promise.resolve(null);
  }
}

async function runTask<R extends WorkerResponse>(
  message: TaskMessage,
  onProgress?: (done: number, total: number) => void,
): Promise<R> {
  const client = await (clientPromise ??= spawnClient());
  if (!client) throw new Error('Worker unavailable.');
  const id = requestId++;
  return new Promise<R>((resolve, reject) => {
    client.pending.set(id, {
      resolve: resolve as unknown as (value: never) => void,
      reject,
      onProgress,
    });
    try {
      client.worker.postMessage({ ...message, requestId: id });
    } catch (error) {
      client.pending.delete(id);
      reject(error instanceof Error ? error : new Error('Could not send a task to the worker.'));
    }
  });
}

/**
 * Zips files in the worker, reporting per-file progress. Falls back to the
 * main thread when workers are unavailable.
 */
export async function zipInWorker(
  files: File[],
  names: string[],
  level: 0 | 6,
  onProgress?: (done: number, total: number) => void,
): Promise<Blob> {
  try {
    const response = await runTask<Extract<WorkerResponse, { kind: 'zip' }>>(
      { kind: 'zip', files, names, level },
      onProgress,
    );
    return response.blob;
  } catch {
    const { zipFilesWithProgress } = await import('./zip');
    return zipFilesWithProgress(files, names, level, onProgress);
  }
}

/**
 * Derives PBKDF2-HMAC-SHA256 bits in the worker. Returns null when the
 * worker is unavailable so callers can fall back to synchronous derivation.
 */
export async function pbkdf2InWorker(
  password: string,
  salt: Uint8Array,
  iterations: number,
  outputBytes: number,
): Promise<Uint8Array | null> {
  try {
    const response = await runTask<Extract<WorkerResponse, { kind: 'pbkdf2' }>>({
      kind: 'pbkdf2',
      password,
      salt,
      iterations,
      outputBytes,
    });
    return response.bits;
  } catch {
    return null;
  }
}
